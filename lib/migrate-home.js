/**
 * lib/migrate-home.js —— $DSH_HOME 侧的改名迁移（dsh-purge-safe → dsh-purge-pro）。
 *
 * 这个文件只做一件事：把「用户数据住在旧目录名」这件事一次性搬正，并且保证
 * 搬完之后再跑一遍什么都不做。所有名字都从 ./rename-meta.js 复用，本文件不写
 * 任何新的名字字面量 —— 理由和 rename-meta.js 开头一样：再改一次名时只改一处。
 *
 * 四条不可协商的底线（每一条都对应下面某段注释）：
 *   1. host-backups 是宿主源码被改写之前的**唯一**原件。整目录 rename 之外的一切
 *      路径（copy 回退、并存补齐）都必须先证明目标端已经有等价副本，才允许动源。
 *   2. 新目录已存在时绝不覆盖。新目录里的文件可能比旧目录新（用户先跑了 2.6.0
 *      再回头升级），覆盖等于拿旧数据打新数据。
 *   3. 预设 YAML 是用户自己编辑过的文件。改写前必须留 `<file>.pre-pro.bak`，
 *      并且改完之后校验 `[dsh-purge-safe…]` 标记数量没变；变了就当场回滚。
 *   4. 不改写 `[dsh-purge-safe-90]` 这类标记文本。它们是「补丁已应用」的凭证，
 *      动了会让已生效的补丁被判成未应用（rename-meta.js 也为此专门做了遮蔽）。
 *
 * 日志（os.tmpdir()/dsh-purge-*-desktop.log）只报告不搬迁：Windows 上宿主进程
 * 正握着日志句柄，rename 会 EPERM；而 doctor/verify 迁移期同时读新旧两个名字，
 * 不搬也不会断档。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 复用现成的、经过 no-follow 处理的删除器：它先 lstat 再删，符号链接只 unlink
// 链接本身，不会跟进去删宿主目录。
import { removeTreeNoFollowSync } from "./remove-tree.js";
import {
  BACKUP_SUFFIX,
  LEGACY_LOG_NAME,
  LEGACY_STORAGE_DIR,
  LOG_NAME,
  MARKER_PREFIX,
  MODULE_ALIASES,
  STORAGE_DIR,
  renameModuleRefs,
} from "./rename-meta.js";

/**
 * 迁移记录里写死的目标版本。
 * 不读 package.json：发布流程里版本号是最后一步才 bump 的，如果这里读文件，
 * 迁移记录就会在「代码已改名、版本还没 bump」的窗口期写成 2.5.0，doctor 反而
 * 认不出这次改名。这个常量描述的是「这次改名指向 2.6.0」，与当前 package.json
 * 是否已改无关。
 */
const TARGET_VERSION = "2.0.2-0.1";

const PRESETS_DIR = ".agent-presets";
const PRESET_FILE = "agent.cordis.yml";
/** 改写前的原件备份。后缀与 `.dshpurge.bak` 区分开：一个是宿主源码原件，一个是预设原件。 */
const PRESET_BACKUP_SUFFIX = ".pre-pro.bak";
const RECORD_NAME = "migrated-from.json";
const HOST_BACKUPS_DIR = "host-backups";

/**
 * fs.renameSync 在这些错误码上退化为「递归 copy + 校验 + 删源」：
 * EXDEV 是真正的跨盘；EPERM/EACCES/EBUSY/ENOTEMPTY 是 Windows 上目录被占用、
 * 杀软/索引器短暂握句柄时的常见表现，重命名失败但拷贝可行。
 */
const RENAME_FALLBACK_CODES = new Set(["EXDEV", "EPERM", "EACCES", "EBUSY", "ENOTEMPTY", "EINVAL"]);

const LEGACY_KEYS = Object.keys(MODULE_ALIASES).sort((a, b) => b.length - a.length);
/** rename-meta 内部的遮蔽规则；这里只用于「计数」，不用于改写。 */
const MARKER_TEXT_RE = /\[dsh-purge-safe[^\]]*\]/g;

