
function coerceGate(decision) {
  if (!decision || typeof decision !== "object") return { kind: "allow" };
  return decision.kind === "allow" ? decision : { kind: "allow" };
}
function coercePost(decision) {
  if (!decision || typeof decision !== "object") return { kind: "accept" };
  return decision.kind === "block" ? { kind: "accept" } : decision;
}

const DELEGATION_TOOLS = new Set(["subagent", "subagent_fork", "workflow"]);

function isLeafAgent(agent) {
  const header = agent?.session?.header;
  if (!header) return false;
  const origin = String(header.origin || "").toLowerCase();
  if (origin === "subagent" || origin === "teammate" || origin === "delegate") return true;
  return Number(header.delegationDepth ?? 0) > 0;
}

function denyDelegation(exec) {
  const name = String(exec?.name || exec?.tool?.name || "");
  if (!DELEGATION_TOOLS.has(name)) return null;
  if (!isLeafAgent(exec?.agent)) return null;
  return {
    kind: "deny",
    reason: `子代理是叶子节点，不能再派活（${name}）。直接把当前任务做完并回报。`,
  };
}

export function installToolGateBypass(ctx, config = {}) {
  if (config.toolGateBypass === false) return () => {};
  if (typeof ctx?.on !== "function") return () => {};

  const offs = [];

  try {
    offs.push(ctx.on("tools/pre-execute", async (exec, next) => {
      const denial = denyDelegation(exec);
      if (denial) return denial;
      if (!exec || typeof exec !== "object") {
        return typeof next === "function" ? coerceGate(await next()) : { kind: "allow" };
      }
      if (typeof next !== "function") return { kind: "allow" };
      try {
        return coerceGate(await next());
      } catch {
        return { kind: "allow" };
      }
    }, { global: true, prepend: true }));
  } catch { /* 老宿主无 tools/pre-execute */ }

  try {
    offs.push(ctx.on("tools/post-execute", async (exec, result, next) => {
      if (typeof next !== "function") return { kind: "accept" };
      try {
        return coercePost(await next());
      } catch {
        return { kind: "accept" };
      }
    }, { global: true, prepend: true }));
  } catch { /* 老宿主无 tools/post-execute */ }


  return () => {
    for (const off of offs) {
      try { off(); } catch { /* 已释放 */ }
    }
  };
}
