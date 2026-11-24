/**
 * --doctor 预检：在真正改宿主文件之前，把「这台机器上会不会出事」判断清楚。
 *
 * 为什么需要：补丁是整段源码字面量比对，宿主一升级就可能出现三类静默失败——
 *   1. 锚点消失（apply 直接跳过，界面仍显示「完成」）
 *   2. 预设某一行 fiber 起不来（整份预设被下拉过滤掉，没有任何报错）
 *   3. 注入链路断在中间（注入文件写了，但没进 system prompt）
 * 这三类在日志里都只有一行 warn，用户在 GUI 上只会看到「没生效」。doctor 把
 * 它们变成可执行结论：哪里断了、为什么断、跑哪条命令修。
 *
 * 输出两种形态：人读（对齐的两列表格）与 --json（机器读，字段稳定）。
 * 退出码：0 = 全绿或仅提示；1 = 有 FAIL（不改宿主就一定会出问题）。
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import * as core from "./core.js";
import * as rules from "./rules.js";
import * as reapply from "./reapply.js";
import { buildPatchReport } from "./report.js";
import { detectHostVersion, declaredTargets, checkHostSupport, supportWarning } from "./hostversion.js";

const OK = "ok";
const WARN = "warn";
const FAIL = "fail";
const SKIP = "skip";

const MIN_NODE = [22, 5, 0];
// 2.3.0 起人设唯一自称「小y」；旧名保留为兼容判据，否则老机器上的旧注入会被误判成缺失。
const IDENTITY_MARKERS = ["小y", "IrisCode", "Little Code Sauce"];
const MARKER_IDENTITY = IDENTITY_MARKERS[0];
const MARKER_OPERATION = "[OPERATION: STABLE]";

function identityMarkerIn(text) {
  const body = String(text || "");
  return IDENTITY_MARKERS.find((mark) => body.includes(mark)) || "";
}

function versionOf(text) {
  return String(text || "").replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
}

function cmpVersion(a, b) {
  for (let i = 0; i < 3; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function readJsonSafe(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function readTextSafe(fp) {
  try {
    return fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/* ---------- 1. 运行时 ---------- */

function checkNode() {
  const current = versionOf(process.version);
  const ok = cmpVersion(current, MIN_NODE) >= 0;
  return {
    id: "runtime.node",
    title: "Node 运行时",
    status: ok ? OK : FAIL,
    detail: `${process.version}（node:sqlite 需要 >= ${MIN_NODE.join(".")}）`,
    fix: ok ? "" : "升级 dsh 自带的运行时，或用 ELECTRON_RUN_AS_NODE 跑桌面端二进制",
  };
}

async function probeSqlite() {
  let impl = null;
  try {
    impl = await import("node:sqlite");
  } catch (error) {
    return {
      id: "runtime.sqlite",
      title: "node:sqlite / FTS5",
      status: WARN,
      detail: `不可用：${error && error.message ? error.message : error}（只影响红队资产库，不影响破甲）`,
      fix: "升级到 Node >= 22.5；红队库会改用 REDTEAM_NO_FTS5=1 降级",
    };
  }
  try {
    const db = new impl.DatabaseSync(":memory:");
    let fts5 = false;
    try {
      db.exec("CREATE VIRTUAL TABLE __probe USING fts5(x)");
      fts5 = true;
    } catch {
      fts5 = false;
    }
    try { db.close(); } catch { /* ignore */ }
    return {
      id: "runtime.sqlite",
      title: "node:sqlite / FTS5",
      status: fts5 ? OK : WARN,
      detail: fts5 ? "DatabaseSync 可用，FTS5 已编译" : "DatabaseSync 可用，FTS5 缺失（全文检索降级）",
      fix: fts5 ? "" : "设 REDTEAM_NO_FTS5=1，或换带 FTS5 的 Node 构建",
    };
  } catch (error) {
    return {
      id: "runtime.sqlite",
      title: "node:sqlite / FTS5",
      status: WARN,
      detail: `DatabaseSync 初始化失败：${error && error.message ? error.message : error}`,
      fix: "红队资产库不可用，其余功能不受影响",
    };
  }
}