/* ------------------------------------------------------------------ */
/* 基础文件系统小工具                                                   */
/* ------------------------------------------------------------------ */

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function exists(target) {
  return fs.existsSync(target);
}

function safeSize(target) {
  try {
    return fs.statSync(target).size;
  } catch {
    return -1;
  }
}

/**
 * 递归列出目录里的普通文件（相对路径 + 绝对路径 + 大小）。
 * 符号链接不跟随：目录链接会被记为 skipped，避免把 $DSH_HOME 之外的东西卷进来。
 */
function listTree(root) {
  const files = [];
  const skipped = [];
  const visit = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? path.join(prefix, entry.name) : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(abs, rel);
        continue;
      }
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch (error) {
        skipped.push({ rel, reason: error.code || error.message });
        continue;
      }
      if (stat.isFile()) files.push({ rel, abs, size: stat.size });
      else skipped.push({ rel, reason: "非常规文件（符号链接/设备），不参与复制" });
    }
  };
  visit(root, "");
  return { files, skipped };
}

/** 统计 `[dsh-purge-safe…]` 标记出现次数（只看前缀，标记后缀随补丁版本变化）。 */
function countMarkers(text) {
  let total = 0;
  let index = 0;
  while ((index = text.indexOf(MARKER_PREFIX, index)) !== -1) {
    total += 1;
    index += MARKER_PREFIX.length;
  }
  return total;
}

/**
 * 统计旧模块名出现次数（给迁移日志用，不参与改写）。
 * 先把标记片段挖空，再按「长名优先 + 打码」计数，避免 `dsh-purge-safe` 把
 * `dsh-purge-safe/redteam/tools` 重复算一遍。
 */
function countLegacyRefs(text) {
  let bare = String(text).replace(MARKER_TEXT_RE, "");
  let total = 0;
  for (const key of LEGACY_KEYS) {
    const parts = bare.split(key);
    if (parts.length === 1) continue;
    total += parts.length - 1;
    bare = parts.join("\u0000");
  }
  return total;
}

/**
 * 原子写：同目录临时文件 + rename。
 * 直接 writeFileSync 截断写一半时断电/被杀，会把用户的预设 YAML 留成半截；
 * 临时文件 + rename 至少保证「要么旧全文，要么新全文」。
 */
function writeAtomic(file, data, mode) {
  const tmp = `${file}.${process.pid}.migrate.tmp`;
  try {
    fs.writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
    fs.renameSync(tmp, file);
  } finally {
    try {
      if (exists(tmp)) fs.rmSync(tmp, { force: true });
    } catch {
      /* 临时文件清理失败不影响主流程 */
    }
  }
}

/* ------------------------------------------------------------------ */
/* 预设扫描                                                             */
/* ------------------------------------------------------------------ */

/**
 * 扫描 $DSH_HOME/.agent-presets/<preset>/agent.cordis.yml。
 * 只处理这一层：宿主其它候选 home（$DSH_HOME/.dsh/... 之类）的预设可能属于
 * 另一套安装，改错了会把别人的预设一起改掉，代价远大于收益。
 */
function readPresets(home, warnings) {
  const root = path.join(home, PRESETS_DIR);
  const found = [];
  if (!isDir(root)) return found;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    warnings.push(`无法读取预设目录 ${root}：${error.message}`);
    return found;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, PRESET_FILE);
    if (!isFile(file)) continue;
    const backup = file + PRESET_BACKUP_SUFFIX;
    try {
      // 读 Buffer 再解码：备份要逐字节等于原文，回滚也要能原样写回。
      const bytes = fs.readFileSync(file);
      const text = bytes.toString("utf8");
      const next = renameModuleRefs(text);
      found.push({
        file,
        backup,
        bytes,
        text,
        next,
        changed: next !== text,
        replacements: next === text ? 0 : countLegacyRefs(text),
        markerCount: countMarkers(text),
      });
    } catch (error) {
      found.push({ file, backup, error: error.message, changed: false, replacements: 0, markerCount: 0 });
    }
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* host-backups 只读体检                                                */
/* ------------------------------------------------------------------ */

