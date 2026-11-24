/**
 * --probe / --selftest：升级前的兼容性预判 + 发布前的自检。
 *
 * --probe 解决「官方发了新版，我这套补丁还能不能打」：直接把解包出来的新树指给它，
 * 它按 targetFiles/patchStatus 跑一遍（只读），告诉你哪些补丁会 pending/skip、
 * 哪些必需锚点已经消失。等价于我每次手工跑的 audit-host.mjs，但内置在插件里，
 * 升级当天就能自己算出来，不需要开发者。
 *
 * --selftest 是「补丁表本身有没有写错」的不变量检查：id 重复、replacement 为空、
 * RegExp 没写 g、markers 与 replace 不一致、变体没接进 ALL_PATCHES、BOM、exports
 * 指向不存在的文件……这些错在运行时表现都是「静默不生效」，只能靠自检抓。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as core from "./core.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.join(HERE, "..");

/* ---------- probe ---------- */

/** 从任意解包根推出 @deepseek-ai 目录。 */
export function resolveAiBaseFromRoot(root) {
  const candidates = [
    root,
    path.join(root, "dsh", "node_modules", "@deepseek-ai"),
    path.join(root, "resources", "app", "dsh", "node_modules", "@deepseek-ai"),
    path.join(root, "node_modules", "@deepseek-ai"),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, "dsh-agent-instructions", "lib", "index.js"))
        || fs.existsSync(path.join(dir, "dsh-system-prompt", "lib", "index.js"))) {
        return dir;
      }
    } catch { /* ignore */ }
  }
  return "";
}

function hostVersionOf(aiBase) {
  const guesses = [
    path.join(aiBase, "..", "package.json"),
    path.join(aiBase, "..", "..", "package.json"),
    path.join(aiBase, "..", "dsh-desktop", "package.json"),
    path.join(aiBase, "dsh-desktop", "package.json"),
    path.join(aiBase, "..", "dsh-desktop-runtime", "package.json"),
  ];
  for (const fp of guesses) {
    try {
      const json = JSON.parse(fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, ""));
      if (json && json.version) return { version: String(json.version), name: String(json.name || ""), file: fp };
    } catch { /* ignore */ }
  }
  return { version: "", name: "", file: "" };
}

/** 只读探针：给一棵解包树，算补丁落地情况。 */
export async function probeHost(root) {
  const aiBase = resolveAiBaseFromRoot(root);
  if (!aiBase) {
    return { root, ok: false, error: "这棵树里没找到 @deepseek-ai（需要解包后的 app 目录或 dsh/node_modules）" };
  }
  const status = await core.patchStatus(aiBase);
  const files = core.targetFiles(aiBase);
  const rows = [];
  const counts = { applied: 0, pending: 0, skipped: 0, na: 0 };
  for (const patch of core.ALL_PATCHES) {
    const s = status[patch.id] ?? "?";
    if (s === "applied") counts.applied += 1;
    else if (s === "pending") counts.pending += 1;
    else if (s === "skipped" || s === "missing_file") counts.skipped += 1;
    else if (s === "na") counts.na += 1;
    rows.push({ id: patch.id, name: patch.name, status: s, optional: Boolean(patch.optional) });
  }
  const missingFiles = [];
  for (const [key, value] of Object.entries(files)) {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    if (list.length === 0) missingFiles.push(key);
  }
  const host = hostVersionOf(aiBase);
  return {
    root,
    ok: true,
    aiBase,
    host,
    counts,
    total: core.ALL_PATCHES.length,
    rows,
    missingFiles,
    verdict: counts.skipped === 0 ? (counts.pending > 0 ? "ready" : "already") : "partial",
  };
}

