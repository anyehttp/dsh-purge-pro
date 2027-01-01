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

// 只有「插件目录本身就是一个 git 工作树根」才可能是开发检出；打包安装的目录不是工作树根，
// 不去动它，避免把 npm 里 node_modules 的安装误判成本地改动。返回 true 仅当该目录就是仓库根。
function isGitRepoRoot(dir) {
  try {
    const top = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 8000,
    }).toString().trim();
    if (!top) return false;
    return realPath(top).toLowerCase() === realPath(dir).toLowerCase();
  } catch { return false; }
}

// 开发检出根目录里，COPY_NAMES 范围内有未提交（已跟踪）改动 → true。
// git 不存在 / 不是仓库根 → false（打包安装没有本地改动可保护，照常更新）。
export function localTrackedDirty(dir) {
  if (!isGitRepoRoot(dir)) return false;
  try {
    const out = execFileSync(
      "git",
      ["-C", dir, "status", "--porcelain", "--untracked-files=no", "--", ...COPY_NAMES],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 8000 },
    ).toString().trim();
    return Boolean(out);
  } catch {
    return true; // 是仓库根但 git 报错：宁可挡住，不误覆盖
  }
}

const LOADED_VERSION = (() => {
  try { return String(localVersion() || ""); } catch { return ""; }
})();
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

// 只认同一个版本号体系里的 tag：本地是 <上游>-<序号> 时，不带序号的旧体系版本（如 2.13.2）不算更新。
function tagAcceptable(tag, localVersionText) {
  if (!/^v?\d+\.\d+\.\d+/.test(tag)) return false;
  if (!/-\d/.test(String(localVersionText || "").trim())) return true;
  return /^v?\d+\.\d+\.\d+-\d+/.test(tag);
}

