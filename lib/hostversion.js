import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostFs, diskFs, asarArchiveIsFile } from "./extract-asar.js";
import * as desktop from "./desktop.js";


function readJsonSafe(fp) {
  try {
    if (!fp) return null;
    const raw = hostFs.readFileSync(fp, "utf8");
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function appDirCandidatesFromAiBase(aiBase) {
  const out = [];
  try {
    let dir = path.normalize(String(aiBase || ""));
    for (let i = 0; i < 6 && dir; i += 1) {
      const parent = path.dirname(dir);
      if (!parent || parent === dir) break;
      out.push(parent);
      dir = parent;
    }
  } catch { /* ignore */ }
  return out;
}

function looksLikeHostPackage(pkg) {
  if (!pkg) return false;
  const name = String(pkg.name || "");
  return name === "@deepseek-ai/dsh-desktop"
    || name === "@deepseek-ai/dsh-desktop-runtime"
    || name === "@deepseek-ai/dsh"
    || /dsh-desktop/i.test(name);
}

function versionOf(pkg) {
  const v = String(pkg && pkg.version || "").trim();
  return v;
}


function asarReadHeader(afs, asarPath) {
  const fd = afs.openSync(asarPath, "r");
  try {
    const pre = Buffer.alloc(16);
    if (afs.readSync(fd, pre, 0, 16, 0) !== 16) throw new Error("asar header truncated");
    if (pre.readUInt32LE(0) !== 4) throw new Error("not an asar archive");
    const headerSize = pre.readUInt32LE(4);
    const jsonSize = pre.readUInt32LE(12);
    if (!headerSize || !jsonSize || jsonSize > 256 * 1024 * 1024) throw new Error("asar header size invalid");
    const jsonBuf = Buffer.alloc(jsonSize);
    if (afs.readSync(fd, jsonBuf, 0, jsonSize, 16) !== jsonSize) throw new Error("asar header short");
    return { fd, header: JSON.parse(jsonBuf.toString("utf8")), dataOffset: 8 + headerSize };
  } catch (error) {
    try { afs.closeSync(fd); } catch { /* already closed */ }
    throw error;
  }
}

function asarFindEntry(header, relPath) {
  const parts = String(relPath).split("/").filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node || !node.files) return null;
    node = node.files[part];
    if (!node) return null;
  }
  return node && !node.files ? node : null;
}

function readAsarFileText(asarPath, relPath) {
  const afs = diskFs();
  let fd = 0;
  try {
    const opened = asarReadHeader(afs, asarPath);
    fd = opened.fd;
    const entry = asarFindEntry(opened.header, relPath);
    if (!entry) return null;
    const size = Number(entry.size || 0);
    const offset = opened.dataOffset + Number(entry.offset || 0);
    if (size <= 0) return "";
    const buf = Buffer.alloc(size);
    if (afs.readSync(fd, buf, 0, size, offset) !== size) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd) {
      try { afs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function detectHostVersion(input = {}) {
  const out = { version: "", source: "", appDir: "", sealed: false, name: "" };
  const aiBase = input.aiBase || "";

  const candidates = [];
  for (const dir of appDirCandidatesFromAiBase(aiBase)) {
    if (dir && !candidates.includes(dir)) candidates.push(dir);
  }
  // server/web installs: <aiBase>/dsh/package.json is the real @deepseek-ai/dsh package
  if (aiBase) {
    try {
      const pkg = readJsonSafe(path.join(aiBase, "dsh", "package.json"));
      if (looksLikeHostPackage(pkg)) {
        out.version = versionOf(pkg);
        out.source = "aiBase/dsh/package.json";
        out.appDir = aiBase;
        out.name = String(pkg.name || "");
        return out;
      }
    } catch { /* ignore */ }
  }
  try {
    const exe = input.execPath || desktop.findDesktopAppExecutable();
    if (exe) {
      const appDir = desktop.appDirForExecutable(exe);
      if (appDir) candidates.push(appDir);
      const asar = desktop.appAsarPath(exe);
      if (asar && asarArchiveIsFile(asar)) out.sealed = true;
    }
  } catch { /* 桌面定位失败不影响已解包路径 */ }

  for (const appDir of candidates) {
    const pkg = readJsonSafe(path.join(appDir, "package.json"));
    if (looksLikeHostPackage(pkg)) {
      out.version = versionOf(pkg);
      out.source = "app/package.json";
      out.appDir = appDir;
      out.name = String(pkg.name || "");
      return out;
    }
  }

  for (const appDir of candidates) {
    const asar = path.join(appDir, "app.asar");
    if (!asarArchiveIsFile(asar)) continue;
    for (const rel of ["package.json", "dsh/package.json"]) {
      const text = readAsarFileText(asar, rel);
      if (!text) continue;
      const pkg = (() => { try { return JSON.parse(text); } catch { return null; } })();
      if (looksLikeHostPackage(pkg)) {
        out.version = versionOf(pkg);
        out.source = `app.asar!/${rel}`;
        out.appDir = appDir;
        out.sealed = true;
        out.name = String(pkg.name || "");
        return out;
      }
    }
  }

  for (const appDir of candidates) {
    const pkg = readJsonSafe(path.join(appDir, "dsh", "package.json"));
    if (looksLikeHostPackage(pkg)) {
      out.version = versionOf(pkg);
      out.source = "app/dsh/package.json";
      out.appDir = appDir;
      out.name = String(pkg.name || "");
      return out;
    }
  }

  return out;
}

export function declaredTargets(pkg = null) {
  let read = pkg;
  if (!read) {
    try {
      const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      read = JSON.parse(hostFs.readFileSync(path.join(own, "package.json"), "utf8"));
    } catch {
      read = {};
    }
  }
  const list = Array.isArray(read.dshTargets) ? read.dshTargets.map(String) : [];
  if (read.dshTarget && !list.includes(String(read.dshTarget))) list.unshift(String(read.dshTarget));
  return list.filter(Boolean);
}

export function checkHostSupport(detected, targets) {
  const host = String(detected && detected.version || "").trim();
  const list = (targets || []).map(String).filter(Boolean);
  if (!host) {
    return { ok: true, host: "", targets: list, reason: "unknown" };
  }
  if (list.length === 0) {
    return { ok: true, host, targets: list, reason: "no-declared-targets" };
  }
  if (list.includes(host)) {
    return { ok: true, host, targets: list, reason: "exact" };
  }
  return { ok: false, host, targets: list, reason: "not-declared" };
}

export function supportWarning(check) {
  if (check.ok && check.reason === "exact") return "";
  if (check.ok && check.reason === "unknown") {
    return "⚠ 未探测到宿主版本（不影响应用；如刚换安装可用 --report 查看锚点命中）";
  }
  if (check.ok && check.reason === "no-declared-targets") return "";
  const targets = (check.targets || []).join(", ") || "（空）";
  return `⚠ 宿主版本 ${check.host} 不在已适配列表（${targets}）：补丁锚点可能漂移，未命中的条目会被静默跳过；建议先跑 --report 看逐条命中，再把适配版本补进插件。`;
}