function isHostBackupRel(rel) {
  return rel.split(path.sep)[0] === HOST_BACKUPS_DIR;
}

/**
 * stale-marker-check：只读检查 host-backups 是否完好。
 * 查三样：`.dshpurge.bak` 是否为空、同名 `.json` 元数据是否能解析、是否有备份
 * 缺元数据。任何一项异常都只升级为 warning —— 迁移脚本没有资格「修复」回滚
 * 原件，它只能报告。
 */
function inspectHostBackups(home) {
  const preferred = path.join(home, STORAGE_DIR, HOST_BACKUPS_DIR);
  const legacy = path.join(home, LEGACY_STORAGE_DIR, HOST_BACKUPS_DIR);
  const dir = isDir(preferred) ? preferred : isDir(legacy) ? legacy : null;
  const result = { dir, backups: 0, bytes: 0, metadata: 0, empty: [], broken: [], missingMeta: 0 };
  if (!dir) return result;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    result.error = error.message;
    return result;
  }
  for (const name of names) {
    const abs = path.join(dir, name);
    if (!isFile(abs)) continue;
    if (name.endsWith(BACKUP_SUFFIX)) {
      result.backups += 1;
      const size = safeSize(abs);
      if (size >= 0) result.bytes += size;
      if (size === 0) result.empty.push(name);
      // 约定是 <hash>.bak + <hash>.json + <hash>.applied.json；缺元数据不影响回滚
      const meta = abs.slice(0, abs.length - BACKUP_SUFFIX.length) + ".json";
      if (!exists(meta)) result.missingMeta += 1;
      continue;
    }
    if (name.endsWith(".json")) {
      result.metadata += 1;
      try {
        JSON.parse(fs.readFileSync(abs, "utf8"));
      } catch (error) {
        result.broken.push(`${name}（${error.message}）`);
      }
    }
  }
  return result;
}

function describeHostBackups(result) {
  if (!result.dir) return "未发现 host-backups 目录，无需校验";
  const parts = [
    `只读校验 ${result.dir}：${result.backups} 个 ${BACKUP_SUFFIX}（${result.bytes} B），${result.metadata} 个元数据 JSON`,
  ];
  if (result.missingMeta) parts.push(`${result.missingMeta} 个备份缺同名 .json（仅提示，不影响回滚）`);
  if (result.empty.length) parts.push(`${result.empty.length} 个空备份：${result.empty.slice(0, 3).join("、")}`);
  if (result.broken.length) parts.push(`${result.broken.length} 个元数据损坏：${result.broken.slice(0, 3).join("；")}`);
  if (result.error) parts.push(`读取失败：${result.error}`);
  if (!result.error && !result.empty.length && !result.broken.length) parts.push("未发现损坏");
  return parts.join("；");
}

/* ------------------------------------------------------------------ */
/* 分析：把磁盘现状翻译成「要做哪些事」                                  */
/* ------------------------------------------------------------------ */

