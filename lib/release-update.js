// dsh-purge-pro 发布渠道更新（2.0.2-0.2）
// 源：GitHub Releases（anyehttp/dsh-purge-pro），仓库文件区保持空，只有 releases。
// 策略：
//   - checkReleaseUpdate()：读 releases API，比较版本号，返回 {hasUpdate, latest, notes, zipUrl}。
//   - 版本比较复用 update.js 的 versionIsNewer（语义化 <上游>-<pro>）。
//   - 周期检查：settings.json 里 autoUpdate6h=true 时，每 6 小时后台 check 一次（不自动下载）。
//   - 启动检查：每次 dsh 启动 check 一次（延迟 20s，避开热路径），结果写 pending-update.json。
//   - 下载安装：POST /dsh-purge-pro/release-update {op:'install'} → 下载 zip → overlay 到插件目录
//     → 不重启、不杀进程；面板显示「已下载 vX.Y.Z，重启 dsh 后生效」。
//   - 有效期（15 天）在 license.js 层面控制，本模块只管版本。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { atomicWriteSync, findDshHome } from "./core.js";
import { extractZipArchive } from "./zip-extract.js";
import { versionIsNewer, pluginRoot, localVersion, realPath, findPurgeProfiles, profilePluginDir } from "./update.js";

const REPO = "anyehttp/dsh-purge-pro";
const API = `https://api.github.com/repos/${REPO}/releases`;
const CHECK_INTERVAL_6H = 6 * 60 * 60 * 1000;
const BOOT_CHECK_DELAY = 20000;
const COPY_NAMES = [
  "lib", "bin", "docs", "client.js", "cordis.patch.yml", "package.json",
  "README.md", "README.en.md", "README.zh-CN.md", "README.ja.md", "LICENSE",
  "NOTICE", "presets", "skills", "scripts", "release-notes.md",
];

function statePath() {
  return path.join(findDshHome(), "dsh-purge-pro", "release-update.json");
}

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, "utf8")); } catch { return null; }
}

function githubHeaders() {
  const h = {
    "user-agent": "dsh-purge-pro-release-check",
    accept: "application/vnd.github+json",
  };
  // gh CLI 登录过的机器借用它的 token，没装也能匿名查公开仓库。
  try {
    const out = spawnSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 8000, windowsHide: true });
    const token = String(out.stdout || "").trim();
    if (token) h.authorization = `Bearer ${token}`;
  } catch { /* 匿名 */ }
  return h;
}

