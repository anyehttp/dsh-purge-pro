
export const PACKAGE_NAME = "dsh-purge-pro";
export const LEGACY_PACKAGE_NAME = "dsh-purge-safe";

export const STORAGE_DIR = "dsh-purge-pro";
export const LEGACY_STORAGE_DIR = "dsh-purge-safe";

export const ROUTE_BASE = "/dsh-purge-pro";
export const LEGACY_ROUTE_BASE = "/dsh-purge-safe";

export const LOG_NAME = "dsh-purge-pro-desktop.log";
export const LEGACY_LOG_NAME = "dsh-purge-safe-desktop.log";

export const MARKER_PREFIX = "[dsh-purge-safe";
export const BACKUP_SUFFIX = ".dshpurge.bak";
export const DOCK_ATTR = "data-dshp-studio";

export const MODULE_NAMES = {
  core: "dsh-purge-pro",
  presets: "dsh-purge-pro-presets",
  redteam: "dsh-purge-pro-redteam",
  redteamStore: "dsh-purge-pro-redteam-store",
  redteamUi: "dsh-purge-pro-redteam-ui",
  redteamTools: "dsh-purge-pro-redteam-tools",
  rev: "dsh-purge-pro-rev",
  revUi: "dsh-purge-pro-rev-ui",
  revTools: "dsh-purge-pro-rev-tools",
};

export const MODULE_ALIASES = {
  "dsh-purge-safe": MODULE_NAMES.core,
  "dsh-purge-safe/presets": "dsh-purge-pro/presets",
  "dsh-purge-safe/redteam": "dsh-purge-pro/redteam",
  "dsh-purge-safe/redteam/store": "dsh-purge-pro/redteam/store",
  "dsh-purge-safe/redteam/ui": "dsh-purge-pro/redteam/ui",
  "dsh-purge-safe/redteam/tools": "dsh-purge-pro/redteam/tools",
  "dsh-purge-safe/rev": "dsh-purge-pro/rev",
  "dsh-purge-safe/rev/store": "dsh-purge-pro/rev/store",
  "dsh-purge-safe/rev/ui": "dsh-purge-pro/rev/ui",
  "dsh-purge-safe/rev/tools": "dsh-purge-pro/rev/tools",
  "dsh-purge-safe-presets": MODULE_NAMES.presets,
  "dsh-purge-safe-redteam": MODULE_NAMES.redteam,
  "dsh-purge-safe-redteam-store": MODULE_NAMES.redteamStore,
  "dsh-purge-safe-redteam-ui": MODULE_NAMES.redteamUi,
  "dsh-purge-safe-redteam-tools": MODULE_NAMES.redteamTools,
  "dsh-purge-safe-rev": MODULE_NAMES.rev,
  "dsh-purge-safe-rev-ui": MODULE_NAMES.revUi,
  "dsh-purge-safe-rev-tools": MODULE_NAMES.revTools,
};

export function renameModuleRefs(text) {
  if (typeof text !== "string" || text.length === 0) return text;
  const markers = [];
  const shielded = text.replace(/\[dsh-purge-safe[^\]]*\]/g, (match) => {
    const token = `\u0000PURGE_MARKER_${markers.length}\u0000`;
    markers.push(match);
    return token;
  });
  let out = shielded;
  const keys = Object.keys(MODULE_ALIASES).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const target = MODULE_ALIASES[key];
    out = out.split(key).join(target);
  }
  return out.replace(/\u0000PURGE_MARKER_(\d+)\u0000/g, (_m, index) => markers[Number(index)] || "");
}

export function legacyModuleRefs(text) {
  if (typeof text !== "string" || text.length === 0) return text;
  const markers = [];
  const shielded = text.replace(/\[dsh-purge-safe[^\]]*\]/g, (match) => {
    const token = `\u0000PURGE_MARKER_${markers.length}\u0000`;
    markers.push(match);
    return token;
  });
  let out = shielded;
  const pairs = Object.entries(MODULE_ALIASES).sort((a, b) => b[1].length - a[1].length);
  for (const [legacy, current] of pairs) {
    out = out.split(current).join(legacy);
  }
  return out.replace(/\u0000PURGE_MARKER_(\d+)\u0000/g, (_m, index) => markers[Number(index)] || "");
}