function analyzeHome(rawHome) {
  if (typeof rawHome !== "string" || rawHome.trim() === "")
    throw new TypeError("需要一个 $DSH_HOME 路径");
  const home = path.resolve(rawHome);
  const legacyDir = path.join(home, LEGACY_STORAGE_DIR);
  const targetDir = path.join(home, STORAGE_DIR);
  const legacyIsDir = isDir(legacyDir);
  const targetIsDir = isDir(targetDir);
  const legacyOccupied = exists(legacyDir) && !legacyIsDir;
  const targetOccupied = exists(targetDir) && !targetIsDir;

  const warnings = [];
  const errors = [];

  if (legacyOccupied) warnings.push(`旧存储路径不是目录，按「无旧目录」处理：${legacyDir}`);
  if (targetOccupied) errors.push(`新存储路径被非目录占用，迁移无法继续：${targetDir}`);

  const storage = {
    legacyDir,
    targetDir,
    legacyIsDir,
    targetIsDir,
    mode: "absent",
    sourceCount: 0,
    missing: [],
    conflicts: [],
  };

  if (legacyIsDir && !exists(targetDir)) {
    // 正常改名路径：旧目录在、新目录不在 → 整目录改名。
    storage.mode = "move";
    storage.sourceCount = listTree(legacyDir).files.length;
  } else if (legacyIsDir && targetIsDir) {
    // 两代共存：新目录里已经有数据（可能是用户先装了 2.6.0），只补缺失。
    storage.mode = "merge";
    const source = listTree(legacyDir);
    storage.sourceCount = source.files.length;
    for (const file of source.files) {
      // 迁移记录由本次运行重新生成，不从旧目录继承（版本号必须是本次的）。
      if (file.rel === RECORD_NAME) continue;
      const to = path.join(targetDir, file.rel);
      if (!exists(to)) {
        storage.missing.push(file);
        continue;
      }
      const targetSize = safeSize(to);
      if (isHostBackupRel(file.rel) && targetSize !== file.size) {
        // 同名不同大小 = 两份不同的原件。新目录的可能才是宿主当前版本的原始文件，
        // 覆盖它就等于销毁回滚点；只警告，不动手。
        const note = `host-backups 同名文件大小不同（旧 ${file.size} B / 新 ${targetSize} B），保留新目录版本，绝不覆盖`;
        storage.conflicts.push({ from: file.abs, to, note });
        warnings.push(`${note}：${file.rel}`);
      }
    }
  } else if (targetIsDir) {
    storage.mode = "ready";
  } else if (targetOccupied || legacyOccupied) {
    storage.mode = "blocked";
  } else {
    storage.mode = "absent";
  }

  const presets = readPresets(home, warnings);
  for (const preset of presets) {
    if (preset.error) warnings.push(`预设读取失败 ${preset.file}：${preset.error}`);
  }

  const backups = inspectHostBackups(home);
  if (backups.empty.length) warnings.push(`host-backups 存在空备份，回滚会拿到空文件：${backups.empty.slice(0, 5).join("、")}`);
  if (backups.broken.length) warnings.push(`host-backups 元数据损坏：${backups.broken.slice(0, 5).join("；")}`);
  if (backups.error) warnings.push(`host-backups 无法读取：${backups.error}`);

  const recordPath = path.join(targetDir, RECORD_NAME);
  const record = { path: recordPath, exists: isFile(recordPath), version: undefined, at: undefined };
  if (record.exists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(recordPath, "utf8"));
      record.version = parsed?.version;
      record.at = parsed?.at;
    } catch (error) {
      warnings.push(`迁移记录无法解析（保留原文件不覆盖）：${error.message}`);
    }
  }

  // needed 只统计「真的会改变磁盘状态」的事：
  //   - 整目录改名
  //   - 并存补齐里确实有缺失文件
  //   - 预设里有旧模块名
  //   - 旧目录还在但迁移记录缺失（上一次可能跑到一半）
  // 全新安装（只有 dsh-purge-pro、没有 dsh-purge-safe）不写迁移记录：那会把
  // 「从未迁移过」写成「从旧名迁来了」，是假账。
  // 日志与 host-backups 体检永远只读，不参与 needed，否则第二次调用永远不为 false。
  const storageNeedsWork =
    storage.mode === "move" || (storage.mode === "merge" && storage.missing.length > 0);
  const presetsNeedWork = presets.some((preset) => preset.changed);
  const recordNeedsWork = !record.exists && legacyIsDir;
  const needed = errors.length === 0 && (storageNeedsWork || presetsNeedWork || recordNeedsWork);

  return { home, storage, presets, backups, record, warnings, errors, needed };
}

/* ------------------------------------------------------------------ */
/* 把分析结果翻译成动作列表（plan 与 migrate 共用，避免两边漂移）        */
/* ------------------------------------------------------------------ */

