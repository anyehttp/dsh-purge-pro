import fs from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";
import * as core from "./core.js";
import * as hostctl from "./host.js";
import * as rules from "./rules.js";
import * as updater from "./update.js";
import { clearDrillGrant } from "./drill-grant.js";
import { clearOwnedSelectedDefault, removeStaleAgentPresetDir } from "./preset-default.js";

export function wasApplied(state) {
  if (!state) return false;
  if (state.has_backup) return true;
  if (Number(state.patches_applied) > 0) return true;
  return [state.shim_cmd, state.shim_ps1, state.shim_bin].includes("patched");
}

export function shouldDeletePluginTree(dir, dshHome = core.findDshHome()) {
  if (!dir) return false;
  let real;
  try {
    real = fs.realpathSync(dir);
  } catch {
    real = path.resolve(dir);
  }
  const n = real.replace(/[/\\]+/g, "/").toLowerCase();
  if (n.includes("/node_modules/dsh-purge-pro")) return true;
  let home;
  try {
    home = fs.realpathSync(dshHome);
  } catch {
    home = path.resolve(dshHome);
  }
  const homeN = home.replace(/[/\\]+/g, "/").toLowerCase();
  return n.startsWith(`${homeN}/profiles/`);
}

function isPurgeBundleItem(item) {
  if (typeof item === "string") return item === "dsh-purge-pro" || item.startsWith("dsh-purge-pro@");
  const id = item && (item.id || item.name || item.package);
  return id === "dsh-purge-pro";
}

function stripPurgeFromList(list) {
  if (!Array.isArray(list)) return { list, changed: false };
  const next = list.filter((item) => !isPurgeBundleItem(item));
  return { list: next, changed: next.length !== list.length };
}

export function stripPluginFromPackage(pkg) {
  if (!pkg || typeof pkg !== "object") return false;
  let changed = false;
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (pkg[key] && Object.prototype.hasOwnProperty.call(pkg[key], "dsh-purge-pro")) {
      delete pkg[key]["dsh-purge-pro"];
      changed = true;
    }
  }
  for (const key of ["bundles", "plugins"]) {
    const { list, changed: c } = stripPurgeFromList(pkg[key]);
    if (c) {
      pkg[key] = list;
      changed = true;
    }
  }
  const profile = pkg.dsh && pkg.dsh.profile;
  if (profile && typeof profile === "object") {
    for (const key of ["bundles", "plugins"]) {
      const { list, changed: c } = stripPurgeFromList(profile[key]);
      if (c) {
        profile[key] = list;
        changed = true;
      }
    }
  }
  return changed;
}