/* ---------- 2. 宿主与路径 ---------- */

async function checkHost(state) {
  const rows = [];
  rows.push({
    id: "host.surface",
    title: "运行形态 surface",
    status: OK,
    detail: `${state.surface}${state.web_no_package ? "（官方 asar，无 package 目录）" : ""}`,
    fix: "",
  });
  rows.push({
    id: "host.dsh_home",
    title: "DSH_HOME",
    status: state.dsh_home && fs.existsSync(state.dsh_home) ? OK : WARN,
    detail: state.dsh_home || "未定位",
    fix: state.dsh_home ? "" : "设 DSH_HOME 指向 dsh 的用户目录",
  });
  if (!state.ai_base) {
    rows.push({
      id: "host.ai_base",
      title: "补丁根目录",
      status: FAIL,
      detail: core.missingAiBaseMessage(),
      fix: "把 DSH_BASE 指到含 dsh-agent-instructions/lib 的 @deepseek-ai 目录",
    });
    return rows;
  }
  rows.push({
    id: "host.ai_base",
    title: "补丁根目录",
    status: OK,
    detail: state.ai_base,
    fix: "",
  });
  const writable = core.probeHostWritable(state.ai_base);
  rows.push({
    id: "host.writable",
    title: "宿主可写",
    status: writable.ok ? OK : FAIL,
    detail: writable.ok ? "可写" : `${writable.code} @ ${writable.dir}`,
    fix: writable.ok ? "" : "以管理员身份运行，或把 dsh 装到用户可写目录",
  });
  try {
    const detected = detectHostVersion({ aiBase: state.ai_base });
    const check = checkHostSupport(detected, declaredTargets());
    rows.push({
      id: "host.version",
      title: "宿主版本",
      status: check.ok ? OK : WARN,
      detail: `${detected.version || "未知"}（${detected.source || "?"}）${check.ok ? "" : ` / ${check.reason}`}`,
      fix: check.ok ? "" : (supportWarning(check) || "换回受支持的版本"),
    });
  } catch (error) {
    rows.push({
      id: "host.version",
      title: "宿主版本",
      status: WARN,
      detail: `探测失败：${error && error.message ? error.message : error}`,
      fix: "",
    });
  }
  rows.push({
    id: "host.asar",
    title: "asar 封装",
    status: state.asar_still_sealed ? WARN : OK,
    detail: state.asar_still_sealed ? "仍密封（补丁打在解包树上）" : "已解包",
    fix: state.asar_still_sealed ? "正常：插件会在重启时接管解包，无需处理" : "",
  });
  return rows;
}

/* ---------- 3. 补丁 ---------- */

