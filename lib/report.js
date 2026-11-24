import { hostFs } from "./extract-asar.js";
import * as core from "./core.js";

/**
 * 锚点审计报告：逐补丁 × 文件 × replacement 检查宿主上的命中情况。
 *
 * 三态（外加两种特殊态）：
 *   written      产物文本已在文件里（这条替换已落地）
 *   site         锚点原文还在、产物未出现（待应用；apply 会打上）
 *   gone         锚点和产物都不在 —— 上游重写/删行/换措辞，apply 会静默跳过
 *   missing_file 目标文件本身不存在（布局键在当前安装形态下无对应文件）
 *   absent       空替换（纯删除型）且锚点已不在 —— 无法区分「已删」与「从未存在」
 *
 * gone 的条目附带模糊探测：取锚点首个有信息量的行，与目标文件逐行算 token
 * bigram Dice 相似度，≥0.45 时给出候选行号——上游只是改了措辞时能直接指路。
 * 正则 pattern 只判匹配/不匹配（written 探测仍走文本包含），不参与模糊探测。
 */

function asLf(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

function fileKeysOf(patch) {
  return Array.isArray(patch.file) ? patch.file : [patch.file];
}

function patchReplacements(patch) {
  if (Array.isArray(patch.replacements)) return patch.replacements;
  return (patch.patterns ?? []).map((pat) => ({ pattern: pat, replace: patch.replace }));
}

function pathsOf(files, key) {
  const value = files ? files[key] : null;
  if (Array.isArray(value)) return value.filter(Boolean);
  return value ? [value] : [];
}

/* ---------- 模糊相似度 ---------- */

function bigramsOf(line) {
  const tokens = String(line).toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const counts = new Map();
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const gram = `${tokens[i]} ${tokens[i + 1]}`;
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  return counts;
}

function diceDistance(a, b) {
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const n of a.values()) totalA += n;
  for (const n of b.values()) totalB += n;
  for (const [gram, n] of a) {
    const m = b.get(gram);
    if (m) overlap += Math.min(n, m);
  }
  if (totalA + totalB === 0) return 0;
  return (2 * overlap) / (totalA + totalB);
}