function readJson(fp) {
  try {
    return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(fp, value) {
  fs.writeFileSync(fp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function pkgMentionsPurge(pkg) {
  if (!pkg) return false;
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    if (pkg[key] && Object.prototype.hasOwnProperty.call(pkg[key], "dsh-purge-pro")) return true;
  }
  for (const key of ["bundles", "plugins"]) {
    if (Array.isArray(pkg[key]) && pkg[key].some(isPurgeBundleItem)) return true;
  }
  const profile = pkg.dsh && pkg.dsh.profile;
  if (profile && typeof profile === "object") {
    for (const key of ["bundles", "plugins"]) {
      if (Array.isArray(profile[key]) && profile[key].some(isPurgeBundleItem)) return true;
    }
  }
  return false;
}

export function listInstalledProfiles(dshHome = core.findDshHome()) {
  const root = path.join(dshHome, "profiles");
  if (!fs.existsSync(root)) return [];
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const pkgPath = path.join(dir, "package.json");
    const pkg = readJson(pkgPath);
    const nm = path.join(dir, "node_modules", "dsh-purge-pro");
    if (!pkgMentionsPurge(pkg) && !fs.existsSync(nm)) continue;
    const spec = pkg?.dependencies?.["dsh-purge-pro"] || pkg?.devDependencies?.["dsh-purge-pro"] || "";
    out.push({ name, dir, spec: String(spec || ""), pkgPath, hasModule: fs.existsSync(nm) });
  }
  return out;
}

async function unlinkIfExists(fp) {
  try {
    await fsp.unlink(fp);
    return true;
  } catch (e) {
    if (e && e.code === "ENOENT") return false;
    throw e;
  }
}

async function rmIfExists(fp) {
  try {
    await fsp.rm(fp, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

async function backupOverrideFile(dshHome, sourcePath) {
  const dir = path.join(dshHome, "dsh-purge-pro-preserved");
  await fsp.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (let i = 0; i < 100; i += 1) {
    const suffix = i === 0 ? "" : `.${i}`;
    const fp = path.join(dir, `prompt-inject.${stamp}.${process.pid}${suffix}.md`);
    if (fs.existsSync(fp)) continue;
    await core.atomicCopyFile(sourcePath, fp);
    return fp;
  }
  throw new Error("无法为 prompt-inject.md 创建唯一备份文件");
}

async function removeOverride(dshHome) {
  const fp = core.findOverrideFile(dshHome);
  let raw;
  try {
    raw = await fsp.readFile(fp);
  } catch (e) {
    if (e?.code === "ENOENT") return { path: fp, removed: false, kept: false, backup: null };
    throw e;
  }
  const text = raw.toString("utf8");
  const keep = core.isKeepableUserOverride(dshHome, text);
  let backup = null;
  if (keep || raw.length > 0) backup = await backupOverrideFile(dshHome, fp);
  if (keep) return { path: fp, removed: false, kept: true, backup };
  await unlinkIfExists(fp);
  return { path: fp, removed: true, kept: false, backup };
}

async function resetRules(dshHome) {
  const reset = await rules.resetToOriginal(dshHome);
  const dir = rules.rulesDir(dshHome);
  const removedDir = await rmIfExists(dir);
  return { ...reset, rules_dir: dir, rules_dir_removed: removedDir };
}

function collectCleanupDirs(profiles, dshHome) {
  const seen = new Set();
  const cleanup = [];
  const remember = (dir) => {
    if (!dir) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      real = path.resolve(dir);
    }
    const key = real.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    cleanup.push(real);
  };

  for (const p of profiles) {
    const nm = path.join(p.dir, "node_modules", "dsh-purge-pro");
    if (!fs.existsSync(nm)) continue;
    let real;
    try {
      real = fs.realpathSync(nm);
    } catch {
      real = path.resolve(nm);
    }
    if (shouldDeletePluginTree(real, dshHome)) remember(real);
    if (path.resolve(nm).toLowerCase() !== real.toLowerCase()) remember(nm);
  }

  const dataDir = path.join(dshHome, "dsh-purge-pro");
  remember(dataDir);

  const root = updater.pluginRoot();
  if (shouldDeletePluginTree(root, dshHome)) remember(root);

  return cleanup;
}

function unregisterProfiles(profiles) {
  const stripped = [];
  const errors = [];
  for (const p of profiles) {
    try {
      const pkg = readJson(p.pkgPath) || {};
      if (stripPluginFromPackage(pkg)) {
        writeJson(p.pkgPath, pkg);
        stripped.push(p.name);
      }
    } catch (e) {
      errors.push({ profile: p.name, error: String(e && e.message ? e.message : e) });
    }
  }
  return { stripped, errors };
}

function markFailure(report, message = "") {
  if (message) report.errors.push(message);
  report.ok = false;
  report.needRestart = false;
  report.cleanup = [];
  return report;
}

function collectRevertErrors(value, prefix, out, seen = new Set()) {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    if (/^error:/i.test(value) || value.includes("skipped_symlink")) out.push(`${prefix}: ${value}`);
    return;
  }
  if (typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectRevertErrors(item, prefix, out, seen);
    return;
  }
  for (const [key, item] of Object.entries(value)) collectRevertErrors(item, `${prefix} ${key}`, out, seen);
}

export async function uninstallPurge() {
  const state = await core.gatherState();
  const applied = wasApplied(state);
  const dshHome = state.dsh_home || core.findDshHome();
  const report = {
    ok: true,
    applied,
    reverted: false,
    needRestart: true,
    patches: null,
    shim: null,
    flash: null,
    override: null,
    rules: null,
    profiles: [],
    cleanup: [],
    errors: [],
  };

  try {
    report.patches = await core.revertAllHosts();
    if (applied || (report.patches?.reverted?.length || 0) > 0) report.reverted = true;
  } catch (e) {
    return markFailure(report, `revert patches: ${e.message || e}`);
  }
  if (report.patches?.errors?.length) {
    for (const item of report.patches.errors) {
      const detail = Array.isArray(item) ? `${item[0]}: ${item[1]}` : String(item);
      report.errors.push(`revert patches: ${detail}`);
    }
    return markFailure(report);
  }

  try {
    report.shim = await core.revertAllShims();
    if (state.shim_cmd === "patched" || state.shim_ps1 === "patched" || state.shim_bin === "patched") {
      report.reverted = true;
    }
  } catch (e) {
    return markFailure(report, `revert shims: ${e.message || e}`);
  }
  const shimErrors = [];
  collectRevertErrors(report.shim, "revert shims", shimErrors);
  if (shimErrors.length) {
    report.errors.push(...shimErrors);
    return markFailure(report);
  }

  try {
    report.flash = core.revertCmdFlash(state.ai_base, dshHome);
  } catch (e) {
    return markFailure(report, `revert flash: ${e.message || e}`);
  }
  const flashErrors = [];
  collectRevertErrors(report.flash, "revert flash", flashErrors);
  if (flashErrors.length) {
    report.errors.push(...flashErrors);
    return markFailure(report);
  }

  try {
    report.override = await removeOverride(dshHome);
  } catch (e) {
    return markFailure(report, `remove override: ${e.message || e}`);
  }

  try {
    report.rules = await resetRules(dshHome);
  } catch (e) {
    return markFailure(report, `reset rules: ${e.message || e}`);
  }

  try {
    report.presetDefault = await clearOwnedSelectedDefault({ dshHome });
    report.stalePresetDir = removeStaleAgentPresetDir(dshHome, "redteam");
  } catch (e) {
    return markFailure(report, `clear selectedDefault: ${e.message || e}`);
  }

  const profiles = listInstalledProfiles(dshHome);
  report.profiles = profiles.map((p) => p.name);
  const unreg = unregisterProfiles(profiles);
  report.stripped = unreg.stripped;
  report.errors.push(...unreg.errors.map((x) => `${x.profile}: ${x.error}`));
  if (unreg.errors.length) {
    report.drillGrantCleared = false;
    return markFailure(report);
  }

  try {
    report.drillGrantCleared = clearDrillGrant(dshHome);
  } catch (e) {
    return markFailure(report, `clear drill grant: ${e.message || e}`);
  }

  report.cleanup = collectCleanupDirs(profiles, dshHome);
  return report;
}

export function scheduleCleanupRestart(opts = {}) {
  hostctl.scheduleCleanupRestart(opts);
}
