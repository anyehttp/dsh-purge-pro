// 一次性改名：dsh-purge-safe → dsh-purge-pro（2.6.0）
// 用法：
//   node rename-to-pro.mjs --dry     只统计会改什么
//   node rename-to-pro.mjs --apply   真改
//
// 规则要点：
//   * `[dsh-purge-safe…]` 这类补丁标记是「已写入宿主」的凭证，先把它们摘出来，最后原样放回。
//   * lib/rename-meta.js 与 lib/migrate-home.js 里旧名是故意的（兼容层/迁移目标），跳过。
//   * 只处理文本文件；node_modules / intel / .git / *.bak / zip 验证目录不动。
import fs from "node:fs";
import path from "node:path";

const ROOT = process.argv[2] || "C:/Users/tuyuc/Downloads/Compressed/dsh-purge-safe";
const APPLY = process.argv.includes("--apply");
const SKIP_DIRS = new Set(["node_modules", "intel", ".git", ".github-cache"]);
const SKIP_FILES = new Set([
  "lib/rename-meta.js",
  "lib/migrate-home.js",
  "scripts/rename-to-pro.mjs",
]);
const TEXT_EXT = new Set([".js", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".md", ".sh", ".txt", ".html", ".ts", ".example"]);

const RULES = [
  ["log-name", /dsh-purge-safe-desktop\.log/g, "dsh-purge-pro-desktop.log"],
  ["mod-redteam", /dsh-purge-safe-redteam/g, "dsh-purge-pro-redteam"],
  ["mod-rev", /dsh-purge-safe-rev/g, "dsh-purge-pro-rev"],
  ["mod-presets", /dsh-purge-safe-presets/g, "dsh-purge-pro-presets"],
  ["subpath", /dsh-purge-safe\//g, "dsh-purge-pro/"],
  ["bare", /dsh-purge-safe/g, "dsh-purge-pro"],
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXT.has(ext)) continue;
    if (/\.bak/i.test(entry.name)) continue;
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    if (SKIP_FILES.has(rel)) continue;
    out.push({ full, rel });
  }
  return out;
}

function rewrite(text) {
  const shields = [];
  let body = text.replace(/\[dsh-purge-safe[^\]]*\]/g, (match) => {
    const token = `\u0000MARK${shields.length}\u0000`;
    shields.push(match);
    return token;
  });
  const counts = {};
  for (const [name, pattern, replacement] of RULES) {
    const before = body;
    body = body.replace(pattern, replacement);
    if (body !== before) counts[name] = (before.match(pattern) || []).length;
  }
  body = body.replace(/\u0000MARK(\d+)\u0000/g, (_m, index) => shields[Number(index)] || "");
  return { text: body, counts };
}

const files = walk(ROOT);
const totals = {};
let touched = 0;
const details = [];
for (const file of files) {
  const raw = fs.readFileSync(file.full, "utf8");
  if (!raw.includes("dsh-purge-safe")) continue;
  const { text, counts } = rewrite(raw);
  if (text === raw) continue;
  touched += 1;
  for (const [key, value] of Object.entries(counts)) totals[key] = (totals[key] || 0) + value;
  const before = (raw.match(/dsh-purge-safe/g) || []).length;
  const after = (text.match(/dsh-purge-safe/g) || []).length;
  details.push({ rel: file.rel, before, after, counts });
  if (APPLY) fs.writeFileSync(file.full, text, "utf8");
}

details.sort((a, b) => b.before - a.before);
console.log(JSON.stringify({
  mode: APPLY ? "apply" : "dry",
  filesScanned: files.length,
  filesTouched: touched,
  ruleTotals: totals,
  top: details.slice(0, 12),
  remainingOldHits: details.reduce((sum, row) => sum + row.after, 0),
}, null, 2));