function clip(text, max) {
  const s = String(text).trim();
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

/** 取 pattern 首个有信息量的行当探针。 */
function probeLineOf(needle) {
  const lines = asLf(needle).split("\n").map((l) => l.trim());
  for (const line of lines) {
    if (line.length < 12) continue;
    if (/^[/*#;\-]{2,}$/.test(line)) continue;
    return line;
  }
  return "";
}

function fuzzyLocate(needle, text) {
  const probe = probeLineOf(needle);
  if (!probe) return null;
  const probeGrams = bigramsOf(probe);
  if (!probeGrams) return null;
  const lines = text.split("\n");
  let best = null;
  for (let i = 0; i < lines.length; i += 1) {
    const grams = bigramsOf(lines[i]);
    if (!grams) continue;
    const score = diceDistance(probeGrams, grams);
    if (!best || score > best.score) best = { score, line: i + 1, text: lines[i] };
  }
  if (best && best.score >= 0.45) {
    return { score: Math.round(best.score * 100) / 100, line: best.line, text: clip(best.text, 160) };
  }
  return null;
}

function analyzeReplacement(rep, text) {
  const written = asLf(rep.replace ?? "");
  if (written && text.includes(written)) return { status: "written" };
  if (rep.pattern instanceof RegExp) {
    let matches = false;
    try {
      const flags = String(rep.pattern.flags || "").replace(/[gy]/g, "");
      matches = new RegExp(rep.pattern.source, flags).test(text);
    } catch {
      matches = false;
    }
    return { status: matches ? "site" : "gone", regex: true };
  }
  const needle = asLf(rep.pattern);
  if (needle && text.includes(needle)) return { status: "site" };
  if (!needle) return { status: "gone" };
  if (written === "") {
    // 纯删除型：锚点已不在。区分不了「已删除」与「从未存在」，单独标记。
    return { status: "absent" };
  }
  return { status: "gone", fuzzy: fuzzyLocate(needle, text) };
}

/**
 * 生成审计报告。
 * @param {object} input { aiBase, patches?, dshHome? }
 */
export function buildPatchReport(input = {}) {
  const aiBase = String(input.aiBase || "").trim();
  const patches = input.patches || core.ALL_PATCHES;
  const dshHome = input.dshHome || core.findDshHome();
  const files = core.targetFiles(aiBase, dshHome);
  const report = {
    aiBase,
    dshHome,
    generatedAt: new Date().toISOString(),
    summary: { written: 0, site: 0, gone: 0, absent: 0, missing_file: 0, files: 0 },
    patches: [],
  };
  for (const patch of patches) {
    const reps = patchReplacements(patch);
    const fileRows = [];
    for (const key of fileKeysOf(patch)) {
      for (const fp of pathsOf(files, key)) {
        let text = null;
        try {
          text = asLf(hostFs.readFileSync(fp, "utf8"));
        } catch {
          text = null;
        }
        if (text === null) {
          report.summary.missing_file += reps.length;
          fileRows.push({
            key,
            path: fp,
            missing: true,
            counts: { written: 0, site: 0, gone: 0, absent: 0 },
            reps: reps.map(() => ({ status: "missing_file" })),
          });
          continue;
        }
        const counts = { written: 0, site: 0, gone: 0, absent: 0 };
        const repRows = reps.map((rep) => {
          const row = analyzeReplacement(rep, text);
          counts[row.status] += 1;
          report.summary[row.status] += 1;
          return row;
        });
        report.summary.files += 1;
        fileRows.push({ key, path: fp, missing: false, counts, reps: repRows });
      }
    }
    report.patches.push({
      id: patch.id,
      name: patch.name,
      layer: patch.layer_en || patch.layer || "",
      optional: Boolean(patch.optional),
      files: fileRows,
    });
  }
  return report;
}

/** CLI 文本渲染。只展开有问题的补丁；全绿的只进汇总行。 */
export function formatPatchReport(report) {
  const out = [];
  const s = report.summary;
  out.push("dsh-purge-pro 锚点审计 / patch anchor report");
  out.push(`  宿主 / host   ${report.aiBase}`);
  out.push(`  生成 / at     ${report.generatedAt}`);
  out.push(`  replacement   written=${s.written} site=${s.site} gone=${s.gone} absent=${s.absent} missing_file=${s.missing_file}`);
  out.push("");
  const marks = { written: "✓", site: "…", gone: "✗", absent: "·", missing_file: "◌" };
  for (const patch of report.patches) {
    const interesting = patch.files.filter((f) => !f.missing
      && (f.counts.site > 0 || f.counts.gone > 0 || f.counts.absent > 0));
    const missing = patch.files.filter((f) => f.missing);
    if (!interesting.length && !missing.length) continue;
    const name = `#${String(patch.id).padEnd(2)} ${String(patch.name).padEnd(32)}`;
    out.push(`${name}${patch.optional ? "(opt) " : ""}${interesting
      .map((f) => `${f.key}: ${f.counts.written}✓ ${f.counts.site}… ${f.counts.gone}✗`)
      .join(" | ")}${missing.length ? ` | ${missing.map((f) => `${f.key}: 缺文件`).join(" | ")}` : ""}`);
    for (const file of interesting) {
      file.reps.forEach((rep, idx) => {
        if (rep.status === "written" || rep.status === "site") return;
        if (rep.status === "gone" && rep.fuzzy) {
          out.push(`    ✗ rep#${idx + 1} 锚点不在；最近似 L${rep.fuzzy.line} (相似度 ${rep.fuzzy.score}): ${rep.fuzzy.text}`);
        } else if (rep.status === "gone") {
          out.push(`    ✗ rep#${idx + 1} 锚点不在且无近似行（上游可能整段删除/重构）${rep.regex ? " [regex]" : ""}`);
        } else if (rep.status === "absent") {
          out.push(`    · rep#${idx + 1} 纯删除型且锚点已不在（无法区分已删/从未存在）`);
        }
      });
    }
  }
  out.push("");
  out.push("图例 / legend: ✓=已落地 …=锚点在待应用 ✗=锚点消失(apply 会静默跳过) ◌=目标文件缺 ·=删除型两可");
  return out.join("\n");
}