export function formatProbe(results) {
  const out = [];
  out.push("dsh-purge-pro 宿主探针 / probe（只读，不写目标树）");
  for (const r of results) {
    out.push("");
    if (!r.ok) {
      out.push(`  ✗ ${r.root}`);
      out.push(`     ${r.error}`);
      continue;
    }
    const c = r.counts;
    const mark = r.verdict === "partial" ? "!" : "✓";
    out.push(`  ${mark} ${r.host.version || "?"}  ${r.aiBase}`);
    out.push(`     ${r.root}`);
    out.push(`     applied=${c.applied} pending=${c.pending} skipped=${c.skipped}${c.na ? ` na=${c.na}` : ""}  (共 ${r.total} 条)`);
    const bad = r.rows.filter((x) => x.status !== "applied" && x.status !== "pending" && x.status !== "na");
    if (bad.length) {
      out.push(`     静态跳过：${bad.map((x) => `#${x.id}${x.optional ? "(opt)" : ""}=${x.status}`).join(", ")}`);
    }
    if (r.missingFiles.length) out.push(`     无对应文件的目标键：${r.missingFiles.join(", ")}`);
    if (r.verdict === "ready") out.push("     → 可以 apply（全部 pending，锚点齐全）");
    else if (r.verdict === "already") out.push("     → 已经是清洗后的形态");
    else out.push("     → 有补丁会静态跳过：需要为新版本补变体（lib/rc5-variants.mjs / a23-variants.mjs 同型）");
  }
  out.push("");
  out.push("提示：把新版本的 app.asar 解包后指过来即可，例如");
  out.push("  dsh-purge-pro --probe D:\\dsh-builds\\a2-asar");
  return out.join("\n");
}

/* ---------- selftest ---------- */

function asLf(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

function patchReplacements(patch) {
  if (Array.isArray(patch.replacements)) return patch.replacements;
  return (patch.patterns ?? []).map((pattern) => ({ pattern, replace: patch.replace }));
}

export async function runSelfTest(options = {}) {
  const checks = [];
  const add = (id, ok, detail, hint = "") => checks.push({ id, ok, detail, hint });
  const patches = core.ALL_PATCHES;

  const ids = patches.map((p) => String(p.id));
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  add("patches.ids", dupes.length === 0, dupes.length ? `重复 id：${[...new Set(dupes)].join(",")}` : `${patches.length} 条补丁 id 唯一`);

  const empty = [];
  const badRequires = [];
  const markerMiss = [];
  const writtenCollision = [];
  for (const patch of patches) {
    const reps = patchReplacements(patch);
    if (!reps.length) empty.push(`#${patch.id}`);
    const hay = reps.map((rep) => asLf(rep.replace ?? "")).join("\n");
    for (const rep of reps) {
      if (rep.pattern instanceof RegExp) {
        if (rep.pattern.source.length === 0) empty.push(`#${patch.id}(regex)`);
      } else if (typeof rep.pattern !== "string" || rep.pattern.length === 0) {
        empty.push(`#${patch.id}(pattern)`);
      }
      if (rep.requires !== undefined && (typeof rep.requires !== "string" || rep.requires.length === 0)) {
        badRequires.push(`#${patch.id}`);
      }
      // 自匹配型：replace 里原样包含自己的锚点却不带 marker，等于每次 apply 都会
      // 再插一遍 → 文件越长越大。这类只能靠 marker 兜底，没 marker 就是隐患。
      if (rep.pattern instanceof RegExp) continue;
      const needle = asLf(rep.pattern);
      const written = asLf(rep.replace ?? "");
      if (!needle || !written.includes(needle)) continue;
      const hasTail = written.length > needle.length + 8;
      const hasMarker = /\[dsh-purge-safe/.test(written);
      if (!hasTail && !hasMarker) writtenCollision.push(`#${patch.id}`);
    }
    if (Array.isArray(patch.markers) && patch.markers.length > 0) {
      // markersAny=true 表示「任一标记出现即算落地」（同一补丁有多个文件/多种实现），
      // 这时要求全部出现会永远为假。
      const ok = patch.markersAny
        ? patch.markers.some((m) => hay.includes(asLf(m)))
        : patch.markers.every((m) => hay.includes(asLf(m)));
      if (!ok) markerMiss.push(`#${patch.id}`);
    }
  }
  add("patches.replacements", empty.length === 0, empty.length ? `空锚点：${empty.join(",")}` : `每条补丁都有非空锚点`);
  add("patches.requires", badRequires.length === 0, badRequires.length ? `requires 非字符串：${badRequires.join(",")}` : "requires 门都是非空字符串");
  add("patches.markers", markerMiss.length === 0, markerMiss.length
    ? `markers 与 replace 不自洽：${markerMiss.join(",")}（会导致 patchApplied 永远为假 → 反复 pending）`
    : "markers 与 replace 自洽");
  add("patches.selfmatch", writtenCollision.length === 0, writtenCollision.length
    ? `自匹配替换且无 marker（会无限追加）：${writtenCollision.join(",")}`
    : "自匹配型替换都带 marker 或尾部注释");

  try {
    // 直接读变体模块的运行时形态（而不是拿正则扫源码，源码里的引号/反引号会把
    // 字面量截断导致误报）。变体在 applyXxxVariants 里被推进目标补丁的
    // replacements，所以「变体 pattern 能在补丁里找到」就是接通的证据。
    const variantFiles = ["rc5-variants.mjs", "a23-variants.mjs"];
    const notWired = [];
    let totalVariants = 0;
    for (const file of variantFiles) {
      const mod = await import(`file:///${path.join(HERE, file).replace(/\\/g, "/")}`);
      const lists = [];
      for (const [key, value] of Object.entries(mod)) {
        if (!Array.isArray(value)) continue;
        if (!/VARIANTS|EXTRA_PATCHES/.test(key)) continue;
        lists.push({ key, value });
      }
      for (const { key, value } of lists) {
        for (const entry of value) {
          const reps = Array.isArray(entry.reps) ? entry.reps : (Array.isArray(entry.replacements) ? entry.replacements : []);
          if (entry.name && !entry.reps && !entry.replacements) {
            // RC5_EXTRA_PATCHES 这种整条新补丁：只要 id 在 ALL_PATCHES 里就算接通
            if (!patches.some((p) => String(p.id) === String(entry.id))) notWired.push(`${file}:${key}:${entry.id}`);
            continue;
          }
          for (const rep of reps) {
            totalVariants += 1;
            const target = patches.find((p) => String(p.id) === String(entry.id));
            if (!target) { notWired.push(`${file}:${key}:${entry.id}(无此补丁)`); continue; }
            const needle = rep.pattern instanceof RegExp ? rep.pattern.source : asLf(rep.pattern);
            const hay = patchReplacements(target)
              .map((r) => asLf(r.pattern instanceof RegExp ? r.pattern.source : r.pattern))
              .join("\n");
            if (!hay.includes(needle)) notWired.push(`${file}:${entry.id}`);
          }
        }
      }
    }
    add("variants.wired", notWired.length === 0, notWired.length
      ? `${notWired.length} 条变体没进 ALL_PATCHES：${[...new Set(notWired)].slice(0, 4).join(" | ")}`
      : `${totalVariants} 条变体锚点都已接进补丁表`);
  } catch (error) {
    add("variants.wired", false, `变体检查失败：${error && error.message ? error.message : error}`);
  }

  const pkgPath = path.join(PKG_ROOT, "package.json");
  const raw = fs.readFileSync(pkgPath);
  const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  let pkg = null;
  try { pkg = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")); } catch { /* ignore */ }
  add("pkg.bom", !bom, bom ? "package.json 带 BOM（installer/JSON.parse 会炸）" : "package.json 无 BOM");
  add("pkg.json", Boolean(pkg), pkg ? `version=${pkg.version}` : "package.json 解析失败");

  if (pkg) {
    const missingExports = [];
    for (const [key, target] of Object.entries(pkg.exports || {})) {
      if (typeof target !== "string") continue;
      if (!target.startsWith("./")) continue;
      const fp = path.join(PKG_ROOT, target);
      if (!fs.existsSync(fp)) missingExports.push(`${key} → ${target}`);
    }
    add("pkg.exports", missingExports.length === 0, missingExports.length ? `exports 指向不存在的文件：${missingExports.join(", ")}` : `${Object.keys(pkg.exports || {}).length} 个导出都存在`);
    const declared = Array.isArray(pkg.dshTargets) ? pkg.dshTargets : [pkg.dshTargets].filter(Boolean);
    const engines = pkg.engines && pkg.engines.node ? String(pkg.engines.node) : "";
    add("pkg.targets", declared.length > 0, declared.length ? `声明支持 ${declared.join(" / ")}${engines ? `，node ${engines}` : ""}` : "dshTargets 为空");
    const bundleFile = pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch ? pkg.dsh.bundle.patch : "";
    add("pkg.bundle", Boolean(bundleFile) && fs.existsSync(path.join(PKG_ROOT, bundleFile)),
      bundleFile ? `${bundleFile}${fs.existsSync(path.join(PKG_ROOT, bundleFile)) ? " 存在" : " 不存在"}` : "未声明 dsh.bundle.patch");
  }

  const bomJs = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(fp); continue; }
      if (!/\.(js|mjs|cjs|json|yml|yaml)$/.test(entry.name)) continue;
      const head = Buffer.alloc(3);
      const fd = fs.openSync(fp, "r");
      fs.readSync(fd, head, 0, 3, 0);
      fs.closeSync(fd);
      if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) bomJs.push(path.relative(PKG_ROOT, fp));
    }
  };
  walk(PKG_ROOT);
  add("src.bom", bomJs.length === 0, bomJs.length ? `带 BOM 的源文件：${bomJs.join(", ")}` : "全部源文件无 BOM");

  const okAll = checks.every((c) => c.ok);
  return { ok: okAll, checks, total: checks.length, failed: checks.filter((c) => !c.ok).length };
}

export function formatSelfTest(result) {
  const out = [];
  out.push("dsh-purge-pro 自检 / selftest");
  for (const c of result.checks) {
    out.push(`  ${c.ok ? "✓" : "✗"} ${c.id.padEnd(20)} ${c.detail}`);
    if (!c.ok && c.hint) out.push(`    → ${c.hint}`);
  }
  out.push("");
  out.push(result.ok ? `  ${result.total} 项全过，可以发布。` : `  ${result.failed}/${result.total} 项失败，先修再发。`);
  return out.join("\n");
}
