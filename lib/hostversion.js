import path from "node:path";
import { fileURLToPath } from "node:url";
import { hostFs, diskFs, asarArchiveIsFile } from "./extract-asar.js";
import * as desktop from "./desktop.js";

/**
 * 宿主版本探测。
 * 三条路径，按优先级：
 *   1. 已解包：resources/app/package.json（name 通常为 @deepseek-ai/dsh-desktop）
 *   2. 仍密封：直接从 app.asar 头里读 package.json / dsh/package.json，不解包、不落盘
 *   3. 兜底：app/package.json 缺失时读 app/dsh/package.json（dsh-desktop-runtime）
 * 任何一步失败都只降级，不抛——版本探测绝不能挡住 apply/status。
 */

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

/** aiBase = .../dsh/node_modules/@deepseek-ai → .../app（向上三层）。 */
function appDirFromAiBase(aiBase) {
  try {
    let dir = path.normalize(String(aiBase || ""));
    for (let i = 0; i < 3 && dir; i += 1) dir = path.dirname(dir);
    return dir || "";
  } catch {
    return "";
  }
}

function looksLikeHostPackage(pkg) {
  if (!pkg) return false;
  const name = String(pkg.name || "");
  return name === "@deepseek-ai/dsh-desktop"
    || name === "@deepseek-ai/dsh-desktop-runtime"
    || /dsh-desktop/i.test(name);
}

function versionOf(pkg) {
  const v = String(pkg && pkg.version || "").trim();
  return v;
}

/* ---------- asar 单文件直读（只读头 + 一个数据切片，绝不解包） ---------- */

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

/** 从密封的 app.asar 里读一个 UTF-8 文本文件。失败返回 null。 */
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

/**
 * 探测宿主版本。
 * 返回 { version, source, appDir, sealed, name }；version 为空串表示没探到。
 */
export function detectHostVersion(input = {}) {
  const out = { version: "", source: "", appDir: "", sealed: false, name: "" };
  const aiBase = input.aiBase || "";

  // 候选 app 目录：aiBase 上推；拿不到就找桌面安装。
  const candidates = [];
  const fromAiBase = appDirFromAiBase(aiBase);
  if (fromAiBase) candidates.push(fromAiBase);
  try {
    const exe = input.execPath || desktop.findDesktopAppExecutable();
    if (exe) {
      const appDir = desktop.appDirForExecutable(exe);
      if (appDir) candidates.push(appDir);
      const asar = desktop.appAsarPath(exe);
      if (asar && asarArchiveIsFile(asar)) out.sealed = true;
    }
  } catch { /* 桌面定位失败不影响已解包路径 */ }

  // 1) 已解包的 app/package.json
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

  // 2) 密封 asar 直读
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

  // 3) 解包目录里的 dsh/package.json（rc.3 布局：resources/app/dsh/package.json）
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

/** 插件自己声明的适配版本列表（package.json dshTargets + dshTarget）。 */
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

/**
 * 版本适配判定。
 * 返回 { ok, host, targets, reason }：
 *   ok=true  精确在列表里
 *   ok=true  版本未知（读不到）——不拦 apply，提示 unknown
 *   ok=false 明确不在列表里
 */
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

/** 给 CLI 打的一条人类可读警告。 */
export function supportWarning(check) {
  if (check.ok && check.reason === "exact") return "";
  if (check.ok && check.reason === "unknown") {
    return "⚠ 未探测到宿主版本（不影响应用；如刚换安装可用 --report 查看锚点命中）";
  }
  if (check.ok && check.reason === "no-declared-targets") return "";
  const targets = (check.targets || []).join(", ") || "（空）";
  return `⚠ 宿主版本 ${check.host} 不在已适配列表（${targets}）：补丁锚点可能漂移，未命中的条目会被静默跳过；建议先跑 --report 看逐条命中，再把适配版本补进插件。`;
}