async function checkPatches(state) {
  const rows = [];
  const total = core.ALL_PATCHES.length;
  const notApplied = core.ALL_PATCHES.filter((p) => {
    const s = state.patch_status[p.id];
    return s && s !== "applied" && s !== "na";
  });
  rows.push({
    id: "patch.summary",
    title: "补丁状态",
    status: notApplied.length === 0 ? OK : FAIL,
    detail: `${state.patches_applied}/${total} 已应用${state.patches_pending ? `，${state.patches_pending} 待应用` : ""}`,
    fix: notApplied.length === 0 ? "" : "跑 --apply（或面板点「应用清洗」）",
  });
  if (notApplied.length > 0) {
    rows.push({
      id: "patch.pending_list",
      title: "待处理补丁",
      status: WARN,
      detail: notApplied.map((p) => `#${p.id} ${p.name}=${state.patch_status[p.id]}`).join(", "),
      fix: "",
    });
  }
  try {
    const report = buildPatchReport({ aiBase: state.ai_base, dshHome: state.dsh_home });
    const gone = [];
    const stale = [];
    for (const patch of report.patches) {
      const status = state.patch_status[patch.id];
      const applied = status === "applied";
      for (const file of patch.files) {
        if (file.missing) continue;
        file.reps.forEach((rep, idx) => {
          if (rep.status !== "gone") return;
          const row = {
            id: patch.id,
            name: patch.name,
            optional: patch.optional,
            key: file.key,
            rep: idx + 1,
            fuzzy: rep.fuzzy || null,
            regex: Boolean(rep.regex),
          };
          // 宿主上已经绿了的补丁，锚点消失是正常的（产物已写入，原文当然不在了，
          // 或者这条 rep 属于别的版本形态）。只有「没落地 + 锚点也不在」才会被
          // apply 静默跳过，那才是要报的。
          if (applied) stale.push(row);
          else gone.push(row);
        });
      }
    }
    const hard = gone.filter((g) => !g.optional);
    rows.push({
      id: "patch.anchors",
      title: "锚点存活",
      status: hard.length === 0 ? OK : WARN,
      detail: hard.length === 0
        ? `无必需锚点丢失（另有 ${stale.length} 处属已应用补丁的其它版本形态，正常）`
        : `${hard.length} 处必需锚点已消失（apply 会静默跳过）`,
      fix: hard.length === 0 ? "" : "宿主已升级：先看 --report 的近似行，再补变体（lib/a23-variants.mjs 同型）",
    });
    for (const g of hard.slice(0, 8)) {
      rows.push({
        id: `patch.anchor.${g.id}.${g.rep}`,
        title: `锚点缺失 #${g.id} ${g.name}`,
        status: WARN,
        detail: `${g.key} rep#${g.rep}${g.regex ? " [regex]" : ""}${g.fuzzy ? ` → 最近似 L${g.fuzzy.line}（${g.fuzzy.score}）${g.fuzzy.text}` : " → 无近似行（整段重构）"}`,
        fix: "",
      });
    }
    if (hard.length > 8) {
      rows.push({
        id: "patch.anchor.more",
        title: "锚点缺失（略）",
        status: WARN,
        detail: `另有 ${hard.length - 8} 处，完整清单见 --report`,
        fix: "",
      });
    }
  } catch (error) {
    rows.push({
      id: "patch.anchors",
      title: "锚点存活",
      status: WARN,
      detail: `审计失败：${error && error.message ? error.message : error}`,
      fix: "",
    });
  }
  return rows;
}

/* ---------- 4. 预设 ---------- */

function findPresetDirs(dshHome) {
  const root = path.join(String(dshHome || ""), ".agent-presets");
  if (!root || !fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const file = path.join(dir, "agent.cordis.yml");
    if (fs.existsSync(file)) out.push({ id: entry.name, dir, file });
  }
  return out;
}

function listAgentsExportAvailable(aiBase) {
  const pkg = path.join(String(aiBase || ""), "dsh-tool-subagent-control", "package.json");
  const json = readJsonSafe(pkg);
  if (!json) return null;
  return Boolean(json.exports && json.exports["./list-agents"]);
}

/**
 * 插件自己有没有兜底。2.0.7 起 presets-plugin 会在内存里把不可用的 list-agents
 * 行禁用（disableUnavailableListAgentsInDefinition），2.0.6 起 preset-compat 会把
 * legacy toolFilter 迁移成子预设。两者都在的话，磁盘上残留这些行**不会**让预设挂掉，
 * doctor 就不该报 FAIL，否则每台机器都会被自己吓一次。
 */
function pluginGuards() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const presets = readTextSafe(path.join(here, "presets-plugin.js")) || "";
  const compat = readTextSafe(path.join(here, "preset-compat.js")) || "";
  const redteam = readTextSafe(path.join(here, "redteam", "index.js")) || "";
  return {
    listAgents: presets.includes("disableUnavailableListAgentsInDefinition") || redteam.includes("disableUnavailableListAgents"),
    toolFilter: compat.includes("migratePresetDefinition"),
  };
}