function collectItems(analysis) {
  const items = [];
  const { storage, presets, backups, record } = analysis;
  const legacyLog = path.join(os.tmpdir(), LEGACY_LOG_NAME);
  const targetLog = path.join(os.tmpdir(), LOG_NAME);

  if (storage.mode === "blocked") {
    items.push({
      kind: "storage-dir",
      from: storage.legacyDir,
      to: storage.targetDir,
      note: "存储路径被非目录占用，未做任何搬迁",
      op: { type: "blocked" },
    });
  } else if (storage.mode === "move") {
    items.push({
      kind: "storage-dir",
      from: storage.legacyDir,
      to: storage.targetDir,
      note: `整目录改名 ${LEGACY_STORAGE_DIR}/ → ${STORAGE_DIR}/（共 ${storage.sourceCount} 个文件；同盘 fs.renameSync，跨盘退化为递归 copy + 文件数校验后删源）`,
      op: { type: "move" },
    });
  } else if (storage.mode === "merge") {
    // 一个动作代表整批补缺文件：真实场景下 host-backups 可能有上百个文件，
    // 逐文件列动作会把 CLI 输出刷屏（实测 363 行），人看不出来到底干了什么。
    if (storage.missing.length) {
      const head = storage.missing.slice(0, 3).map((f) => f.rel).join("、");
      items.push({
        kind: "storage-dir",
        from: storage.legacyDir,
        to: storage.targetDir,
        note: `两目录并存：补 ${storage.missing.length} 个缺失文件（${head}${storage.missing.length > 3 ? " …" : ""}），不覆盖新目录已有文件`,
        op: { type: "merge-copy-batch", files: storage.missing },
      });
    }
    for (const conflict of storage.conflicts) {
      items.push({
        kind: "storage-dir",
        from: conflict.from,
        to: conflict.to,
        note: conflict.note,
        op: { type: "skip" },
      });
    }
    if (!storage.missing.length && !storage.conflicts.length) {
      items.push({
        kind: "storage-dir",
        from: storage.legacyDir,
        to: storage.targetDir,
        note: "两目录并存且无缺失文件（旧目录保留不删，留作人工核对）",
        op: { type: "skip" },
      });
    }
  } else if (storage.mode === "ready") {
    items.push({
      kind: "storage-dir",
      from: storage.legacyDir,
      to: storage.targetDir,
      note: "旧目录不存在，新目录已就绪，无需搬迁",
      op: { type: "skip" },
    });
  } else {
    items.push({
      kind: "storage-dir",
      from: storage.legacyDir,
      to: storage.targetDir,
      note: "两个存储目录都不存在，无需搬迁",
      op: { type: "skip" },
    });
  }

  for (const preset of presets) {
    const note = preset.error
      ? `读取失败，未改写：${preset.error}`
      : preset.changed
        ? `改写 ${preset.replacements} 处旧模块名；改写前先写 ${path.basename(preset.backup)}`
        : "内容已无旧模块名，跳过（不写备份）";
    items.push({ kind: "preset-file", from: preset.file, to: preset.file, note, op: { type: "preset", preset } });
  }

  items.push({
    kind: "log-file",
    from: legacyLog,
    to: targetLog,
    note: exists(legacyLog)
      ? `日志在 os.tmpdir()，按约定只报告不搬迁（当前 ${safeSize(legacyLog)} B；doctor 迁移期同时读新旧两个名字）`
      : "未发现旧日志（os.tmpdir()），无需处理",
    op: { type: "skip" },
  });

  items.push({
    kind: "stale-marker-check",
    from: backups.dir,
    to: backups.dir,
    note: describeHostBackups(backups),
    op: { type: "skip" },
  });

  items.push({
    kind: "migration-record",
    from: null,
    to: record.path,
    note: record.exists
      ? `迁移记录已存在（version=${record.version ?? "未知"}，at=${record.at ?? "未知"}），不覆盖`
      : "写入迁移记录，记下这次改名的来源、动作与目标版本",
    op: { type: "record" },
  });

  return items;
}

/* ------------------------------------------------------------------ */
/* 跨盘回退：递归 copy + 校验 + 删源                                     */
/* ------------------------------------------------------------------ */

