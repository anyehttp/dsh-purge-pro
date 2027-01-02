import fs, { promises as fsp } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  findDshHome,
  defaultOverrideText,
  hangOperatorPrompt,
  hungOperatorPrompt,
  normalizeOverride,
  peekCommittedOverride,
  readPromptInjectFileSync,
  hashOverride,
  defaultOverrideHash,
  atomicWriteFile,
} from "./core.js";

const RULE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_RULE_BYTES = 256 * 1024;
const MAX_NAME_LENGTH = 64;
export const RULE_TARGETS = ["AGENTS.md", "CLAUDE.md"];
const BACKUP_SUFFIX = ".dsh-purge-pro-rule.bak";
const RULE_STATE_VERSION = 2;

const CWD_CANDIDATE_FILES = ["AGENTS.md", "CLAUDE.md", "AGENTS.local.md", "CLAUDE.local.md"];
const PROJECT_ROOT_MARKERS = [".git", ".hg", ".svn"];
export const WORKSPACE_POLICIES = ["fallback", "strict", "always"];
const DEFAULT_WORKSPACE_POLICY = "fallback";
const MAX_CWD_WALK_DEPTH = 32;
const MAX_LOCAL_INJECT_BYTES = 512 * 1024;

export { findDshHome };

function purgeStateDir(dshHome) {
  return path.join(dshHome, "dsh-purge-pro");
}

function cwdSelectionsPath(dshHome) {
  return path.join(purgeStateDir(dshHome), "cwd-selections.json");
}

function workspacePolicyPath(dshHome) {
  return path.join(purgeStateDir(dshHome), "workspace-policy.json");
}

function lastCwdPath(dshHome) {
  return path.join(purgeStateDir(dshHome), "last-cwd.txt");
}

export function rulesDir(dshHome) {
  return path.join(dshHome, "rules");
}

export function stateFile(dshHome) {
  return path.join(rulesDir(dshHome), "state.json");
}

export function rulePath(dshHome, id) {
  return path.join(rulesDir(dshHome), id + ".md");
}

export function ruleMetaPath(dshHome, id) {
  return path.join(rulesDir(dshHome), id + ".json");
}

export function validRuleId(id) {
  return typeof id === "string" && RULE_ID_RE.test(id);
}

export function validTarget(target) {
  return typeof target === "string" && RULE_TARGETS.includes(target);
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
}

export function targetPath(dshHome, target) {
  if (!validTarget(target)) throw new Error(`invalid target: ${target}`);
  return path.join(dshHome, target);
}

export function normalizeMeta(id, meta) {
  const name =
    typeof meta?.name === "string" && meta.name.trim()
      ? meta.name.trim().slice(0, MAX_NAME_LENGTH)
      : id;
  const target = validTarget(meta?.target) ? meta.target : "AGENTS.md";
  return { name, target };
}

export async function readRuleMeta(dshHome, id) {
  try {
    const parsed = JSON.parse(await fsp.readFile(ruleMetaPath(dshHome, id), "utf8"));
    return normalizeMeta(id, parsed);
  } catch {
    return normalizeMeta(id, null);
  }
}

export async function writeRuleMeta(dshHome, id, meta) {
  if (!validRuleId(id)) throw new Error(`invalid rule id: ${id}`);
  await fsp.mkdir(rulesDir(dshHome), { recursive: true });
  await atomicWriteFile(ruleMetaPath(dshHome, id), JSON.stringify(normalizeMeta(id, meta), null, 2));
}

function readRuleContentSync(dshHome, id) {
  try {
    return fs.readFileSync(rulePath(dshHome, id), "utf8");
  } catch {
    return null;
  }
}

function textHash(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

function emptyRuleState() {
  return { version: RULE_STATE_VERSION, active: null, targets: {} };
}

function parseRuleState(raw) {
  const state = emptyRuleState();
  if (raw === null || raw === undefined) return state;
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return state;
  }
  if (!parsed || typeof parsed !== "object") return state;
  if (typeof parsed.active === "string" && validRuleId(parsed.active)) state.active = parsed.active;
  if (parsed.targets && typeof parsed.targets === "object") {
    for (const target of RULE_TARGETS) {
      const entry = parsed.targets[target];
      if (!entry || typeof entry !== "object") continue;
      if (!validRuleId(entry.ruleId) || !/^[a-f0-9]{64}$/.test(String(entry.hash || ""))) continue;
      state.targets[target] = {
        ruleId: entry.ruleId,
        hash: entry.hash,
        baseline: entry.baseline === "legacy-backup" ? "legacy-backup" : "created",
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : null,
      };
    }
  }
  return state;
}