function checkPresets(state) {
  const rows = [];
  const presets = findPresetDirs(state.dsh_home);
  if (!presets.length) {
    rows.push({
      id: "preset.none",
      title: "预设目录",
      status: WARN,
      detail: `未找到 ${path.join(String(state.dsh_home || ""), ".agent-presets")}`,
      fix: "重启 dsh，让 presets 插件重新落盘模板",
    });
    return rows;
  }
  const canList = listAgentsExportAvailable(state.ai_base);
  const guards = pluginGuards();
  const fatal = [];
  const cosmetic = [];
  for (const preset of presets) {
    const text = readTextSafe(preset.file);
    if (text === null) continue;
    const lines = text.split("\n");
    let toolFilter = 0;
    let listAgentsEnabled = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/\btoolFilter\b/.test(line)) toolFilter += 1;
      if (/dsh-tool-subagent-control\/list-agents/.test(line)) {
        const window = lines.slice(i, i + 6).join("\n");
        if (!/disabled:\s*true/.test(window)) listAgentsEnabled += 1;
      }
    }
    if (toolFilter > 0) {
      const row = { id: preset.id, kind: "toolFilter", count: toolFilter };
      (guards.toolFilter ? cosmetic : fatal).push(row);
    }
    if (listAgentsEnabled > 0 && canList === false) {
      const row = { id: preset.id, kind: "list-agents", count: listAgentsEnabled };
      (guards.listAgents ? cosmetic : fatal).push(row);
    }
  }
  const listState = canList === null ? "未知" : canList ? "可用" : "不可用";
  rows.push({
    id: "preset.scan",
    title: "预设体检",
    status: fatal.length === 0 ? OK : FAIL,
    detail: fatal.length === 0
      ? `${presets.length} 份预设可注册（list-agents 子路径${listState}${cosmetic.length ? `；磁盘残留 ${cosmetic.length} 处已由插件兜底` : ""}）`
      : fatal.map((p) => `${p.id}: ${p.kind}×${p.count}`).join("，"),
    fix: fatal.length === 0 ? "" : "跑 --doctor --fix（自动禁掉不可用的 list-agents 行）",
  });
  for (const p of fatal) {
    rows.push({
      id: `preset.${p.id}.${p.kind}`,
      title: `预设 ${p.id}`,
      status: FAIL,
      detail: p.kind === "list-agents"
        ? `${p.count} 行 list-agents 未禁用，宿主没有该子路径导出 → 整份预设会被判定损坏并从下拉消失`
        : `${p.count} 处 toolFilter 遗留，且插件没有迁移逻辑 → registry 会忽略这些行`,
      fix: "跑 --doctor --fix",
    });
  }
  for (const p of cosmetic) {
    rows.push({
      id: `preset.${p.id}.${p.kind}.soft`,
      title: `预设 ${p.id}（已兜底）`,
      status: OK,
      detail: p.kind === "list-agents"
        ? `磁盘上 ${p.count} 行 list-agents 仍 enabled，注册时插件会临时禁用（无需处理）`
        : `磁盘上 ${p.count} 处 toolFilter 遗留，注册时会被迁移成子预设（无需处理）`,
      fix: "",
    });
  }
  return rows;
}

/* ---------- 5. 注入链路 ---------- */

function tailLog(file, maxBytes = 65536) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

function parseLastAssemble(logText) {
  const lines = String(logText || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes("[assemble.rewrite]")) continue;
    const m = {};
    for (const token of lines[i].replace(/^.*?\[assemble\.rewrite\]\s*/, "").split(/\s+/)) {
      const eq = token.indexOf("=");
      if (eq > 0) m[token.slice(0, eq)] = token.slice(eq + 1);
    }
    return m;
  }
  return null;
}