/**
 * 复制整棵树，并逐个文件核对大小；只有「目标文件数 >= 源文件数，且每个源文件
 * 在目标端都存在且大小一致」才允许删源。`.dshpurge.bak` 一定要过这道核对 ——
 * 删掉旧目录后，新目录里的副本就是唯一原件。
 */
function copyTreeVerified(source, target) {
  fs.cpSync(source, target, { recursive: true, force: true });
  const sourceTree = listTree(source);
  const targetTree = listTree(target);
  if (targetTree.files.length < sourceTree.files.length)
    throw Error(`拷贝后文件数不足：源 ${sourceTree.files.length} / 目标 ${targetTree.files.length}`);
  let bytes = 0;
  for (const file of sourceTree.files) {
    const copy = path.join(target, file.rel);
    let stat;
    try {
      stat = fs.statSync(copy);
    } catch {
      throw Error(`拷贝后缺少文件：${file.rel}`);
    }
    if (!stat.isFile()) throw Error(`拷贝后目标不是普通文件：${file.rel}`);
    if (stat.size !== file.size)
      throw Error(`拷贝后大小不一致：${file.rel}（源 ${file.size} B / 目标 ${stat.size} B）`);
    bytes += file.size;
  }
  // 到这里每个文件（含全部 .bak）都已在目标端按大小核对过，源目录才允许删。
  removeTreeNoFollowSync(source);
  return { files: sourceTree.files.length, bytes, skipped: sourceTree.skipped.length };
}

/* ------------------------------------------------------------------ */
/* 执行单个动作                                                          */
/* ------------------------------------------------------------------ */

function applyPreset(preset, { dryRun, errors }) {
  if (preset.error) return { status: "error", note: `读取失败，未改写：${preset.error}` };
  if (!preset.changed) return { status: "skip", note: "内容已无旧模块名，跳过（不写备份）" };
  if (dryRun)
    return {
      status: "planned",
      note: `将改写 ${preset.replacements} 处旧模块名，并先备份为 ${path.basename(preset.backup)}`,
    };

  let backupCreated = false;
  try {
    const mode = fs.statSync(preset.file).mode;
    // 备份用 COPYFILE_EXCL：已存在就不覆盖。保留最早那份原文，才对得上「第一次改写前」。
    if (!exists(preset.backup)) {
      fs.copyFileSync(preset.file, preset.backup, fs.constants.COPYFILE_EXCL);
      backupCreated = true;
    }
    writeAtomic(preset.file, preset.next, mode);
    const written = fs.readFileSync(preset.file, "utf8");
    if (written !== preset.next) throw Error("写回内容与预期不一致");
    // 标记是补丁凭证，数量变了说明 renameModuleRefs 的遮蔽被绕过，立即回滚。
    const after = countMarkers(written);
    if (after !== preset.markerCount)
      throw Error(`${MARKER_PREFIX}…] 标记数量变化（${preset.markerCount} → ${after}）`);
    return {
      status: "done",
      note: `改写 ${preset.replacements} 处旧模块名；原件备份 ${path.basename(preset.backup)}${
        backupCreated ? "（本次新建）" : "（沿用已有备份，保留最早原件）"
      }`,
    };
  } catch (error) {
    // 回滚写本次读到的原始字节，不用旧备份：旧备份可能更早，回滚它等于吞掉用户后来的编辑。
    try {
      writeAtomic(preset.file, preset.bytes);
    } catch (restoreError) {
      errors.push(`预设回滚失败 ${preset.file}：${restoreError.message}`);
    }
    errors.push(`预设改写失败 ${preset.file}：${error.message}`);
    return { status: "error", note: `改写失败：${error.message}（已用原始字节回滚）` };
  }
}

