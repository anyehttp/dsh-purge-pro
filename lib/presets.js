import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findDshHome } from "./core.js";
import { ensureBaseSkillDir, ensureUnrestrictedFoundation } from "./preset-foundation.js";
import { disableUnavailableWorkflow } from "./redteam/index.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const UNRESTRICTED_PRESET = "unrestricted";
export const PRESET_FILES = ["preset.yml", "agent.cordis.yml"];
export const MANAGED_MARKER = "# managed-by: dsh-purge";

export function bundledPresetDir(name = UNRESTRICTED_PRESET) {
  return path.join(ROOT, "presets", name);
}

export function userPresetDir(home, name = UNRESTRICTED_PRESET) {
  const base = home || findDshHome();
  if (!base) throw new Error("未定位 DSH 数据目录");
  return path.join(base, ".agent-presets", name);
}

export function installPreset({ name = UNRESTRICTED_PRESET, force = false, home } = {}) {
  const src = bundledPresetDir(name);
  if (!fs.existsSync(src)) throw new Error(`发行包里没有预设：${src}`);
  const dir = userPresetDir(home, name);
  const exists = PRESET_FILES.some(file => fs.existsSync(path.join(dir, file)));
  if (exists && !force) {
    if (name === UNRESTRICTED_PRESET) {
      const file = path.join(dir, "agent.cordis.yml");
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch { return { action: "kept", dir, files: PRESET_FILES.slice() }; }
      let fixed;
      try {
        fixed = repairUnrestrictedPreset(text);
        if (!fixed.changed) return { action: "kept", dir, files: PRESET_FILES.slice() };
        fs.writeFileSync(file, fixed.text, "utf8");
        return { action: "repaired", dir, files: PRESET_FILES.slice() };
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        return { action: "failed", dir, files: PRESET_FILES.slice(), error: message };
      }
    }
    return { action: "kept", dir, files: PRESET_FILES.slice() };
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of PRESET_FILES) {
    const from = path.join(src, file);
    if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(dir, file), force ? 0 : fs.constants.COPYFILE_EXCL);
  }
  if (name === UNRESTRICTED_PRESET) {
    try {
      const file = path.join(dir, "agent.cordis.yml");
      if (fs.existsSync(file)) {
        const fixed = repairUnrestrictedPreset(fs.readFileSync(file, "utf8"));
        if (fixed.changed) fs.writeFileSync(file, fixed.text, "utf8");
      }
    } catch { /* 自愈尽力而为 */ }
  }
  return { action: exists ? "updated" : "installed", dir, files: PRESET_FILES.slice() };
}

// 已装的无限制模式预设：只做加法（地基技能目录 + 地基技能规矩），其余内容原样保留。
export function repairUnrestrictedPreset(text) {
  let next = String(text || "");
  let changed = false;
  for (const fix of [ensureBaseSkillDir, ensureUnrestrictedFoundation, disableUnavailableWorkflow]) {
    let result;
    try { result = fix(next); } catch { result = { text: next, changed: false }; }
    if (result.changed) { next = result.text; changed = true; }
  }
  return { text: next, changed };
}

export function presetStatus(home, name = UNRESTRICTED_PRESET) {
  let dir = "";
  try {
    dir = userPresetDir(home, name);
  } catch {
    return { name, dir: "", installed: false };
  }
  const file = path.join(dir, "agent.cordis.yml");
  return { name, dir, installed: fs.existsSync(file), file };
}