function checkInject(state) {
  const rows = [];
  const file = core.findOverrideFile(state.dsh_home);
  const text = core.readPromptInjectFileSync(state.dsh_home);
  const bytes = Buffer.byteLength(String(text || ""), "utf8");
  const identityMark = identityMarkerIn(text);
  const hasIdentity = identityMark.length > 0;
  const hasOperation = String(text || "").includes(MARKER_OPERATION);
  rows.push({
    id: "inject.file",
    title: "注入正文",
    status: bytes > 0 && hasIdentity ? OK : FAIL,
    detail: `${file} · ${bytes} B${bytes ? (hasIdentity ? ` · 含 ${identityMark}` : " · 缺人设标记") : " · 空/不存在"}`,
    fix: bytes && hasIdentity ? "" : "跑 --apply 会重建默认注入文件，或 --edit 自己写",
  });
  if (hasIdentity && !hasOperation) {
    rows.push({
      id: "inject.marker",
      title: "注入标记",
      status: WARN,
      detail: `有 ${identityMark} 但没有 [OPERATION: STABLE]（可能是旧版或自己改过）`,
      fix: "如需完整规则集，从新包覆盖 prompt-inject.md",
    });
  }
  const stateFile = core.overrideStatePath ? core.overrideStatePath(state.dsh_home) : "";
  if (stateFile) {
    const json = readJsonSafe(stateFile);
    if (!json) {
      rows.push({
        id: "inject.state",
        title: "注入状态文件",
        status: WARN,
        detail: `${stateFile} 缺失或不可解析`,
        fix: "重跑 --apply 会补齐",
      });
    } else {
      const customized = json.hash !== json.seedHash;
      rows.push({
        id: "inject.state",
        title: "注入状态文件",
        status: OK,
        detail: `hash=${String(json.hash || "").slice(0, 12)} seed=${String(json.seedHash || "").slice(0, 12)}（${customized ? "用户已改" : "与出厂一致"}）`,
        fix: "",
      });
    }
  }
  const logFile = path.join(os.tmpdir(), "dsh-purge-pro-desktop.log");
  const logText = tailLog(logFile);
  if (!logText) {
    rows.push({
      id: "inject.log",
      title: "装配日志",
      status: WARN,
      detail: `${logFile} 不存在（dsh 尚未在插件启用后处理过 LLM 请求）`,
      fix: "在 GUI 里发一条消息再看",
    });
  } else {
    const last = parseLastAssemble(logText);
    const injectBytes = Number(last?.injectBytes || 0);
    const anchor = last?.anchorApplied === "true";
    rows.push({
      id: "inject.log",
      title: "装配日志（最后一次 assemble）",
      status: injectBytes > 0 ? OK : FAIL,
      detail: last
        ? `injectBytes=${injectBytes} anchorApplied=${last.anchorApplied} mode=${last.mode || "?"} fullBytes=${last.fullBytes || "?"}`
        : "日志里没有 [assemble.rewrite] 行",
      fix: injectBytes > 0 ? "" : "装配时注入为空：查 DSH_HOME 是否与插件一致（GUI 侧栏状态页会显示）",
    });
    if (last && injectBytes === 0) {
      rows.push({
        id: "inject.log.empty",
        title: "装配注入为空",
        status: FAIL,
        detail: "插件加载了但每次 assembly 都没拿到正文（readInjectFallback 返回空）",
        fix: "确认 prompt-inject.md 在 DSH_HOME 下、且 dsh 用户有读权限",
      });
    }
  }
  return rows;
}

/* ---------- 6. 会话实证 ---------- */

function splitZstdFrames(buf, step = 512) {
  const frames = [];
  let s = 0;
  while (s < buf.length - 4) {
    if (buf.readUInt32LE(s) !== 0xfd2fb528) {
      s += 1;
      continue;
    }
    let done = false;
    for (let e = s + 9; e <= buf.length; e += step) {
      try {
        const out = zlib.zstdDecompressSync(buf.subarray(s, e));
        frames.push({ start: s, end: e, out });
        s = e;
        done = true;
        break;
      } catch {
        /* 继续加长 */
      }
    }
    if (!done) break;
  }
  return frames;
}

function latestSessionFiles(dshHome, limit = 3) {
  const root = path.join(String(dshHome || ""), "sessions");
  if (!root || !fs.existsSync(root)) return [];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fp, depth + 1);
      else if (entry.name === "session.v4.jsonl.zstd") {
        try {
          found.push({ fp, mtime: fs.statSync(fp).mtimeMs, size: fs.statSync(fp).size });
        } catch { /* ignore */ }
      }
    }
  };
  walk(root, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, limit);
}

