/**
 * 2.6.0 改名的唯一事实来源：包名 dsh-purge-safe → dsh-purge-pro。
 *
 * 这里只放名字与常量，不放逻辑。理由：这个名字在 71 个文件里出现 900 多次，
 * 如果每个文件各写一遍字面量，下次再改还是改不干净；集中到这里之后，
 * 需要兼容旧名的地方也能一眼看清「哪些旧名是故意留着的」。
 *
 * 故意保留不动的三样（动了会出事故）：
 *   1. MARKER_PREFIX —— 宿主源码里已经写进去的 `[dsh-purge-safe-90]` 这类注释，
 *      是「这个补丁已应用」的凭证。改前缀会让已生效的补丁被判成未应用，
 *      而锚点早已被替换掉，于是永远无法重打。
 *   2. BACKUP_SUFFIX —— `.dshpurge.bak` 是回滚用的原件后缀，改了就找不到备份。
 *   3. DOCK_ATTR —— `data-dshp-studio` 被 CSS 选择器与外部脚本引用。
 */

export const PACKAGE_NAME = "dsh-purge-pro";
export const LEGACY_PACKAGE_NAME = "dsh-purge-safe";

/** DSH_HOME 下的数据目录（applied.json / installed-rev / override-state.json / host-backups）。 */
export const STORAGE_DIR = "dsh-purge-pro";
export const LEGACY_STORAGE_DIR = "dsh-purge-safe";

/** HTTP 路由前缀。新前缀 + 旧前缀别名，老书签与老客户端不会 404。 */
export const ROUTE_BASE = "/dsh-purge-pro";
export const LEGACY_ROUTE_BASE = "/dsh-purge-safe";

/** 插件内部日志（os.tmpdir() 下）。doctor/verify 两个名字都读，迁移期不断档。 */
export const LOG_NAME = "dsh-purge-pro-desktop.log";
export const LEGACY_LOG_NAME = "dsh-purge-safe-desktop.log";

/** 以下三项永不变。 */
export const MARKER_PREFIX = "[dsh-purge-safe";
export const BACKUP_SUFFIX = ".dshpurge.bak";
export const DOCK_ATTR = "data-dshp-studio";

/** 插件模块 id（cordis row 的 name 与 module 导出名）。 */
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

/** 旧模块 id → 新模块 id。迁移脚本用它改预设行，插件自愈也用它。 */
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

/**
 * 把一段文本里的旧模块名换成新模块名，但**不碰** `[dsh-purge-safe-…]` 标记。
 * 用占位符把标记先摘出来，替换完再放回 —— 比正则后行断言可靠。
 */
export function renameModuleRefs(text) {
  if (typeof text !== "string" || text.length === 0) return text;
  const markers = [];
  const shielded = text.replace(/\[dsh-purge-safe[^\]]*\]/g, (match) => {
    const token = `\u0000PURGE_MARKER_${markers.length}\u0000`;
    markers.push(match);
    return token;
  });
  let out = shielded;
  // 先长后短，避免 `dsh-purge-safe/redteam/tools` 被 `dsh-purge-safe` 先吃掉
  const keys = Object.keys(MODULE_ALIASES).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const target = MODULE_ALIASES[key];
    out = out.split(key).join(target);
  }
  return out.replace(/\u0000PURGE_MARKER_(\d+)\u0000/g, (_m, index) => markers[Number(index)] || "");
}

/** 反向：把新名换回旧名（只给需要模拟旧环境的测试用）。 */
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