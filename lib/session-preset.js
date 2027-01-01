import fs from "node:fs";
import path from "node:path";

export function sessionCacheDir(home) {
  return path.join(home, "storages", "session_projcache", "sessions");
}

export function listSessions(home, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Number(options.limit) : 30;
  const dir = sessionCacheDir(home);
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^session-.+\.json$/.test(name)) continue;
    const fp = path.join(dir, name);
    let rows = null;
    try {
      rows = JSON.parse(fs.readFileSync(fp, "utf8"))?.record?.rows;
    } catch {
      continue;
    }
    if (!rows || typeof rows !== "object") continue;
    const text = (key) => {
      const value = rows[key]?.val;
      return typeof value === "string" ? value : "";
    };
    let mtime = 0;
    try {
      mtime = fs.statSync(fp).mtimeMs;
    } catch {
      mtime = 0;
    }
    out.push({
      id: name.replace(/\.json$/, ""),
      title: text("title"),
      preset: text("agentPreset"),
      cwd: text("workingDirectory"),
      mtime,
    });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

function serviceOf(ctx, name) {
  let own = null;
  try {
    own = ctx ? ctx[name] : null;
  } catch {
    own = null;
  }
  if (own && typeof own === "object") return own;
  try {
    return typeof ctx?.get === "function" ? ctx.get(name) : null;
  } catch {
    return null;
  }
}

function isLocked(error) {
  return Boolean(error) && (error.code === "agent-preset/locked" || String(error.message || "").includes("already started"));
}

function reasonOf(error) {
  return String(error && error.message ? error.message : error);
}

export async function listPresets(ctx) {
  const registry = serviceOf(ctx, "agentPresets");
  if (!registry || typeof registry.list !== "function") return [];
  try {
    const rows = await registry.list();
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      id: String(row.id),
      name: row.name ? String(row.name) : String(row.id),
      broken: row.broken ? String(row.broken) : "",
    }));
  } catch {
    return [];
  }
}

export async function switchSessionPreset(ctx, sessionId, preset) {
  const id = String(sessionId || "").trim();
  const target = String(preset || "").trim();
  if (!id) return { ok: false, code: "bad-request", status: 400, error: "缺少 sessionId" };
  if (!target) return { ok: false, code: "bad-request", status: 400, error: "缺少要切换到的模式" };
  const registry = serviceOf(ctx, "agentPresets");
  if (!registry || typeof registry.select !== "function") {
    return { ok: false, code: "no-registry", status: 409, error: "宿主里没有模式注册表，切换不了" };
  }
  const targetInfo = await describeTarget(registry, target);
  if (targetInfo) return targetInfo;
  let agent = await liveAgentOf(ctx, id);
  let resumed = false;
  if (!agent) {
    const controller = serviceOf(ctx, "sessionController");
    if (!controller || typeof controller.resolveAgent !== "function") {
      return { ok: false, code: "not-live", status: 409, error: "这个会话现在没打开。先在界面里打开它，再回来切换。" };
    }
    let answer = null;
    try {
      answer = await controller.resolveAgent(id);
    } catch (error) {
      return { ok: false, code: "not-live", status: 409, error: `这个会话没能加载：${reasonOf(error)}` };
    }
    if (!answer || answer.error) {
      return { ok: false, code: "not-live", status: 409, error: `这个会话没能加载：${answer ? reasonOf(answer.error) : "未知原因"}` };
    }
    agent = answer.agent;
    resumed = true;
  }
  if (!agent) {
    return { ok: false, code: "not-live", status: 409, error: "这个会话现在没打开。先在界面里打开它，再回来切换。" };
  }
  if (agent.status === "running") {
    return { ok: false, code: "busy", status: 409, error: "这个会话还在跑，等它停下来再切换。" };
  }
  try {
    await registry.select(agent, target);
    return { ok: true, mode: "live", resumed, sessionId: id, preset: target };
  } catch (error) {
    if (!isLocked(error)) throw error;
  }
  // 宿主用 turnBoundary 挡住了即时切换；会话已确认空闲时，按 select 的同一套步骤直接重组，
  // 不让界面误弹「宿主没打切换补丁 / 要重启」。
  if (await tryRecomposeLive(registry, agent, target)) {
    return { ok: true, mode: "live", resumed, sessionId: id, preset: target };
  }
  agent.session.append("agent-preset/selected", { agentPreset: target });
  return { ok: true, mode: "logged", needRestart: true, sessionId: id, preset: target };
}

async function tryRecomposeLive(registry, agent, target) {
  if (typeof registry.recompose !== "function" || !agent || !agent.ctx || !agent.session) return false;
  try {
    await registry.recompose(agent.ctx, target);
    agent.session.append("agent-preset/selected", { agentPreset: target });
    return true;
  } catch {
    return false;
  }
}

async function describeTarget(registry, target) {
  if (typeof registry.resolve !== "function") return null;
  try {
    const resolved = await registry.resolve(target);
    if (resolved && resolved.broken) {
      return { ok: false, code: "invalid", status: 409, error: `模式「${target}」当前不可用：${resolved.broken}` };
    }
    return null;
  } catch (error) {
    return { ok: false, code: "invalid", status: 400, error: reasonOf(error) };
  }
}

async function liveAgentOf(ctx, id) {
  const agents = serviceOf(ctx, "agents");
  const agent = agents && typeof agents.get === "function" ? agents.get(id) : null;
  return agent && agent.session ? agent : null;
}