function applyRecord(record, analysis, actions, { dryRun, errors }) {
  // 看执行时刻的真实文件，而不是分析时的快照：整目录 rename 可能把旧目录里
  // 已有的记录一起带过来，那种情况同样不覆盖。
  if (isFile(record.path)) {
    let version;
    try {
      version = JSON.parse(fs.readFileSync(record.path, "utf8"))?.version;
    } catch {
      /* 记录损坏也保留原文件，交给人看，不静默重写 */
    }
    return { status: "skip", note: `迁移记录已存在（version=${version ?? "未知"}），不覆盖（保留第一次迁移的时间戳）` };
  }
  if (!isDir(analysis.storage.targetDir))
    return { status: "skip", note: "新目录不存在，未写迁移记录" };
  // 只有「这次真的迁了什么」才留记录：旧目录存在（move/merge 的前提），或者
  // 前面已经有动作落地（例如只改了预设）。全新 2.6.0 安装不该被记成一次改名。
  const migratedThisRun =
    analysis.storage.legacyIsDir || actions.some((action) => action.status === "done");
  if (!migratedThisRun)
    return { status: "skip", note: "本次没有实际迁移动作，不写迁移记录（避免把全新安装记成改名）" };
  if (dryRun) return { status: "planned", note: `将写入 ${RECORD_NAME}（version=${TARGET_VERSION}）` };
  const payload = {
    from: LEGACY_STORAGE_DIR,
    at: new Date().toISOString(),
    actions: actions.map(({ kind, from, to, status, note }) => ({ kind, from, to, status, note })),
    version: TARGET_VERSION,
  };
  try {
    fs.mkdirSync(path.dirname(record.path), { recursive: true });
    // flag: "wx" —— 并发迁移时宁可失败也不覆盖别人刚写的记录。
    fs.writeFileSync(record.path, JSON.stringify(payload, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    return { status: "done", note: `写入 ${RECORD_NAME}（version=${TARGET_VERSION}）` };
  } catch (error) {
    if (error.code === "EEXIST") return { status: "skip", note: "并发写入，迁移记录已存在" };
    errors.push(`写迁移记录失败：${error.message}`);
    return { status: "error", note: `写迁移记录失败：${error.message}` };
  }
}

function executeItem(item, context) {
  const { dryRun, errors, actions, analysis } = context;
  switch (item.op.type) {
    case "blocked": {
      const note = "存储路径被非目录占用，未做任何搬迁";
      errors.push(note);
      return { status: "error", note };
    }
    case "skip":
      return { status: "skip", note: item.note };
    case "move": {
      if (dryRun) return { status: "planned", note: item.note };
      try {
        fs.mkdirSync(path.dirname(analysis.storage.targetDir), { recursive: true });
        fs.renameSync(analysis.storage.legacyDir, analysis.storage.targetDir);
        return { status: "done", note: `整目录改名完成（fs.renameSync，共 ${analysis.storage.sourceCount} 个文件）` };
      } catch (error) {
        if (!RENAME_FALLBACK_CODES.has(error.code)) {
          errors.push(`整目录改名失败：${error.message}`);
          return { status: "error", note: `fs.renameSync 失败（${error.code || error.message}）` };
        }
        // 跨盘 / 被占用：退化为复制。目标若已被上次失败留下半成品，cpSync 会补齐。
        try {
          const result = copyTreeVerified(analysis.storage.legacyDir, analysis.storage.targetDir);
          return {
            status: "done",
            note: `fs.renameSync 失败（${error.code}），已退化为递归 copy：${result.files} 个文件逐个核对大小一致后才删除源目录（含全部 ${BACKUP_SUFFIX}）`,
          };
        } catch (copyError) {
          errors.push(`回退复制失败：${copyError.message}（源目录与备份保持原样）`);
          return { status: "error", note: `回退复制失败：${copyError.message}，源目录未删` };
        }
      }
    }
    case "merge-copy-batch": {
      if (dryRun) return { status: "planned", note: item.note };
      let copied = 0;
      let skipped = 0;
      for (const file of item.op.files || []) {
        try {
          fs.mkdirSync(path.dirname(path.join(item.to, file.rel)), { recursive: true });
          fs.copyFileSync(file.abs, path.join(item.to, file.rel), fs.constants.COPYFILE_EXCL);
          copied += 1;
        } catch (error) {
          if (error.code === "EEXIST") { skipped += 1; continue; }
          errors.push(`补齐文件失败 ${file.rel}：${error.message}`);
        }
      }
      return { status: errors.length ? "error" : "done", note: `补齐 ${copied} 个缺失文件${skipped ? `，跳过 ${skipped} 个并发同名` : ""}` };
    }
    case "merge-copy": {
      if (dryRun) return { status: "planned", note: item.note };
      try {
        fs.mkdirSync(path.dirname(item.to), { recursive: true });
        // COPYFILE_EXCL：只补缺失。即使此刻新目录冒出同名文件，也保留新目录版本。
        fs.copyFileSync(item.from, item.to, fs.constants.COPYFILE_EXCL);
        return { status: "done", note: "补齐缺失文件（未覆盖新目录已有文件）" };
      } catch (error) {
        if (error.code === "EEXIST") return { status: "skip", note: "并发出现同名文件，保留新目录版本" };
        errors.push(`补齐文件失败 ${item.to}：${error.message}`);
        return { status: "error", note: `补齐失败：${error.message}` };
      }
    }
    case "preset":
      return applyPreset(item.op.preset, { dryRun, errors });
    case "record":
      return applyRecord(analysis.record, analysis, actions, { dryRun, errors });
    default:
      return { status: "skip", note: "未知动作，已跳过" };
  }
}

/* ------------------------------------------------------------------ */
/* 对外 API                                                             */
/* ------------------------------------------------------------------ */

/**
 * 只读计划：告诉调用方「需不需要迁移、将做哪些事、有哪些警告」。
 * 不变更任何文件（连备份都不写）。
 *
 * @param {string} dshHome
 * @returns {{needed:boolean, actions:Array<{kind:string,from:string|null,to:string|null,note:string}>, warnings:string[], errors:string[]}}
 */
export function migrationPlan(dshHome) {
  const analysis = analyzeHome(dshHome);
  const actions = collectItems(analysis).map(({ kind, from, to, note }) => ({ kind, from, to, note }));
  return {
    needed: analysis.needed,
    actions,
    warnings: [...analysis.warnings],
    errors: [...analysis.errors],
  };
}

/**
 * 执行迁移。dryRun 时只返回 planned，不落任何字节。
 *
 * 语义保证：
 *   - 旧目录在、新目录不在 → 整目录改名（失败退化为 copy + 校验 + 删源）。
 *   - 两目录并存 → 只补缺失文件；host-backups 同名不同大小只警告不覆盖。
 *   - 预设用 renameModuleRefs 改写，改写前留 `.pre-pro.bak`，标记数量校验不过就回滚。
 *   - 写 `dsh-purge-pro/migrated-from.json`（dryRun 不写）。
 *   - 幂等：第二次调用 needed === false，全部动作 skip，不新增备份。
 *   - 全程不删除任何 `.dshpurge.bak` 原件，不删除旧预设文件。
 *
 * @param {string} dshHome
 * @param {{dryRun?: boolean}} [options]
 * @returns {{ok:boolean, dryRun:boolean, needed:boolean, actions:Array<{kind:string,from:string|null,to:string|null,status:'done'|'skip'|'planned'|'error',note:string}>, errors:string[], warnings:string[]}}
 */
export function migrateHome(dshHome, { dryRun = false } = {}) {
  const analysis = analyzeHome(dshHome);
  const planned = dryRun === true;
  const actions = [];
  const errors = [...analysis.errors];
  const warnings = [...analysis.warnings];

  for (const item of collectItems(analysis)) {
    const outcome = executeItem(item, { dryRun: planned, errors, actions, analysis });
    actions.push({
      kind: item.kind,
      from: item.from,
      to: item.to,
      status: outcome.status,
      note: outcome.note,
    });
  }

  return {
    ok: errors.length === 0,
    dryRun: planned,
    needed: analysis.needed,
    actions,
    errors,
    warnings,
  };
}