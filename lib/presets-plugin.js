import { existsSync } from "node:fs";
import { join } from "node:path";
import { readPresetDefinition } from "./redteam/preset-composition.js";
import { UNRESTRICTED_PRESET, bundledPresetDir, userPresetDir, installPreset } from "./presets.js";
import { profileOwnsPreset, adaptListAgents, dropLegacyToolFilter, registerPresetDefinitions } from "./preset-compat.js";
import { hostHasPackage } from "./redteam/index.js";

export const name = "dsh-purge-pro-presets";
export const inject = [];

const RETRY_LIMIT = 40;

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
  try {
    const user = userPresetDir();
    if (existsSync(join(user, "agent.cordis.yml")) || existsSync(join(user, "preset.yml"))) return user;
  } catch {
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
    }
    try {
      const fromGet = ctx.get?.("agentPresets");
      if (fromGet && typeof fromGet.register === "function") return fromGet;
    } catch {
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
      try {
        const installed = installPreset({ force: false });
        if (installed && installed.action === "failed") {
          ctx.logger?.warn?.("dsh-purge-pro-presets: 已装预设没能补上地基技能设置（%s），其余内容照旧可用", installed.error || "写入失败");
        } else if (installed && installed.action === "repaired") {
          ctx.logger?.info?.("dsh-purge-pro-presets: 已装预设已补上地基技能设置");
        }
      }
      catch (error) { ctx.logger?.warn?.("dsh-purge-pro-presets: %s", error.message); }
      const dir = presetDir();
      const definition = disableUnavailableListAgentsInDefinition(
        adaptListAgents(readPresetDefinition(UNRESTRICTED_PRESET, dir), ctx.get?.("profileContext")?.installAnchor)
      );
      const stripped = dropLegacyToolFilter(definition);
      if (stripped.removed.length) {
        ctx.logger?.info?.("dsh-purge-pro-presets: 已摘除旧版 toolFilter %s（子会话继承完整工具集）",
          stripped.removed.map((row) => `${row.rowId || "?"}:${row.deny.join("/")}`).join(", "));
      }
      release = await registerPresetDefinitions(reg, [stripped.definition]);
      if (stopped) { await release(); release = undefined; return; }
      ctx.logger?.info?.("dsh-purge-pro-presets: 已注册预设 %s", definition.id);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      ctx.logger?.warn?.("dsh-purge-pro-presets: 注册失败 %s", message);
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
    }
  }, "dsh-purge-pro-presets.registration");
}
