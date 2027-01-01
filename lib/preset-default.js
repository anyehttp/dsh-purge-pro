import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";

const OWNED_PRESET_IDS = ["redteam"];
const FALLBACK_PRESET = "standard";

function isOwnedPresetId(value) {
  const id = String(value || "").trim().toLowerCase();
  if (!id) return false;
  return OWNED_PRESET_IDS.some((own) => id === own || id.endsWith(`/${own}`));
}

function readText(fp) {
  try {
    return fs.readFileSync(fp, "utf8");
  } catch {
    return "";
  }
}

function writeText(fp, text) {
  fs.writeFileSync(fp, text, "utf8");
}

function listProfilePatchFiles(dshHome) {
  const root = path.join(dshHome, "profiles");
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name === "node_modules") continue;
    const fp = path.join(root, name, "cordis.patch.yml");
    if (fs.existsSync(fp)) out.push(fp);
  }
  return out;
}

function repairSelectedDefaultInYaml(text, fallback = FALLBACK_PRESET) {
  const src = String(text || "");
  if (!/selectedDefault/.test(src)) return { text: src, changed: false };
  const next = src.replace(
    /(selectedDefault\s*:\s*)(["']?)(?:[\w.-]+\/)?redteam(?![\w.-])\2/gi,
    `$1$2${fallback}$2`,
  );
  return { text: next, changed: next !== src };
}

function repairProfilePatchFile(fp, fallback = FALLBACK_PRESET) {
  const raw = readText(fp);
  if (!raw) return { path: fp, changed: false };
  const { text, changed } = repairSelectedDefaultInYaml(raw, fallback);
  if (!changed) return { path: fp, changed: false };
  writeText(fp, text);
  return { path: fp, changed: true };
}

function configValue(node) {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  try {
    if (typeof node.get === "function") return String(node.get() ?? "");
  } catch {
  }
  try {
    if (typeof node.value !== "undefined") return String(node.value ?? "");
  } catch {
  }
  return "";
}

function configSet(node, value) {
  if (!node) return false;
  try {
    if (typeof node.set === "function") {
      node.set(value);
      return true;
    }
  } catch {
  }
  try {
    node.value = value;
    return true;
  } catch {
  }
  return false;
}

async function clearLiveSelectedDefault(ctx) {
  if (!ctx) return false;
  let persisted = false;
  try {
    const settings = typeof ctx.get === "function" ? ctx.get("settings") : ctx.settings;
    const keys = ["agent-preset-registry", "@deepseek-ai/dsh-agent-preset-registry"];
    for (const key of keys) {
      const row = settings?.get?.(key);
      if (!row) continue;
      const selected = configValue(row?.config?.selectedDefault || row?.selectedDefault);
      if (!isOwnedPresetId(selected) || typeof settings?.update !== "function") continue;
      const fallback = configValue(row?.config?.default || row?.default) || FALLBACK_PRESET;
      if (!fallback || isOwnedPresetId(fallback)) continue;
      const ret = settings.update(key, { selectedDefault: fallback });
      if (ret && typeof ret.then === "function") await ret;
      persisted = true;
      break;
    }
  } catch {
  }
  const bags = [];
  try {
    const reg = (typeof ctx.get === "function" ? ctx.get("agentPresets") : null) || ctx.agentPresets;
    if (reg) bags.push(reg.config || reg);
  } catch {
  }
  try {
    const settings = typeof ctx.get === "function" ? ctx.get("settings") : ctx.settings;
    const row = settings?.get?.("agent-preset-registry") || settings?.get?.("@deepseek-ai/dsh-agent-preset-registry");
    if (row) bags.push(row.config || row);
  } catch {
  }
  for (const bag of bags) {
    if (!bag) continue;
    const selected = bag.selectedDefault;
    const current = configValue(selected);
    if (!isOwnedPresetId(current)) continue;
    const fallback = configValue(bag.default) || FALLBACK_PRESET;
    if (configSet(selected, fallback)) return true;
  }
  return persisted;
}

export async function clearOwnedSelectedDefault({ ctx = null, dshHome = "" } = {}) {
  const home = dshHome || findDshHome();
  const report = { live: false, files: [] };
  try {
    report.live = await clearLiveSelectedDefault(ctx);
  } catch {
    report.live = false;
  }
  if (!home) return report;
  for (const fp of listProfilePatchFiles(home)) {
    try {
      const row = repairProfilePatchFile(fp);
      if (row.changed) report.files.push(fp);
    } catch {
    }
  }
  return report;
}

export function removeStaleAgentPresetDir(dshHome, id = "redteam") {
  const home = dshHome || findDshHome();
  if (!home || !id) return false;
  const dir = path.join(home, ".agent-presets", id);
  try {
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

async function registryStillDeclares(ctx, id) {
  try {
    const reg = typeof ctx?.get === "function" ? ctx.get("agentPresets") : ctx?.agentPresets;
    if (reg == null || typeof reg.list !== "function") return null;
    const rows = await reg.list();
    if (!Array.isArray(rows)) return null;
    return rows.some((row) => String(row?.id || "").trim().toLowerCase() === String(id).toLowerCase());
  } catch {
    return null;
  }
}

const liveOwners = new Map(); // id -> 活着的 apply 次数

export function holdOwnedPresetAlive(id = "redteam") {
  liveOwners.set(id, (liveOwners.get(id) || 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    liveOwners.set(id, Math.max(0, (liveOwners.get(id) || 0) - 1));
  };
}

export function scheduleOwnedSelectedDefaultSweep({ ctx = null, dshHome = "", delayMs = 4000, id = "redteam" } = {}) {
  const timer = setTimeout(() => {
    void (async () => {
      if ((liveOwners.get(id) || 0) > 0) return;
      if (await registryStillDeclares(ctx, id)) return;
      if ((liveOwners.get(id) || 0) > 0) return;
      const home = dshHome || findDshHome();
      try { await clearOwnedSelectedDefault({ ctx, dshHome: home }); } catch { /* 清理失败不挡停用 */ }
    })();
  }, delayMs);
  try { timer.unref?.(); } catch { /* ignore */ }
  return timer;
}