export function pickLatest(releases, localVersionText) {
  const rows = Array.isArray(releases) ? releases : [];
  let local = localVersionText;
  if (local === undefined) { try { local = localVersion(); } catch { local = ""; } }
  let best = null;
  for (const r of rows) {
    if (r.draft || r.prerelease) continue;
    const tag = String(r.tag_name || "").trim();
    if (!tagAcceptable(tag, local)) continue;
    // 没带 zip 的版本装不了，不能当成最新版去提示。
    if (!assetZipUrl(r)) continue;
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

export function toVersionRows(releases, localVersionText) {
  const rows = Array.isArray(releases) ? releases : [];
  const out = [];
  for (const r of rows) {
    if (r.draft) continue;
    const tag = String(r.tag_name || "").trim();
    if (!tagAcceptable(tag, localVersionText)) continue;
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
  // 「最新」标在稳定版那一项上（下拉第一项可能是更新的预发布）。
  const latestRow = versions.find((v) => v.version === remote);
  if (latestRow) latestRow.isLatest = true;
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
    // 失败的检查不写 lastCheck：否则开机检查会被 6h 间隔压下，更新永远起不来。
    if (!result || result.ok === false) return;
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
      if (e && e.code === "LOCAL_DIRTY") {
        result.skippedLocalDirty = true;
        result.reason = "检测到本地未提交改动，已跳过自动更新（保护你的修改）";
      } else {
        result.reason = `自动更新失败：${e && e.message ? e.message : e}`;
      }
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

// 开机是否检查/自动更新：既要总开关 autoUpdate6h 打开，也不能把「开机检查 autoUpdateBoot」关掉。
// （此前只看了 autoUpdate6h，autoUpdateBoot 这个设置项形同虚设。）
export function bootCheckEnabled(settings) {
  return Boolean(settings && settings.autoUpdate6h) && settings.autoUpdateBoot !== false;
}

export async function bootReleaseCheck(getSettings, log = () => {}) {
  try { settlePendingRestart(); } catch { /* ignore */ }
  const settings = typeof getSettings === "function" ? getSettings() : null;
  const enabled = bootCheckEnabled(settings);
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

export function locatePackageRoot(dir, depth = 0) {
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

let installing = false;

// 先整份拷到同盘 staging，再逐个 rename 换位；任何一步失败都把旧目录 rename 回来，
// 避免「rm 了旧目录、cp 到一半失败」留下半套安装、旧版本也回不来。
async function applyStagedOverlay(unpacked, dest, names) {
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stage = path.join(dest, `.dsh-rel-stage-${tag}`);
  const backup = path.join(dest, `.dsh-rel-backup-${tag}`);
  const installed = [];
  const moved = [];
  try {
    await fs.promises.mkdir(stage, { recursive: true });
    for (const name of names) {
      await fs.promises.cp(path.join(unpacked, name), path.join(stage, name), { recursive: true, force: true });
    }
    await fs.promises.mkdir(backup, { recursive: true });
    for (const name of names) {
      const to = path.join(dest, name);
      const saved = path.join(backup, name);
      if (fs.existsSync(to)) {
        await fs.promises.rename(to, saved);
        moved.push(name);
      }
      await fs.promises.rename(path.join(stage, name), to);
      installed.push(name);
    }
  } catch (error) {
    for (const name of installed.reverse()) {
      await fs.promises.rm(path.join(dest, name), { recursive: true, force: true }).catch(() => {});
    }
    for (const name of moved.reverse()) {
      await fs.promises.rename(path.join(backup, name), path.join(dest, name)).catch(() => {});
    }
    await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
    await fs.promises.rm(backup, { recursive: true, force: true }).catch(() => {});
    throw new Error(
      `覆盖 ${dest} 失败（${error && error.message ? error.message : error}）：已回滚到旧版本，文件被占用，请完全退出 dsh 后重试`,
    );
  }
  await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
  await fs.promises.rm(backup, { recursive: true, force: true }).catch(() => {});
}

export async function installReleaseUpdate(zipUrl, opts = {}) {
  const url = String(zipUrl || "").trim();
  if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|api\.github\.com)\//.test(url)) {
    throw new Error("下载地址不是 GitHub 域，拒绝执行");
  }
  // 同一时刻只允许一次安装：两次安装交错删写同一个目录会把插件弄成半截。
  if (installing) throw new Error("已有一次安装在进行，等它结束再试");
  installing = true;
  let tmp = "";
  try {
    tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dsh-purge-pro-rel-"));
    const zip = path.join(tmp, "plugin.zip");
    const MAX_ZIP_BYTES = 200 * 1024 * 1024;
    const res = await fetchTimeout(url, { headers: { "user-agent": "dsh-purge-pro-release-install" } }, 120000);
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const contentLength = Number(res.headers.get("content-length") || 0);
    if (contentLength && contentLength > MAX_ZIP_BYTES) {
      throw new Error(`zip 太大（Content-Length ${contentLength} B > ${MAX_ZIP_BYTES} B），拒绝下载`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 10000) throw new Error(`zip 太小（${buf.length} B），可疑`);
    if (buf.length > MAX_ZIP_BYTES) throw new Error(`zip 太大（${buf.length} B > ${MAX_ZIP_BYTES} B），拒绝解压`);
    await fs.promises.writeFile(zip, buf);
    extractZipArchive(zip, tmp);
    const unpacked = locatePackageRoot(tmp);
    if (!unpacked) throw new Error("zip 里没有 package.json（包根找不到）");
    const pkg = JSON.parse(fs.readFileSync(path.join(unpacked, "package.json"), "utf8"));
    if (String(pkg.name || "") !== "dsh-purge-pro") throw new Error(`zip 包名 ${pkg.name} 不是 dsh-purge-pro，拒绝覆盖`);
    const targets = new Set();
    for (const p of findPurgeProfiles()) {
      const dir = profilePluginDir(p.dir);
      if (dir) targets.add(realPath(dir));
    }
    targets.add(realPath(pluginRoot()));
    const force = Boolean(opts && opts.force);
    if (!force) {
      const dirtyTargets = [];
      for (const dest of targets) {
        try { if (!fs.statSync(dest).isDirectory()) continue; } catch { continue; }
        if (localTrackedDirty(dest)) dirtyTargets.push(dest);
      }
      if (dirtyTargets.length) {
        const err = new Error(`本地有未提交改动，已跳过自动覆盖以保护你的修改：${dirtyTargets.join("，")}。如需覆盖，请在面板手动点击安装。`);
        err.code = "LOCAL_DIRTY";
        err.targets = dirtyTargets;
        throw err;
      }
    }
    let written = 0;
    for (const dest of targets) {
      try { if (!fs.statSync(dest).isDirectory()) continue; } catch { continue; }
      const present = COPY_NAMES.filter((name) => fs.existsSync(path.join(unpacked, name)));
      if (!present.length) continue;
      await applyStagedOverlay(unpacked, dest, present);
      written += present.length;
    }
    const state = readJson(statePath()) || {};
    state.installed = { version: String(pkg.version || ""), fromUrl: url };
    state.pendingRestart = { version: String(pkg.version || ""), at: new Date().toISOString() };
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
    return { ok: true, installedVersion: String(pkg.version || ""), files: written, needRestart: true };
  } finally {
    installing = false;
    if (tmp) await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export function loadedVersion() { return LOADED_VERSION; }

export function clearPendingRestart() {
  const state = readJson(statePath()) || {};
  if (state.pendingRestart) {
    delete state.pendingRestart;
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
  }
  return { ok: true };
}

export function settlePendingRestart() {
  const state = readJson(statePath()) || {};
  const pending = state.pendingRestart;
  if (!pending) return { cleared: false };
  let running = "";
  running = LOADED_VERSION;
  if (running && String(pending.version || "") === running) {
    delete state.pendingRestart;
    atomicWriteSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
    return { cleared: true, version: running };
  }
  return { cleared: false };
}

export function pendingRestart() {
  const state = readJson(statePath()) || {};
  const pending = state.pendingRestart || null;
  if (!pending) return null;
  try {
  const startedAt = Date.now() - Math.round(process.uptime() * 1000);
  const at = Date.parse(String(pending.at || ""));
  if (Number.isFinite(at) && at > 0 && at < startedAt - 2000) {
    try { clearPendingRestart(); } catch { /* ignore */ }
    return null;
  }
  const pv = String(pending.version || "").replace(/^v/, "");
    if (LOADED_VERSION && (!pv || pv === LOADED_VERSION)) return null;
  } catch { /* ignore */ }
  return pending;
}

export function settingsPath() {
  return path.join(findDshHome(), "dsh-purge-pro", "settings.json");
}

export function readSettings() {
  const s = readJson(settingsPath()) || {};
  const disabled = Array.isArray(s.disabledPatches) ? s.disabledPatches.map((v) => String(v).trim()).filter(Boolean) : [];
  return {
    autoUpdate6h: s.autoUpdate6h === true,
    autoUpdateBoot: s.autoUpdateBoot !== false,
    autoRestart: s.autoRestart !== false,
    disabledPatches: disabled,
  };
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
    const installed = await installReleaseUpdate(zipUrl, { force: true });
    return { ...installed, autoRestart: false };
  }
  if (op === "settings") return { ok: true, settings: writeSettings(body?.settings || {}) };
  if (op === "get-settings") return { ok: true, settings: readSettings() };
  if (op === "clear-pending") return clearPendingRestart();
  if (op === "status") {
    return { ok: true, settings: readSettings(), pendingRestart: pendingRestart(), lastCheck: (lastCheckState()).lastCheck || null, localVersion: LOADED_VERSION };
  }
  return { ok: false, error: `未知 op：${op}` };
}
