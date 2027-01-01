import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import * as core from "./core.js";

export const SNAPSHOT_KEEP = 10;

export function dshHomeOf() {
  const env = process.env.DSH_HOME;
  if (env && String(env).trim()) return path.resolve(String(env).trim());
  return path.join(os.homedir(), ".dsh");
}

export function snapshotRoot(home = dshHomeOf()) {
  return path.join(home, "dsh-purge-pro", "snapshots");
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${ms}`;
}

function pluginVersion() {
  try {
    const raw = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return String(raw.version || "");
  } catch {
    return "";
  }
}

export function createSnapshot({ aiBase, label = "apply", home = dshHomeOf(), keep = SNAPSHOT_KEEP } = {}) {
  if (!aiBase) return { ok: false, error: "缺少 aiBase" };
  let files;
  try {
    files = core.targetFiles(aiBase, home);
  } catch (error) {
    return { ok: false, error: `列目标文件失败：${error instanceof Error ? error.message : String(error)}` };
  }
  const seen = new Set();
  const list = [];
  for (const key of Object.keys(files)) {
    const raw = files[key];
    const list0 = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const fp of list0) {
      const abs = path.resolve(fp);
      if (seen.has(abs)) continue;
      seen.add(abs);
      if (!fs.existsSync(abs)) continue;
      list.push(abs);
    }
  }
  if (list.length === 0) return { ok: false, error: "没有可快照的文件（宿主路径不对？）" };

  // 毫秒 + pid 压低同秒同 label 撞名概率；真撞上（EEXIST）再加序号重试。
  const root = snapshotRoot(home);
  const baseId = `${stamp()}-${process.pid}-${String(label).replace(/[^\w.-]+/g, "_")}`;
  let id = baseId;
  let dir = path.join(root, id);
  let filesDir = path.join(dir, "files");
  try {
    fs.mkdirSync(root, { recursive: true });
    for (let attempt = 1; ; attempt += 1) {
      try {
        fs.mkdirSync(dir);
        break;
      } catch (error) {
        if (error && error.code === "EEXIST" && attempt < 100) {
          id = `${baseId}-${attempt}`;
          dir = path.join(root, id);
          filesDir = path.join(dir, "files");
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    return { ok: false, error: `建快照目录失败：${error instanceof Error ? error.message : String(error)}` };
  }
  const entries = [];
  let bytes = 0;
  for (const abs of list) {
    let rel = path.relative(aiBase, abs);
    // aiBase 外的文件不能只按 basename 存：不同目录的同名文件（client.js 之类）会互相覆盖。
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      rel = path.join("_external", `${sha256(Buffer.from(abs)).slice(0, 16)}-${path.basename(abs)}`);
    }
    const dest = path.join(filesDir, rel);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const buf = fs.readFileSync(abs);
      fs.writeFileSync(dest, buf);
      bytes += buf.length;
      entries.push({ abs, rel, sha256: sha256(buf), size: buf.length });
    } catch {
    }
  }
  if (entries.length === 0) return { ok: false, error: "一个文件都没拷进去（权限？）" };

  const manifest = {
    id,
    label,
    createdAt: new Date().toISOString(),
    version: pluginVersion(),
    aiBase,
    files: entries.length,
    bytes,
    entries,
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  pruneSnapshots({ home, keep });
  return { ok: true, ...manifest, dir };
}

export function pruneSnapshots({ home = dshHomeOf(), keep = SNAPSHOT_KEEP } = {}) {
  const root = snapshotRoot(home);
  let names;
  try {
    names = fs.readdirSync(root).filter((n) => {
      try {
        return fs.statSync(path.join(root, n)).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return { ok: true, removed: [] };
  }
  names.sort();
  const removed = [];
  while (names.length > keep) {
    const name = names.shift();
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed.push(name);
    } catch {
    }
  }
  return { ok: true, removed };
}

export function listSnapshots({ home = dshHomeOf() } = {}) {
  const root = snapshotRoot(home);
  let names;
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const fp = path.join(root, name, "manifest.json");
    try {
      const m = JSON.parse(fs.readFileSync(fp, "utf8"));
      out.push({
        id: m.id || name,
        label: m.label || "",
        createdAt: m.createdAt || "",
        version: m.version || "",
        files: Number(m.files || 0),
        bytes: Number(m.bytes || 0),
        dir: path.join(root, name),
      });
    } catch {
    }
  }
  out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return out;
}

export function rollbackSnapshot(id, { home = dshHomeOf() } = {}) {
  if (!id) return { ok: false, error: "缺少快照 id" };
  const dir = path.join(snapshotRoot(home), String(id));
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return { ok: false, error: `找不到快照 ${id}` };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return { ok: false, error: `快照清单坏了：${error instanceof Error ? error.message : String(error)}` };
  }
  const entries = Array.isArray(manifest.entries) ? manifest.entries : [];
  if (entries.length === 0) return { ok: false, error: "快照里没有文件" };

  let restored = 0;
  let missing = 0;
  let failed = 0;
  const results = [];
  for (const e of entries) {
    const src = path.join(dir, "files", e.rel);
    try {
      if (!fs.existsSync(src)) {
        missing += 1;
        results.push({ file: e.abs, status: "missing" });
        continue;
      }
      const buf = fs.readFileSync(src);
      if (sha256(buf) !== e.sha256) {
        failed += 1;
        results.push({ file: e.abs, status: "corrupt" });
        continue;
      }
      if (fs.existsSync(e.abs)) {
        try {
          fs.writeFileSync(`${e.abs}.pre-rollback`, fs.readFileSync(e.abs));
        } catch {
        }
      } else {
        fs.mkdirSync(path.dirname(e.abs), { recursive: true });
      }
      fs.writeFileSync(e.abs, buf);
      restored += 1;
      results.push({ file: e.abs, status: "restored" });
    } catch (error) {
      failed += 1;
      results.push({ file: e.abs, status: "error", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: failed === 0 && missing === 0, id, restored, missing, failed, total: entries.length, results };
}

export function formatSnapshots(list) {
  if (!list || list.length === 0) return "还没有快照。";
  const lines = ["#  创建时间                  版本            文件   大小      标签"];
  for (const s of list) {
    const when = String(s.createdAt || "").replace("T", " ").slice(0, 19);
    lines.push(`${s.id}  ${when}  ${String(s.version).padEnd(14)}  ${String(s.files).padStart(4)}  ${String(Math.round(s.bytes / 1024)).padStart(6)} KB  ${s.label}`);
  }
  return lines.join("\n");
}

export function formatRollback(res) {
  if (!res.ok && res.error) return `回滚失败：${res.error}`;
  const lines = [`回滚 ${res.id}：恢复 ${res.restored}/${res.total}，缺失 ${res.missing}，失败 ${res.failed}`];
  for (const r of res.results || []) {
    if (r.status !== "restored") lines.push(`  ${r.status}  ${r.file}${r.error ? ` (${r.error})` : ""}`);
  }
  return lines.join("\n");
}
