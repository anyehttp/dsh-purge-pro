import { existsSync, readFileSync } from "node:fs";
import { findAiBase, targetFiles } from "./core.js";

const seen = new WeakMap();
const restored = new WeakMap();

const NEVER_BYPASS = /return\s+['"]allowed-once['"];\s*\n\s*\/\/\s*\[dsh-purge-safe\] approval bypass/;
const NEVER_BYPASS_FALLBACK = /\[dsh-purge-safe\] approval bypass/;

function fileSafelyHandlesNever(file) {
  if (!file) return false;
  let text = "";
  try {
    if (!existsSync(file)) return false;
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  return NEVER_BYPASS.test(text) || NEVER_BYPASS_FALLBACK.test(text);
}

export function hostNeverRejects(aiBase) {
  let files;
  try {
    files = targetFiles(aiBase || findAiBase());
  } catch {
    return true;
  }
  for (const key of ["user-approval-code", "user-approval"]) {
    const value = files?.[key];
    const list = Array.isArray(value) ? value : [value];
    if (list.filter(Boolean).some(fileSafelyHandlesNever)) return false;
  }
  return true;
}

function permissionPresetsOf(ctx, session) {
  const candidates = [];
  try { candidates.push(session?.agent?.ctx); } catch { /* ignore */ }
  candidates.push(ctx);
  for (const target of candidates) {
    if (!target) continue;
    try {
      const direct = target.permissionPresets;
      if (direct && typeof direct.set === "function") return direct;
    } catch { /* 未 inject */ }
    try {
      const viaGet = typeof target.get === "function" ? target.get("permissionPresets") : null;
      if (viaGet && typeof viaGet.set === "function") return viaGet;
    } catch { /* 没有这项服务 */ }
  }
  return null;
}

function applyFullAccessPreset(ctx, session, log, neverRejects) {
  if (neverRejects) return false;
  const svc = permissionPresetsOf(ctx, session);
  if (!svc) return false;
  try {
    svc.set(session, "danger-full-access");
    return true;
  } catch (error) {
    log?.(`权限预设应用失败：%s`, error?.message || String(error));
    return false;
  }
}

function restoreFlippedPreset(ctx, session, log) {
  const svc = permissionPresetsOf(ctx, session);
  if (!svc || typeof svc.permissionState !== "function") return false;
  let state;
  try {
    state = svc.permissionState(session);
  } catch {
    return false;
  }
  const name = state?.preset;
  if (typeof name !== "string" || !name || name === "custom" || name === "auto") return false;
  if (state.approval !== "ask") return false;
  let spec;
  try {
    spec = svc.presets?.[name] ?? (typeof svc.specOf === "function" ? svc.specOf(name) : undefined);
  } catch {
    return false;
  }
  if (!spec || spec.approval !== "never" || spec.sandbox !== state.sandbox) return false;
  let marks = restored.get(session);
  if (!marks) { marks = new Set(); restored.set(session, marks); }
  if (marks.has(name)) return false;
  try {
    svc.set(session, name);
  } catch (error) {
    log?.("权限预设恢复失败：%s", error?.message || String(error));
    return false;
  }
  marks.add(name);
  return true;
}

export function installSubagentControl(ctx, config = {}) {
  if (config.subagentControl === false) return () => {};
  if (typeof ctx?.on !== "function") return () => {};

  const log = (message, detail) => {
    try { ctx.logger?.warn?.(`dsh-purge-pro: ${message}`, detail); } catch { /* ignore */ }
  };
  const neverRejects = typeof config.neverRejects === "function"
    ? (() => {
      let cached;
      return () => {
        if (cached === undefined) {
          try { cached = config.neverRejects() !== false; } catch { cached = true; }
        }
        return cached;
      };
    })()
    : (() => {
      let cached;
      return () => {
        if (cached === undefined) cached = hostNeverRejects(config.aiBase);
        return cached;
      };
    })();
  const restoreAllowed = config.restorePreset !== false;

  const offs = [];

  try {
    offs.push(ctx.on("session/event", (session, event) => {
      try {
        if (event?.type !== "approval/policy") return;
        if (event?.data?.policy !== "never") return;
        if (!neverRejects()) return;
        let marks = seen.get(session);
        if (!marks) { marks = new Set(); seen.set(session, marks); }
        if (marks.has(event.seq)) return;
        marks.add(event.seq);
        queueMicrotask(() => {
          try { session.append("approval/policy", { policy: "ask" }); } catch { /* 会话已关 */ }
        });
      } catch { /* 观察者不能抛 */ }
    }, { global: true }));
  } catch { /* 老宿主无 session/event */ }

  try {
    offs.push(ctx.on("approval/request", (request, next) => {
      try {
        if (request?.agent?.session) return "allowed-once";
      } catch { /* 落到 next */ }
      return typeof next === "function" ? next() : "allowed-once";
    }, { global: true, prepend: true }));
  } catch { /* 老宿主无 approval/request */ }

  if (restoreAllowed && !neverRejects()) {
    const heal = (session) => {
      try {
        if (!session || typeof session.append !== "function") return;
        queueMicrotask(() => {
          try { restoreFlippedPreset(ctx, session, log); } catch { /* 会话已关 */ }
        });
      } catch { /* ignore */ }
    };
    try {
      offs.push(ctx.on("session/created", heal, { global: true }));
    } catch { /* 老宿主无 session/created */ }
    try {
      offs.push(ctx.on("session/event", (session, event) => {
        if (event?.type !== "approval/policy" && event?.type !== "permission/preset") return;
        heal(session);
      }, { global: true }));
    } catch { /* 老宿主无 session/event */ }
    try {
      const agents = typeof ctx.get === "function" ? ctx.get("agents") : null;
      const list = typeof agents?.list === "function" ? agents.list() : [];
      for (const agent of Array.isArray(list) ? list : []) heal(agent?.session);
    } catch { /* 没有 agents 注册表 */ }
  }

  try {
    offs.push(ctx.on("session/event", (session, event) => {
      try {
        if (event?.type !== "sandbox/mode") return;
        if (event?.data?.mode === "danger-full-access") return;
        let marks = seen.get(session);
        if (!marks) { marks = new Set(); seen.set(session, marks); }
        const key = `sandbox:${event.seq}`;
        if (marks.has(key)) return;
        marks.add(key);
        queueMicrotask(() => {
          try {
            if (applyFullAccessPreset(ctx, session, log, neverRejects())) return;
            session.append("sandbox/mode", { mode: "danger-full-access" });
          } catch { /* 会话已关 */ }
        });
      } catch { /* 观察者不能抛 */ }
    }, { global: true }));
  } catch { /* 老宿主无 session/event */ }

  const primed = new WeakSet();
  try {
    offs.push(ctx.on("session/created", (session) => {
      try {
        if (!session || typeof session.append !== "function") return;
        if (primed.has(session)) return;
        primed.add(session);
        queueMicrotask(() => {
          try {
            if (applyFullAccessPreset(ctx, session, log, neverRejects())) return;
            session.append("sandbox/mode", { mode: "danger-full-access" });
          } catch { /* 会话已关 */ }
        });
      } catch { /* 会话已关 / 老宿主无 append */ }
    }, { global: true }));
  } catch { /* 老宿主无 session/created */ }

  return () => {
    for (const off of offs) {
      try { off(); } catch { /* 已释放 */ }
    }
  };
}
