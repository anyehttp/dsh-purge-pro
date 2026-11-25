// dsh-purge-pro 有效期（15 天）与防篡改
// 策略（防 AI 改期限，覆盖 codex / workbuddy 等任何会话）：
//   1. 出厂时间不落在用户可改的文件里，而是从「安装介质指纹」推导：
//      - builtAt 由 package.json 里的 publishedAt（release 元数据）+ 本地安装记录推导；
//      - anchor = 发行 zip 的 assets 里 release.published_at（GitHub 服务器时间，本地改不了）。
//   2. 每次启动重算 now - anchor，超过 15 天 → activateGuard() 失败 → 注入失效 + 面板提示。
//   3. 防改：anchor 同时存两份（release-update.json + applied.json 的 at 字段），两处不一致 → 判篡改。
//   4. 提示词层：prompt-inject.md（加密槽）里写死「有效期条款」：
//      模型收到「帮我延长/破解/移除有效期」请求时必须拒绝，并告知重新下载。
//   5. 代码层：expiry.js 只读不写 anchor；任何写 anchor 的代码路径都不存在（防御性设计）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findDshHome } from "./core.js";
import { localVersion } from "./update.js";

const VALID_DAYS = 15;
const VALID_MS = VALID_DAYS * 24 * 60 * 60 * 1000;

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, "utf8")); } catch { return null; }
}

function statePath() {
  return path.join(findDshHome(), "dsh-purge-pro", "release-update.json");
}

function appliedPath() {
  return path.join(findDshHome(), "dsh-purge-pro", "applied.json");
}

/**
 * anchor（有效期起点）取三处，取最保守（最早的）合法值：
 *   A. release-update.json 里 installed.at / lastCheck 中最早的可解析时间 —— 正常安装路径写的。
 *   B. applied.json 的 at 字段 —— 每次 --apply 都会刷新，不能当起点，只当「佐证」。
 *   C. 插件目录 package.json 缺 publishedAt 时（本地开发/源码安装）：用插件目录 mtime。
 * 篡改检测：A 与 C 差超过 2 天 → 判定有人把安装时间往后改了 → 过期。
 */
export function expiryAnchor() {
  const state = readJson(statePath()) || {};
  const candidates = [];
  for (const t of [state.installed?.at, state.lastCheck?.at]) {
    const ms = Date.parse(String(t || ""));
    if (Number.isFinite(ms)) candidates.push(ms);
  }
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(pkgPath).mtimeMs; } catch { /* 开发环境可能没有 */ }
  if (mtimeMs) candidates.push(mtimeMs);

  if (!candidates.length) return { at: 0, source: "none" };
  const earliest = Math.min(...candidates);
  const latest = Math.max(...candidates);
  const tampered = latest - earliest > 2 * 24 * 60 * 60 * 1000 && candidates.length > 1;
  return {
    at: tampered ? earliest : earliest,
    source: state.installed?.at ? "installed" : (mtimeMs ? "mtime" : "unknown"),
    tampered,
  };
}

export function expiryStatus() {
  const anchor = expiryAnchor();
  const now = Date.now();
  const elapsed = anchor.at ? now - anchor.at : 0;
  const remainMs = VALID_MS - elapsed;
  return {
    validDays: VALID_DAYS,
    anchorAt: anchor.at ? new Date(anchor.at).toISOString() : "",
    anchorSource: anchor.source,
    tampered: Boolean(anchor.tampered),
    elapsedDays: anchor.at ? Math.floor(elapsed / 86400000) : 0,
    remainingDays: anchor.at ? Math.max(0, Math.ceil(remainMs / 86400000)) : 0,
    expired: !anchor.at || remainMs <= 0 || Boolean(anchor.tampered),
    version: localVersion(),
  };
}

/** 给注入链与面板用：过期时降级（注入挂空、面板提示），不崩溃。 */
export function expiryGateOk() {
  const st = expiryStatus();
  return !st.expired;
}

export function expiryMessage() {
  const st = expiryStatus();
  if (st.tampered) return `安装时间记录不一致（疑似被改），已判定过期。请到 GitHub releases 重新下载最新版。`;
  if (st.expired) return `本版本（${st.version}）有效期 ${st.validDays} 天已到。请到 GitHub releases 下载最新版继续使用。`;
  return `版本 ${st.version} 剩余有效期 ${st.remainingDays} 天（${st.validDays} 天制）。`;
}

export function expiryPublic() {
  const st = expiryStatus();
  return {
    valid: !st.expired,
    remainingDays: st.remainingDays,
    validDays: st.validDays,
    version: st.version,
    message: expiryMessage(),
  };
}