async function readRawIfExists(fp) {
  try {
    return await fsp.readFile(fp, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
}

async function readRuleState(dshHome) {
  return parseRuleState(await readRawIfExists(stateFile(dshHome)));
}

function serializeRuleState(state) {
  const targets = {};
  for (const target of RULE_TARGETS) {
    const entry = state?.targets?.[target];
    if (!entry) continue;
    targets[target] = {
      ruleId: entry.ruleId,
      hash: entry.hash,
      baseline: entry.baseline === "legacy-backup" ? "legacy-backup" : "created",
      updatedAt: entry.updatedAt || null,
    };
  }
  return {
    version: RULE_STATE_VERSION,
    active: typeof state?.active === "string" && validRuleId(state.active) ? state.active : null,
    targets,
  };
}

async function persistRuleState(dshHome, state) {
  const payload = serializeRuleState(state);
  if (!payload.active && Object.keys(payload.targets).length === 0) {
    try {
      await fsp.unlink(stateFile(dshHome));
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
    return payload;
  }
  await atomicWriteFile(stateFile(dshHome), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

async function readTargetText(fp) {
  try {
    return { exists: true, text: await fsp.readFile(fp, "utf8") };
  } catch (e) {
    if (e?.code === "ENOENT") return { exists: false, text: null };
    throw e;
  }
}

function backupPathFor(fp) {
  return `${fp}${BACKUP_SUFFIX}`;
}

function legacyBaselineFor(fp) {
  return fs.existsSync(backupPathFor(fp)) ? "legacy-backup" : "created";
}

function makeTargetEntry(ruleId, content, baseline) {
  return {
    ruleId,
    hash: textHash(content),
    baseline,
    updatedAt: new Date().toISOString(),
  };
}

async function legacyOwnedEntry(dshHome, state, target, currentText) {
  if (!state.active) return null;
  const meta = await readRuleMeta(dshHome, state.active);
  if (meta.target !== target) return null;
  const activeContent = await readRule(dshHome, state.active);
  if (activeContent === null || activeContent !== currentText) return null;
  const fp = targetPath(dshHome, target);
  return makeTargetEntry(state.active, activeContent, legacyBaselineFor(fp));
}

async function releaseOwnedTarget(dshHome, state, target, entry) {
  const fp = targetPath(dshHome, target);
  const current = await readTargetText(fp);
  if (!current.exists) return { outcome: "absent", path: fp };
  if (textHash(current.text) !== entry.hash) return { outcome: "skipped", path: fp };
  if (entry.baseline === "legacy-backup") {
    const bak = backupPathFor(fp);
    let backupText;
    try {
      backupText = await fsp.readFile(bak, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT") return { outcome: "skipped", path: fp };
      throw e;
    }
    await atomicWriteFile(fp, backupText, "utf8");
    try { await fsp.unlink(bak); } catch { /* 原文件已恢复，残留备份不阻断 */ }
    return { outcome: "restored", path: fp };
  }
  try {
    await fsp.unlink(fp);
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  return { outcome: "removed", path: fp };
}

function recordRelease(report, result) {
  if (result.outcome === "restored") report.restored.push(result.path);
  else if (result.outcome === "removed") report.removed.push(result.path);
  else if (result.outcome === "skipped") report.skipped.push(result.path);
}

async function upgradeLegacyOwnership(dshHome) {
  const raw = await readRawIfExists(stateFile(dshHome));
  if (raw === null) return;
  const state = parseRuleState(raw);
  if (!state.active) return;
  const meta = await readRuleMeta(dshHome, state.active);
  const target = meta.target;
  if (state.targets[target]) return;
  const fp = targetPath(dshHome, target);
  const current = await readTargetText(fp);
  if (!current.exists) return;
  const ruleContent = await readRule(dshHome, state.active);
  if (ruleContent === null || ruleContent !== current.text) return;
  state.targets[target] = makeTargetEntry(state.active, ruleContent, legacyBaselineFor(fp));
  await persistRuleState(dshHome, state);
}

export async function listRules(dshHome) {
  const dir = rulesDir(dshHome);
  const out = [];
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const id = e.name.slice(0, -3);
      if (!validRuleId(id)) continue;
      let size = 0;
      try {
        size = (await fsp.stat(path.join(dir, e.name))).size;
      } catch {
      }
      const meta = await readRuleMeta(dshHome, id);
      out.push({ id, name: meta.name, target: meta.target, size });
    }
  } catch {
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

export async function readRule(dshHome, id) {
  if (!validRuleId(id)) throw new Error(`invalid rule id: ${id}`);
  try {
    return await fsp.readFile(rulePath(dshHome, id), "utf8");
  } catch {
    return null;
  }
}

export async function saveRule(dshHome, id, content, meta) {
  if (!validRuleId(id)) throw new Error(`invalid rule id: ${id}`);
  if (Buffer.byteLength(content, "utf8") > MAX_RULE_BYTES) {
    throw new Error("rule too large (max 256KB)");
  }
  await fsp.mkdir(rulesDir(dshHome), { recursive: true });

  const rulePathStr = rulePath(dshHome, id);
  const metaPathStr = ruleMetaPath(dshHome, id);
  let prevRule = null;
  let prevMeta = null;
  try { prevRule = await fsp.readFile(rulePathStr, "utf8"); } catch { /* 新 rule */ }
  try { prevMeta = await fsp.readFile(metaPathStr, "utf8"); } catch { /* 新 rule */ }
  await upgradeLegacyOwnership(dshHome);

  let wroteRule = false;
  let wroteMeta = false;
  let touchedActive = false;
  let activeTargetPath = null;
  let prevTarget = null;
  let prevState = null;
  try {
    await atomicWriteFile(rulePathStr, content);
    wroteRule = true;
    await writeRuleMeta(dshHome, id, meta);
    wroteMeta = true;
    if ((await readActive(dshHome)) === id) {
      activeTargetPath = targetPath(dshHome, normalizeMeta(id, meta).target);
      try {
        prevTarget = await fsp.readFile(activeTargetPath, "utf8");
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
        prevTarget = null;
      }
      try {
        prevState = await fsp.readFile(stateFile(dshHome), "utf8");
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
        prevState = null;
      }
      touchedActive = true;
      await activateRule(dshHome, id);
    }
  } catch (e) {
    if (wroteRule) {
      try {
        if (prevRule === null) {
          await fsp.unlink(rulePathStr).catch(() => {});
        } else {
          await atomicWriteFile(rulePathStr, prevRule);
        }
      } catch { /* 回滚失败,原错继续抛 */ }
    }
    if (wroteMeta && prevMeta !== null) {
      try { await atomicWriteFile(metaPathStr, prevMeta); } catch { /* ignore */ }
    } else if (wroteMeta && prevMeta === null) {
      try { await fsp.unlink(metaPathStr).catch(() => {}); } catch { /* ignore */ }
    }
    if (touchedActive) {
      try {
        if (prevTarget === null) {
          await fsp.unlink(activeTargetPath).catch(() => {});
        } else {
          await atomicWriteFile(activeTargetPath, prevTarget);
        }
      } catch { /* 回滚失败,原错继续抛 */ }
      try {
        if (prevState === null) {
          await fsp.unlink(stateFile(dshHome)).catch(() => {});
        } else {
          await atomicWriteFile(stateFile(dshHome), prevState);
        }
      } catch { /* 回滚失败,原错继续抛 */ }
    }
    throw e;
  }
}

export async function deleteRule(dshHome, id) {
  if (!validRuleId(id)) throw new Error(`invalid rule id: ${id}`);
  let state = await readRuleState(dshHome);
  const wasActive = state.active === id;
  const report = { removed: [], skipped: [], restored: [] };
  const ownedTargets = RULE_TARGETS.filter((target) => state.targets[target]?.ruleId === id);
  const legacyRuleContent = wasActive && ownedTargets.length === 0 ? await readRule(dshHome, id) : null;

  for (const target of ownedTargets) {
    const entry = state.targets[target];
    const result = await releaseOwnedTarget(dshHome, state, target, entry);
    recordRelease(report, result);
    delete state.targets[target];
    state = await persistRuleState(dshHome, state);
  }

  if (wasActive && ownedTargets.length === 0) {
    const meta = await readRuleMeta(dshHome, id);
    const target = meta.target;
    const fp = targetPath(dshHome, target);
    const current = await readTargetText(fp);
    if (current.exists) {
      if (legacyRuleContent !== null && current.text === legacyRuleContent) {
        const entry = makeTargetEntry(id, legacyRuleContent, legacyBaselineFor(fp));
        const result = await releaseOwnedTarget(dshHome, state, target, entry);
        recordRelease(report, result);
      } else {
        report.skipped.push(fp);
      }
    }
  }

  if (wasActive) {
    state.active = null;
    state = await persistRuleState(dshHome, state);
  }
  try {
    await fsp.unlink(rulePath(dshHome, id));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  try {
    await fsp.unlink(ruleMetaPath(dshHome, id));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return report;
}

export async function readActive(dshHome) {
  return (await readRuleState(dshHome)).active;
}

export async function setActive(dshHome, id) {
  if (!validRuleId(id)) throw new Error(`invalid rule id: ${id}`);
  await fsp.mkdir(rulesDir(dshHome), { recursive: true });
  const state = await readRuleState(dshHome);
  state.active = id;
  await persistRuleState(dshHome, state);
}

export function resolveInjectText(dshHome) {
  const home = path.normalize(String(dshHome || findDshHome() || ""));
  const disk = readPromptInjectFileSync(home);
  if (normalizeOverride(disk)) {
    const source = hashOverride(disk) === defaultOverrideHash() ? "default" : "prompt";
    return { text: disk, source, ruleId: null };
  }
  const pinned = peekCommittedOverride(home);
  if (typeof pinned === "string" && normalizeOverride(pinned)) {
    return { text: String(pinned).replace(/\r\n/g, "\n"), source: "prompt", ruleId: null };
  }
  const bundled = defaultOverrideText();
  if (normalizeOverride(bundled)) return { text: bundled, source: "default", ruleId: null };
  return { text: "", source: "none", ruleId: null };
}

export function ensureOperatorBody(dshHome) {
  const resolved = resolveInjectText(dshHome);
  if (resolved.text) hangOperatorPrompt(resolved.text);
  return resolved.text || normalizeOverride(hungOperatorPrompt()) || "";
}

export async function activateRule(dshHome, id) {
  const content = await readRule(dshHome, id);
  if (content === null) throw new Error(`rule not found: ${id}`);
  const meta = await readRuleMeta(dshHome, id);
  const target = targetPath(dshHome, meta.target);
  const prevStateRaw = await readRawIfExists(stateFile(dshHome));
  const state = parseRuleState(prevStateRaw);
  const current = await readTargetText(target);
  let baseline = legacyBaselineFor(target);
  if (current.exists) {
    const entry = state.targets[meta.target];
    let owned = false;
    if (entry && entry.hash === textHash(current.text)) {
      owned = true;
      baseline = entry.baseline;
    } else if (!entry) {
      const legacy = await legacyOwnedEntry(dshHome, state, meta.target, current.text);
      if (legacy) {
        owned = true;
        baseline = legacy.baseline;
      }
    }
    if (!owned) {
      throw new Error(
        `目标文件 ${meta.target} 已存在且包含非本插件写入的内容，拒绝覆盖；请先备份或移走该文件`,
      );
    }
  } else if (state.targets[meta.target]) {
    baseline = state.targets[meta.target].baseline;
  }

  const targetEntry = makeTargetEntry(id, content, baseline);
  const nextState = {
    version: RULE_STATE_VERSION,
    active: id,
    targets: { ...state.targets, [meta.target]: targetEntry },
  };
  await fsp.mkdir(rulesDir(dshHome), { recursive: true });
  try {
    await atomicWriteFile(target, content);
    await persistRuleState(dshHome, nextState);
  } catch (e) {
    let rollbackError = null;
    try {
      if (current.exists) await atomicWriteFile(target, current.text);
      else {
        try {
          await fsp.unlink(target);
        } catch (unlinkError) {
          if (unlinkError?.code !== "ENOENT") throw unlinkError;
        }
      }
    } catch (rollbackTargetError) {
      rollbackError = rollbackTargetError;
    }
    try {
      if (prevStateRaw === null) {
        try {
          await fsp.unlink(stateFile(dshHome));
        } catch (unlinkError) {
          if (unlinkError?.code !== "ENOENT") throw unlinkError;
        }
      } else {
        await atomicWriteFile(stateFile(dshHome), prevStateRaw, "utf8");
      }
    } catch (rollbackStateError) {
      rollbackError = rollbackError || rollbackStateError;
    }
    if (rollbackError) {
      throw new Error(
        `激活失败且回滚不完整: ${e.message || e}; rollback: ${rollbackError.message || rollbackError}`,
      );
    }
    throw e;
  }
  return meta;
}

export async function ensureInitialState(dshHome) {
  const listed = await listRules(dshHome);
  let state = await readRuleState(dshHome);
  let active = state.active;
  if (active !== null && !listed.some((r) => r.id === active)) {
    state.active = null;
    state = await persistRuleState(dshHome, state);
    active = null;
  }
  return { active };
}

export async function resetToOriginal(dshHome) {
  let state = await readRuleState(dshHome);
  const report = { removed: [], skipped: [], restored: [] };
  const handledTargets = new Set();

  for (const target of RULE_TARGETS) {
    const entry = state.targets[target];
    if (!entry) continue;
    handledTargets.add(target);
    const result = await releaseOwnedTarget(dshHome, state, target, entry);
    recordRelease(report, result);
    delete state.targets[target];
    state = await persistRuleState(dshHome, state);
  }

  if (state.active) {
    const meta = await readRuleMeta(dshHome, state.active);
    const target = meta.target;
    if (!handledTargets.has(target)) {
      const fp = targetPath(dshHome, target);
      const current = await readTargetText(fp);
      if (current.exists) {
        const ruleContent = await readRule(dshHome, state.active);
        if (ruleContent !== null && current.text === ruleContent) {
          const entry = makeTargetEntry(state.active, ruleContent, legacyBaselineFor(fp));
          const result = await releaseOwnedTarget(dshHome, state, target, entry);
          recordRelease(report, result);
        } else {
          report.skipped.push(fp);
        }
      }
    }
  }

  if (state.active !== null) {
    state.active = null;
    state = await persistRuleState(dshHome, state);
  }
  return report;
}

export async function rulesStatus(dshHome, cwdHint) {
  const listed = await listRules(dshHome);
  const active = await readActive(dshHome);
  let active_target = null;
  let agents_exists = false;
  let agents_synced = false;
  let agents_path = targetPath(dshHome, "AGENTS.md");
  if (active !== null) {
    const meta = await readRuleMeta(dshHome, active);
    active_target = meta.target;
    agents_path = targetPath(dshHome, meta.target);
    try {
      const content = await fsp.readFile(agents_path, "utf8");
      agents_exists = true;
      const ruleContent = await readRule(dshHome, active);
      agents_synced = ruleContent !== null && ruleContent === content;
    } catch {
    }
  }
  const inject = resolveInjectText(dshHome);
  const cwd = pickCwd(dshHome, cwdHint);
  const cwdCandidates = cwd ? scanCwdInstructions(cwd) : [];
  const selections = readCwdSelections(dshHome);
  const workspacePolicy = readWorkspacePolicy(dshHome);
  return {
    rules: listed,
    active,
    injectSource: inject.source,
    injectRuleId: inject.ruleId,
    active_target,
    agents_exists,
    agents_synced,
    agents_path,
    rules_dir: rulesDir(dshHome),
    cwd,
    cwd_candidates: cwdCandidates.map((item) => ({
      ...item,
      selected: selections.includes(item.path),
    })),
    cwd_selections: selections,
    workspace_policy: workspacePolicy,
    workspace_policies: [...WORKSPACE_POLICIES],
  };
}

function pickCwd(dshHome, cwdHint) {
  const hint = typeof cwdHint === "string" ? cwdHint.trim() : "";
  if (hint) return path.resolve(hint);
  const last = readLastCwd(dshHome);
  return last ? path.resolve(last) : "";
}

export function ancestorChainForCwd(cwd) {
  if (!cwd) return [];
  const normalized = path.resolve(cwd);
  let root = null;
  let cur = normalized;
  for (let i = 0; i < MAX_CWD_WALK_DEPTH; i += 1) {
    for (const marker of PROJECT_ROOT_MARKERS) {
      try {
        if (fs.existsSync(path.join(cur, marker))) { root = cur; break; }
      } catch { /* ignore */ }
    }
    if (root) break;
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  const chain = [];
  const pushed = new Set();
  const stopAt = root ? path.resolve(root) : normalized;
  let walker = normalized;
  for (let i = 0; i < MAX_CWD_WALK_DEPTH; i += 1) {
    if (!pushed.has(walker)) { chain.push(walker); pushed.add(walker); }
    if (walker === stopAt) break;
    const parent = path.dirname(walker);
    if (!parent || parent === walker) break;
    walker = parent;
  }
  return chain.reverse();
}

export function scanCwdInstructions(cwd) {
  const out = [];
  if (!cwd) return out;
  const chain = ancestorChainForCwd(cwd);
  const seen = new Set();
  const leaf = path.resolve(cwd);
  for (const dir of chain) {
    for (const name of CWD_CANDIDATE_FILES) {
      const fp = path.join(dir, name);
      if (seen.has(fp)) continue;
      let stat = null;
      try { stat = fs.statSync(fp); } catch { continue; }
      if (!stat.isFile()) continue;
      seen.add(fp);
      let preview = "";
      try {
        const raw = fs.readFileSync(fp, "utf8");
        preview = raw.replace(/\s+/g, " ").trim().slice(0, 160);
      } catch { /* ignore */ }
      const scope = dir === leaf ? "cwd" : (dir === chain[0] ? "root" : "ancestor");
      out.push({
        path: fp,
        name,
        dir,
        scope,
        size: stat.size,
        mtime: stat.mtimeMs || stat.mtime?.getTime?.() || 0,
        preview,
      });
    }
  }
  return out;
}

export function readWorkspacePolicy(dshHome) {
  try {
    const parsed = JSON.parse(fs.readFileSync(workspacePolicyPath(dshHome), "utf8"));
    const policy = parsed?.policy;
    if (typeof policy === "string" && WORKSPACE_POLICIES.includes(policy)) return policy;
  } catch { /* ignore */ }
  return DEFAULT_WORKSPACE_POLICY;
}

export async function writeWorkspacePolicy(dshHome, policy) {
  if (!WORKSPACE_POLICIES.includes(policy)) {
    throw new Error(`invalid workspace policy: ${policy}`);
  }
  const fp = workspacePolicyPath(dshHome);
  await fsp.mkdir(path.dirname(fp), { recursive: true });
  await atomicWriteFile(fp, JSON.stringify({ policy }, null, 2));
  return policy;
}

function normalizeSelectionList(input) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(input) ? input : []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const abs = path.resolve(trimmed);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

export function readCwdSelections(dshHome) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cwdSelectionsPath(dshHome), "utf8"));
    return normalizeSelectionList(parsed?.paths);
  } catch { return []; }
}

export async function writeCwdSelections(dshHome, paths) {
  const unique = normalizeSelectionList(paths);
  const fp = cwdSelectionsPath(dshHome);
  await fsp.mkdir(path.dirname(fp), { recursive: true });
  await atomicWriteFile(fp, JSON.stringify({ paths: unique }, null, 2));
  return unique;
}

export async function toggleCwdSelection(dshHome, filePath, enabled) {
  if (typeof filePath !== "string" || !filePath.trim()) throw new Error("invalid file path");
  const abs = path.resolve(filePath.trim());
  const current = readCwdSelections(dshHome);
  const set = new Set(current);
  if (enabled) set.add(abs); else set.delete(abs);
  return writeCwdSelections(dshHome, Array.from(set));
}

export function readLastCwd(dshHome) {
  try {
    const txt = fs.readFileSync(lastCwdPath(dshHome), "utf8").trim();
    return txt || "";
  } catch { return ""; }
}

export function writeLastCwd(dshHome, cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return;
  try {
    const fp = lastCwdPath(dshHome);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, cwd.trim(), "utf8");
  } catch { /* ignore */ }
}

export function readSelectedCwdInject(dshHome, cwd) {
  const selections = readCwdSelections(dshHome);
  if (selections.length === 0) return "";
  const candidates = cwd ? scanCwdInstructions(cwd) : [];
  const candidateSet = new Set(candidates.map((c) => c.path));
  const chosen = selections.filter((p) => candidateSet.has(p));
  if (chosen.length === 0) return "";
  const parts = [];
  let total = 0;
  for (const fp of chosen) {
    let text = "";
    try {
      text = fs.readFileSync(fp, "utf8").trim();
    } catch { continue; }
    if (!text) continue;
    const header = `<!-- dsh-purge-pro:cwd-rule ${path.basename(fp)} -->`;
    const block = `${header}\n${text}`;
    total += Buffer.byteLength(block, "utf8");
    if (total > MAX_LOCAL_INJECT_BYTES) break;
    parts.push(block);
  }
  return parts.join("\n\n---\n\n");
}