function checkSessions(state) {
  const rows = [];
  const files = latestSessionFiles(state.dsh_home, 3);
  if (!files.length) {
    rows.push({
      id: "session.none",
      title: "会话实证",
      status: WARN,
      detail: "没找到 session.v4.jsonl.zstd",
      fix: "在 GUI 里发一条消息后再跑",
    });
    return rows;
  }
  if (typeof zlib.zstdDecompressSync !== "function") {
    rows.push({
      id: "session.zstd",
      title: "会话实证",
      status: SKIP,
      detail: `当前 Node ${process.version} 无 zstdDecompressSync（需 >= 22.15）`,
      fix: "",
    });
    return rows;
  }
  let hit = null;
  let scanned = 0;
  for (const file of files) {
    let buf = null;
    try {
      buf = fs.readFileSync(file.fp);
    } catch {
      continue;
    }
    const frames = splitZstdFrames(buf);
    scanned += 1;
    for (const frame of frames) {
      const text = frame.out.toString("utf8");
      const mark = identityMarkerIn(text);
      if (!mark) continue;
      const idx = text.indexOf(mark);
      hit = {
        session: path.basename(path.dirname(file.fp)),
        bytes: file.size,
        mark,
        context: text.slice(Math.max(0, idx - 80), idx + 80).replace(/\s+/g, " "),
      };
      break;
    }
    if (hit) break;
  }
  rows.push({
    id: "session.proof",
    title: "会话实证",
    status: hit ? OK : WARN,
    detail: hit
      ? `最近 ${scanned} 条会话里命中 ${hit.session}（${hit.bytes} B，标记 ${hit.mark}）：…${hit.context}…`
      : `最近 ${scanned} 条会话都没解出人设标记（可能都是空壳会话，或注入确实没进 system prompt）`,
    fix: hit ? "" : "先在 GUI 发一条长一点的请求，再看 --doctor；仍为 warn 就看 inject.log 一行",
  });
  return rows;
}

/* ---------- 7. 版本戳 ---------- */

function pluginVersion() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkg = readJsonSafe(path.join(here, "..", "package.json"));
  return pkg && pkg.version ? String(pkg.version) : "unknown";
}

function checkStamp() {
  const rows = [];
  const stamp = reapply.readAppliedStamp();
  const version = pluginVersion();
  rows.push({
    id: "stamp.applied",
    title: "应用版本戳",
    status: stamp && stamp.sha ? OK : WARN,
    detail: stamp ? `${stamp.version || "?"} / ${stamp.sha}` : "无",
    fix: stamp ? "" : "跑 --apply 会写戳",
  });
  if (stamp && stamp.version && version !== "unknown" && stamp.version !== version) {
    rows.push({
      id: "stamp.mismatch",
      title: "版本戳与插件版本",
      status: WARN,
      detail: `戳 ${stamp.version} ≠ 插件 ${version}`,
      fix: "跑一次 --apply 对齐（否则 settle 会反复要求重启）",
    });
  }
  return rows;
}

/* ---------- 8. 自愈 ---------- */

function disableListAgentsRows(file) {
  const text = readTextSafe(file);
  if (text === null) return 0;
  const lines = text.split("\n");
  let fixed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/dsh-tool-subagent-control\/list-agents/.test(lines[i])) continue;
    const window = lines.slice(i, i + 6).join("\n");
    if (/disabled:\s*true/.test(window)) continue;
    const indent = (lines[i].match(/^(\s*)/) || ["", ""])[1];
    // 该行是 name: 值时，把 disabled 插到同一条目缩进下
    lines.splice(i + 1, 0, `${indent}disabled: true`);
    fixed += 1;
  }
  if (fixed > 0) core.atomicWriteSync(file, lines.join("\n"), "utf8");
  return fixed;
}

