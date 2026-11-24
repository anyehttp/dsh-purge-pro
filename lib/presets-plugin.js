// Registers the bundled `unrestricted` agent preset.
//
// DSH 0.1.7+ 的模式下拉只认 `agentPresets.register()`：把文件夹丢进
// `~/.dsh/.agent-presets/` 不会出现在下拉里（红队预设早期也踩过这个坑）。
// 所以这里和 lib/redteam/index.js 一样，等 registry 就绪后软注册一次，
// 卸载时释放。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readPresetDefinition } from "./redteam/preset-composition.js";
import { UNRESTRICTED_PRESET, bundledPresetDir, userPresetDir, installPreset } from "./presets.js";
import { findDshHome } from "./core.js";
import { profileOwnsPreset, adaptListAgents, withLegacyChildIds, migratePresetDefinition, backupPresetMigration, registerPresetDefinitions } from "./preset-compat.js";
import { hostHasPackage } from "./redteam/index.js";

export const name = "dsh-purge-pro-presets";
export const inject = [];

const RETRY_LIMIT = 40;

/**
 * 0.2.2+ 把 list_agents 合进 dsh-tool-subagent-control 主入口，
 * `@deepseek-ai/dsh-tool-subagent-control/list-agents` 子路径已不再导出。
 * 老 unrestricted 模板留着这一行会让 registry 恒报 never started，
 * 整份预设 registered-broken，下拉里根本看不到「无限制模式」。
 * 宿主仍有该子路径时保持原样。
 */
function disableUnavailableListAgentsInDefinition(definition) {
  const rowId = "tool-subagent-list-agents";
  const rowName = "@deepseek-ai/dsh-tool-subagent-control/list-agents";
  let available = false;
  try {
    available = hostHasPackage(rowName);
  } catch {
    available = false;
  }
  if (available) return definition;
  const walk = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row) continue;
      if (row.group === true && Array.isArray(row.config)) walk(row.config);
      if (row.id === rowId || row.name === rowName) row.disabled = true;
    }
  };
  walk(definition.plugins);
  return definition;
}

function presetDir() {
  // 用户改过就用磁盘上那份，否则用包内模板。
  try {
    const user = userPresetDir();
    if (existsSync(join(user, "agent.cordis.yml")) || existsSync(join(user, "preset.yml"))) return user;
  } catch {
    /* 没有 DSH_HOME 时退回包内 */
  }
  return bundledPresetDir(UNRESTRICTED_PRESET);
}

export function apply(ctx) {
  let release;
  let stopped = false;
  let tries = 0;

  const registry = () => {
    try {
      const fromProxy = ctx.agentPresets;
      if (fromProxy && typeof fromProxy.register === "function") return fromProxy;
    } catch {
      /* 未 inject 时读属性会抛 */
    }
    try {
      const fromGet = ctx.get?.("agentPresets");
      if (fromGet && typeof fromGet.register === "function") return fromGet;
    } catch {
      /* 服务还没起 */
    }
    return null;
  };

  const declare = async () => {
    if (stopped) return;
    const reg = registry();
    if (!reg) {
      if (tries++ < RETRY_LIMIT) setTimeout(declare, 500);
      return;
    }
    try {
      if (profileOwnsPreset(ctx, UNRESTRICTED_PRESET)) {
        ctx.logger?.info?.("dsh-purge-pro-presets: 当前 profile 已声明 %s，由宿主注册", UNRESTRICTED_PRESET);
        return;
      }
      try { installPreset({ force: false }); }
      catch (error) { ctx.logger?.warn?.("dsh-purge-pro-presets: %s", error.message); }
      const dir = presetDir();
      const definition = disableUnavailableListAgentsInDefinition(
        adaptListAgents(readPresetDefinition(UNRESTRICTED_PRESET, dir), ctx.get?.("profileContext")?.installAnchor)
      );
      const migrated = migratePresetDefinition(definition, { stableChildIds: true });
      const backup = backupPresetMigration({ home: findDshHome(), dir, id: definition.id, policies: migrated.policies });
      release = await registerPresetDefinitions(reg, withLegacyChildIds(migrated, findDshHome()));
      if (stopped) { await release(); release = undefined; return; }
      ctx.logger?.info?.("dsh-purge-pro-presets: 已注册预设 %s", definition.id);
      if (backup) ctx.logger?.info?.("dsh-purge-pro-presets: 子任务策略已迁移；原始配置保持不变，备份 %s", backup);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      ctx.logger?.warn?.("dsh-purge-pro-presets: 注册失败 %s", message);
      // 重复注册 / 定义非法属于终态，重试只会刷日志。
      if (/already|duplicate|invalid/i.test(message)) return;
      if (tries++ < RETRY_LIMIT) setTimeout(declare, 1000);
    }
  };

  declare();

  ctx.effect(() => async () => {
    stopped = true;
    try {
      await release?.();
    } catch {
      /* ignore */
    }
  }, "dsh-purge-pro-presets.registration");
}