async function fetchJson(url, timeoutMs = 15000) {
  const res = await fetchTimeout(url, { headers: githubHeaders() }, timeoutMs);
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${url}`);
  return res.json();
}

function fetchTimeout(url, init = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function listReleases() {
  return fetchJson(`${API}?per_page=30`);
}

/** releases 里挑出最新非 draft/prerelease，且 tag 形如 vX.Y.Z-N（语义化 pro 版本）。 */
function pickLatest(releases) {
  const rows = Array.isArray(releases) ? releases : [];
  let best = null;
  for (const r of rows) {
    if (r.draft || r.prerelease) continue;
    const tag = String(r.tag_name || "").trim();
    if (!/^v?\d+\.\d+\.\d+/.test(tag)) continue;
    if (!best || versionIsNewer(tag.replace(/^v/, ""), String(best.tag_name || "").replace(/^v/, ""))) best = r;
  }
  return best;
}

function assetZipUrl(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const zip = assets.find((a) => /\.zip$/i.test(String(a?.name || ""))) ||
    assets.find((a) => String(a?.browser_download_url || "").includes(".zip"));
  return zip?.browser_download_url || "";
}

/**
 * 把 releases 数组映射成可选的版本列表（给面板做版本下拉用）。
 * 只保留 tag 形如 vX.Y.Z-N 的非 draft 条目；按发布时间倒序，最新版排最前。
 */
function toVersionRows(releases, localVersionText) {
  const rows = Array.isArray(releases) ? releases : [];
  const out = [];
  for (const r of rows) {
    if (r.draft) continue;
    const tag = String(r.tag_name || "").trim();
    if (!/^v?\d+\.\d+\.\d+/.test(tag)) continue;
    const version = tag.replace(/^v/, "");
    const zipUrl = assetZipUrl(r);
    if (!zipUrl) continue;
    out.push({
      version,
      tag,
      publishedAt: r.published_at || "",
      prerelease: Boolean(r.prerelease),
      size: (Array.isArray(r.assets) ? r.assets : []).reduce((n, a) => n + Number(a?.size || 0), 0),
      zipUrl,
      notesUrl: r.html_url || "",
      isCurrent: version === localVersionText,
    });
  }
  out.sort((a, b) => (versionIsNewer(a.version, b.version) ? -1 : versionIsNewer(b.version, a.version) ? 1 : 0));
  return out;
}

export async function checkReleaseUpdate() {
  const local = localVersion();
  let releases = [];
  let error = "";
  try { releases = await listReleases(); } catch (e) { error = String(e && e.message ? e.message : e); }
  const latest = pickLatest(releases);
  const remote = latest ? String(latest.tag_name || "").replace(/^v/, "") : "";
  const zipUrl = latest ? assetZipUrl(latest) : "";
  const versions = toVersionRows(releases, local);
  if (versions.length > 0) versions[0].isLatest = true;
  const result = {
    ok: !error,
    repo: REPO,
    localVersion: local,
    remoteVersion: remote,
    hasUpdate: Boolean(remote && versionIsNewer(remote, local)),
    zipUrl,
    publishedAt: latest?.published_at || "",
    notesUrl: latest?.html_url || "",
    body: latest ? String(latest.body || "").slice(0, 4000) : "",
    versions,
    error: error || undefined,
  };
  rememberCheck(result);
  return result;
}

function rememberCheck(result) {
  try {
    const state = readJson(statePath()) || {};
    state.lastCheck = { at: new Date().toISOString(), ...trimResult(result) };
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
  } catch { /* 状态写失败不影响返回 */ }
}

function trimResult(r) {
  return {
    ok: r.ok, localVersion: r.localVersion, remoteVersion: r.remoteVersion,
    hasUpdate: r.hasUpdate, zipUrl: r.zipUrl, publishedAt: r.publishedAt,
  };
}

export function lastCheckState() {
  return readJson(statePath()) || {};
}

/**
 * 自动检查 + 自动更新（一个动作）。
 *
 * 用户要的语义是「有新的就装上」，不是「查到了告诉我」：
 * 发现新版本 → 直接下载覆盖 → 写 pendingRestart（不重启、不杀进程，重启由用户决定）。
 * 覆盖失败（文件被占用等）不抛，记进 state 让面板显示，下次周期再试。
 */
export async function autoCheckAndInstall(getSettings, log = () => {}) {
  const result = { checked: false, installed: false, reason: "" };
  try {
    const check = await checkReleaseUpdate();
    result.checked = true;
    result.remoteVersion = check.remoteVersion;
    result.localVersion = check.localVersion;
    if (!check.ok) { result.reason = check.error || "检查失败"; return result; }
    if (!check.hasUpdate) { result.reason = "已是最新"; return result; }
    log("release-update", `发现新版本 ${check.remoteVersion}，开始自动更新`);
    try {
      const inst = await installReleaseUpdate(check.zipUrl);
      result.installed = true;
      result.installedVersion = inst.installedVersion;
      result.needRestart = Boolean(inst.needRestart);
      result.reason = `已自动更新到 ${inst.installedVersion}，重启 dsh 后生效`;
      log("release-update", result.reason);
    } catch (e) {
      result.reason = `自动更新失败：${e && e.message ? e.message : e}`;
      log("release-update", result.reason);
    }
  } catch (e) {
    result.reason = String(e && e.message ? e.message : e);
  }
  try {
    const state = readJson(statePath()) || {};
    state.lastAuto = { at: new Date().toISOString(), ...result };
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
  } catch { /* 状态写失败不影响结果 */ }
  return result;
}

/** 启动检查：仅当 autoUpdate6h 开（settings autoUpdate6h=true）才联网；有新版直接装。 */
export async function bootReleaseCheck(getSettings, log = () => {}) {
  const settings = typeof getSettings === "function" ? getSettings() : null;
  const enabled = Boolean(settings && settings.autoUpdate6h);
  const state = lastCheckState();
  const last = state?.lastCheck?.at ? Date.parse(state.lastCheck.at) : 0;
  const since = Date.now() - last;
  const result = {
    enabled,
    checked: false,
    reason: enabled ? "" : "自动更新未开启（面板勾选后生效）",
  };
  if (!enabled) return result;
  if (since < CHECK_INTERVAL_6H) {
    result.checked = false;
    result.reason = `距上次检查 ${Math.round(since / 3600000)}h < 6h，跳过`;
    return result;
  }
  const auto = await autoCheckAndInstall(getSettings, log);
  return { ...result, ...auto, enabled: true };
}

/** 6 小时定时器：开启时自动检查 + 自动安装；返回 disposer。 */
export function installPeriodicCheck({ getSettings, log = () => {} } = {}) {
  const timer = setInterval(async () => {
    try {
      const settings = typeof getSettings === "function" ? getSettings() : null;
      if (!settings || !settings.autoUpdate6h) return;
      await autoCheckAndInstall(getSettings, log);
    } catch { /* 静默：周期更新失败不打扰 */ }
  }, CHECK_INTERVAL_6H);
  try { timer.unref(); } catch { /* 老内核 */ }
  return () => clearInterval(timer);
}

/** 下载并覆盖安装（不重启、不杀进程）。返回 {ok, installedVersion, needRestart: true}。 */
/**
 * 在解压目录里找插件包根（含 package.json 的那层）。
 *
 * 两种 zip 都要能认：
 *   1. 平铺（本项目 pack.mjs 产出，package.json 直接在根）→ 返回 dir 本身；
 *   2. 带一层顶层目录（GitHub 网页「Download ZIP」、别人手工打包）→ 递归下钻。
 * 只往下探两层，避免在大目录里乱扫。
 */
function locatePackageRoot(dir, depth = 0) {
  try {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
  } catch { return ""; }
  if (depth >= 2) return "";
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return ""; }
  for (const n of names) {
    if (n === "__MACOSX" || n.startsWith(".")) continue;
    const p = path.join(dir, n);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (!st.isDirectory()) continue;
    const hit = locatePackageRoot(p, depth + 1);
    if (hit) return hit;
  }
  return "";
}

export async function installReleaseUpdate(zipUrl) {
  const url = String(zipUrl || "").trim();
  if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|api\.github\.com)\//.test(url)) {
    throw new Error("下载地址不是 GitHub 域，拒绝执行");
  }
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dsh-purge-pro-rel-"));
  try {
    const zip = path.join(tmp, "plugin.zip");
    const res = await fetchTimeout(url, { headers: { "user-agent": "dsh-purge-pro-release-install" } }, 120000);
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 10000) throw new Error(`zip 太小（${buf.length} B），可疑`);
    await fs.promises.writeFile(zip, buf);
    extractZipArchive(zip, tmp);
    // 平铺 zip 的 package.json 就在 tmp 根；带顶层目录的才需要下钻。旧代码只查一层子目录，
    // 遇到平铺包会报「zip 里没有 package.json」。
    const unpacked = locatePackageRoot(tmp);
    if (!unpacked) throw new Error("zip 里没有 package.json（包根找不到）");
    const pkg = JSON.parse(fs.readFileSync(path.join(unpacked, "package.json"), "utf8"));
    if (String(pkg.name || "") !== "dsh-purge-pro") throw new Error(`zip 包名 ${pkg.name} 不是 dsh-purge-pro，拒绝覆盖`);
    // 目标目录：所有装了本插件的 profile 目录 + 插件根目录。
    const targets = new Set();
    for (const p of findPurgeProfiles()) {
      const dir = profilePluginDir(p.dir);
      if (dir) targets.add(realPath(dir));
    }
    targets.add(realPath(pluginRoot()));
    let written = 0;
    for (const dest of targets) {
      try { if (!fs.statSync(dest).isDirectory()) continue; } catch { continue; }
      for (const name of COPY_NAMES) {
        const from = path.join(unpacked, name);
        const to = path.join(dest, name);
        if (!fs.existsSync(from)) continue;
        try {
          if (name === "lib" || name === "docs" || name === "bin" || name === "presets" || name === "skills" || name === "scripts") {
            await fs.promises.rm(to, { recursive: true, force: true });
          }
        } catch (e) {
          throw new Error(`覆盖 ${to} 失败（${e.message || e}）：文件被占用，请完全退出 dsh 后重试`);
        }
        await fs.promises.cp(from, to, { recursive: true, force: true });
        written += 1;
      }
    }
    const state = readJson(statePath()) || {};
    state.installed = { version: String(pkg.version || ""), at: new Date().toISOString(), fromUrl: url };
    state.pendingRestart = { version: String(pkg.version || ""), at: new Date().toISOString() };
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
    return { ok: true, installedVersion: String(pkg.version || ""), files: written, needRestart: true };
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export function clearPendingRestart() {
  const state = readJson(statePath()) || {};
  if (state.pendingRestart) {
    delete state.pendingRestart;
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
  }
  return { ok: true };
}

export function pendingRestart() {
  const state = readJson(statePath()) || {};
  return state.pendingRestart || null;
}

export function settingsPath() {
  return path.join(findDshHome(), "dsh-purge-pro", "settings.json");
}

export function readSettings() {
  const s = readJson(settingsPath()) || {};
  return { autoUpdate6h: s.autoUpdate6h === true, autoUpdateBoot: s.autoUpdateBoot !== false };
}

export function writeSettings(patch = {}) {
  const cur = readSettings();
  const next = { ...cur, ...patch };
  atomicWriteSync(settingsPath(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export async function handleReleaseUpdateOp(body = {}) {
  const op = String(body?.op || "check").toLowerCase();
  if (op === "check") return checkReleaseUpdate();
  if (op === "install") {
    let zipUrl = String(body?.zipUrl || "").trim();
    const wantVersion = String(body?.version || "").trim().replace(/^v/, "");
    if (!zipUrl && wantVersion) {
      // 装指定版本（可以是历史版本，不要求比本地新）：先从 releases 里找它的 zip。
      const check = await checkReleaseUpdate();
      if (!check.ok) return { ok: false, error: check.error || "拉取版本列表失败" };
      const hit = (check.versions || []).find((v) => v.version === wantVersion);
      if (!hit) return { ok: false, error: `GitHub 上没有版本 ${wantVersion}（或该版本没有 zip 附件）` };
      zipUrl = hit.zipUrl;
    }
    if (!zipUrl) {
      const check = await checkReleaseUpdate();
      if (!check.hasUpdate) return { ok: false, error: "没有可用更新" };
      zipUrl = check.zipUrl;
    }
    return installReleaseUpdate(zipUrl);
  }
  if (op === "settings") return { ok: true, settings: writeSettings(body?.settings || {}) };
  if (op === "get-settings") return { ok: true, settings: readSettings() };
  if (op === "clear-pending") return clearPendingRestart();
  if (op === "status") {
    return { ok: true, settings: readSettings(), pendingRestart: pendingRestart(), lastCheck: (lastCheckState()).lastCheck || null };
  }
  return { ok: false, error: `未知 op：${op}` };
}