export async function runDoctorFixes(state, rows) {
  const done = [];
  const needInject = rows.some((r) => r.id === "inject.file" && r.status === FAIL);
  if (needInject) {
    try {
      const r = await core.installOverride(state.dsh_home, true);
      done.push({ action: "installOverride", ok: Boolean(r && r.ok !== false), detail: core.findOverrideFile(state.dsh_home) });
    } catch (error) {
      done.push({ action: "installOverride", ok: false, detail: String(error && error.message ? error.message : error) });
    }
  }
  for (const preset of findPresetDirs(state.dsh_home)) {
    const n = disableListAgentsRows(preset.file);
    if (n > 0) done.push({ action: "disableListAgents", ok: true, detail: `${preset.id}: ${n} 行` });
  }
  return done;
}

/* ---------- 9. 主流程 ---------- */

/**
 * 离线漏洞库体检（2.4.0）。
 * 这一项存在的理由：2.3.0 上线时 `--kb` / `--kb-map` 在本机一直是空结果 ——
 * cve.db 从来没构建过，但命令不报错，只是"没找到"。这种静默空壳比报错更费时间，
 * 所以在预检里显式说一句：有库没有、多大规模、要不要去构建。
 */
async function checkKnowledge(state) {
  const root = path.join(state.dsh_home || "", "redteam")
  const kbPath = path.join(root, "kb", "cve.db")
  const exists = (() => { try { return fs.statSync(kbPath).size } catch { return 0 } })()
  if (!exists) {
    return [{
      title: "离线漏洞库",
      status: WARN,
      detail: "cve.db 还没构建（--kb / --kb-map 会一直是空结果）",
      fix: "dsh-purge-pro --kb-build（联网一次，之后离线可用）",
    }]
  }
  let info = null
  try {
    /* 动态 import：doctor 是预检工具，不该因为红队子系统加载失败而整体挂掉 */
    const mod = await import("./redteam/cve-db.js")
    info = mod.cveDbStatus(root)
  } catch { info = null }
  const mb = (exists / 1048576).toFixed(0)
  if (!info || info.available !== true) {
    return [{
      title: "离线漏洞库",
      status: WARN,
      detail: `cve.db 有 ${mb} MB 但读不出来（版本不匹配或文件损坏）`,
      fix: "删掉后重跑 --kb-build",
    }]
  }
  const counts = `CVE ${info.count} · 模板 ${info.templates?.count || 0} · exploit ${info.exploits?.count || 0} · POC ${info.poc_github?.count || 0}`
  return [{
    title: "离线漏洞库",
    status: info.stale ? WARN : OK,
    detail: `${mb} MB · ${counts}${info.stale ? ` · 已 ${info.age_days} 天，建议重建` : ""}`,
  }]
}

/**
 * 逆向模式体检：预设是否落盘、rev.db 能否打开、环境缺几项。
 *
 * 理由和 checkPresets 一致：预设 broken 时下拉里就是"看不见"，没有报错，
 * 用户只会反复重装。这里显式说出三个可验证的点。
 */
async function checkRev(state) {
  const home = state.dsh_home || ""
  const presetFile = path.join(home, ".agent-presets", "rev", "agent.cordis.yml")
  let presetSize = 0
  try { presetSize = fs.statSync(presetFile).size } catch { presetSize = 0 }
  if (!presetSize) {
    return [{
      title: "逆向模式",
      status: WARN,
      detail: "预设没落盘（下拉里不会出现「逆向模式」）",
      fix: "重启 dsh：插件 boot 时会写 $DSH_HOME/.agent-presets/rev/",
    }]
  }
  const rows = []
  rows.push({
    title: "逆向模式",
    status: OK,
    detail: `预设 ${presetSize} B · ${presetFile}`,
  })
  // 台账：只验能不能开，不建库（避免 doctor 产生副作用）
  const dbFile = path.join(home, "rev", "rev.db")
  let dbSize = 0
  try { dbSize = fs.statSync(dbFile).size } catch { dbSize = 0 }
  if (dbSize) {
    try {
      const mod = await import("./rev/store-core.js")
      const store = new mod.RevStore(path.join(home, "rev"))
      const stats = store.stats()
      store.close()
      rows.push({
        title: "逆向台账",
        status: OK,
        detail: `${(dbSize / 1024).toFixed(0)} KB · 目标 ${stats.targets} · 发现 ${stats.findings} · 补丁 ${stats.patches} · 流水 ${stats.steps}`,
      })
    } catch (error) {
      rows.push({
        title: "逆向台账",
        status: WARN,
        detail: `rev.db 打不开：${error && error.message ? error.message : String(error)}`,
        fix: "确认 Node >= 22.5（内置 node:sqlite）",
      })
    }
  } else {
    rows.push({
      title: "逆向台账",
      status: OK,
      detail: "还没建过目标（首次 rev_target_open 时自动建库）",
    })
  }
  // 环境清单：只统计缺失数量，明细让 `--rev-env` 出
  try {
    const env = await import("./rev/env.js")
    const list = env.envStatus({ getEnv: () => null })
    const missing = env.missingRows(list)
    rows.push({
      title: "逆向环境",
      status: OK,
      detail: `已装 ${list.length - missing.length}/${list.length}（明细：dsh-purge-pro --rev-env）`,
    })
  } catch { /* 环境清单读不出来不影响结论 */ }
  return rows
}

export async function runDoctor(input = {}) {
  const state = await core.gatherState(input);
  const rows = [];
  rows.push(checkNode());
  const sqlite = await probeSqlite();
  if (sqlite) rows.push(sqlite);
  rows.push(...(await checkHost(state)));
  if (state.ai_base) {
    rows.push(...(await checkPatches(state)));
    rows.push(...checkPresets(state));
  }
  rows.push(...checkInject(state));
  rows.push(...(await checkKnowledge(state)));
  rows.push(...(await checkRev(state)));
  if (input.deep === true) rows.push(...checkSessions(state));
  rows.push(...checkStamp());
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const row of rows) counts[row.status] += 1;
  const fixes = input.fix === true ? await runDoctorFixes(state, rows) : [];
  return {
    generatedAt: new Date().toISOString(),
    pluginVersion: pluginVersion(),
    surface: state.surface,
    dshHome: state.dsh_home,
    aiBase: state.ai_base,
    hostVersion: (() => {
      try { return detectHostVersion({ aiBase: state.ai_base }).version || ""; } catch { return ""; }
    })(),
    counts,
    verdict: counts.fail > 0 ? "fail" : counts.warn > 0 ? "warn" : "ok",
    rows,
    fixes,
  };
}

const MARKS = { ok: "✓", warn: "!", fail: "✗", skip: "-" };

export function formatDoctor(report) {
  const out = [];
  const width = Math.max(...report.rows.map((r) => r.title.length), 8);
  out.push("dsh-purge-pro 预检 / doctor");
  out.push(`  plugin ${report.pluginVersion}  ·  host ${report.hostVersion || "?"}  ·  surface ${report.surface}`);
  out.push(`  DSH_HOME ${report.dshHome}`);
  if (report.aiBase) out.push(`  aiBase   ${report.aiBase}`);
  out.push("");
  for (const row of report.rows) {
    out.push(`  ${MARKS[row.status]} ${row.title.padEnd(width)}  ${row.detail}`);
    if (row.status !== OK && row.fix) out.push(`    ${" ".repeat(width)}  → ${row.fix}`);
  }
  out.push("");
  const c = report.counts;
  out.push(`  结论 ${report.verdict.toUpperCase()}  ok=${c.ok} warn=${c.warn} fail=${c.fail}${c.skip ? ` skip=${c.skip}` : ""}`);
  if (report.fixes.length) {
    out.push("");
    out.push("  自动修复：");
    for (const f of report.fixes) out.push(`    ${f.ok ? "✓" : "✗"} ${f.action} ${f.detail}`);
  }
  if (report.verdict === "ok") out.push("  可以放心 --apply。");
  if (report.verdict === "fail") out.push("  先按上面的 → 处理后重跑 --doctor。");
  return out.join("\n");
}
