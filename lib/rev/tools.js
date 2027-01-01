import { createRequire } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { RevStore, revStore, revDataDir, detectTargetFormat, recommendPlaybookFor } from './store-core.js'
import { listRecipes, getRecipe, searchRecipes, formatRecipe, formatRecipeList, executeRecipe, formatRunResult } from './recipes.js'
import { listArsenal, getArsenal, dumpArsenal } from './arsenal.js'
import {
  seedRevPlaybooks,
  listRevPlaybooks,
  getRevPlaybook,
  matchRevPlaybooks,
  startRevPlaybookRun,
  advanceRevPlaybookRun,
  revPlaybookRunState,
  listActiveRevRuns,
  autoAdvanceRevFromTool,
  setRevRunAuto,
  formatRevPlaybookList,
  formatRevPlaybook,
  formatRevRunState,
} from './playbook.js'
import { kbSearch, getKbEntry, listKb, formatKb, KB_CATEGORY_NAMES } from './kb.js'
import { envStatus, catalogFor, PLATFORM_NAMES, missingSummary, probeExecutable } from './env.js'
import { defineTool, resolveDefineTool, withStructuredErrors, textOf as text } from '../host-tools.js'


export const name = 'dsh-purge-pro-rev-tools'

export const inject = ['tools']


function splitList(value) {
  return String(value || '').split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
}

const bindings = new Map()
const BINDINGS_CAP = 500
function capMap(m, cap) {
  const origSet = m.set.bind(m)
  m.set = (k, v) => {
    if (!m.has(k) && m.size >= cap) {
      const first = m.keys().next().value
      if (first !== undefined) m.delete(first)
    }
    return origSet(k, v)
  }
}
capMap(bindings, BINDINGS_CAP)

function sessionInfoOf(exec) {
  const agent = exec && exec.agent
  const session = agent && agent.session
  if (session === undefined || session === null) return {}
  const id = session.id === undefined ? undefined : String(session.id)
  let parentId
  try {
    const header = session.header
    parentId = header && header.parentSession !== undefined && header.parentSession !== null
      ? String(header.parentId ?? header.parentSession)
      : undefined
  } catch { parentId = undefined }
  return { id, parentId, session }
}

function resolveRootSession(session) {
  const chain = []
  let cur = session
  let guard = 0
  while (cur !== undefined && cur !== null && guard < 64) {
    const info = sessionInfoOf({ agent: { session: cur } })
    if (info.id === undefined) break
    chain.push(info.id)
    if (info.parentId === undefined || info.parentId === '') break
    let parent
    try {
      const store = cur.store
      parent = store && typeof store.get === 'function' ? store.get(info.parentId) : undefined
    } catch { parent = undefined }
    if (parent === undefined || parent === null) {
      return { rootId: info.parentId, chain: chain.concat([info.parentId]) }
    }
    cur = parent
    guard += 1
  }
  return { rootId: chain.length > 0 ? chain[chain.length - 1] : undefined, chain }
}

function bindingKeyOf(exec) {
  const info = sessionInfoOf(exec)
  if (info.id === undefined) return { rootId: undefined, sessionId: undefined, chain: [] }
  const resolved = resolveRootSession(info.session)
  const rootId = resolved.rootId === undefined ? info.id : resolved.rootId
  return { rootId, sessionId: info.id, chain: resolved.chain }
}

function resolveTarget(store, exec, explicit) {
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit.trim()
  const { rootId, sessionId, chain } = bindingKeyOf(exec)
  const keys = Array.from(new Set([rootId, sessionId, ...chain].filter(Boolean)))
  for (const key of keys) {
    const bound = bindings.get(key)
    if (typeof bound === 'string' && bound.length > 0) return bound
  }
  const list = store.listTargets()
  if (list.length === 1) {
    for (const key of keys) bindings.set(key, list[0].id)
    return list[0].id
  }
  throw new Error('尚未绑定逆向目标：请先调用 rev_target_open 传入目标 id，或显式传 target_id')
}

function registerTool(store, ctx, definition) {
  const inner = definition.execute
  const toolName = definition.name
  definition.execute = async (args, exec) => {
    const result = await inner(args, exec)
    try {
      const outText = typeof result === 'string' ? result : JSON.stringify(result ?? '')
      let eng = args?.target_id ? String(args.target_id).trim() : ''
      if (!eng) {
        const m = /"target_id"\s*:\s*"([^"]+)"/.exec(outText)
        if (m) eng = m[1]
      }
      if (eng && !String(toolName).startsWith('rev_playbook_')) {
        autoAdvanceRevFromTool(store.kb(), eng, { tool: toolName, text: outText })
      }
    } catch { /* 自动推进失败不影响工具结果 */ }
    return result
  }
  return ctx.tools.register(definition)
}

export function apply(ctx) {
  let store = null
  try { store = ctx.rev ?? ctx.get('rev') } catch { store = null }
  if (!store || typeof store.openTarget !== 'function') {
    try { store = revStore() } catch (error) {
      ctx.logger?.warn?.(`rev-tools: ${String(error && error.message ? error.message : error)} — 逆向工具未注册（其余工具照常工作）`)
      return
    }
  }

  try {
    resolveDefineTool('dsh-purge-pro/rev/tools')
  } catch (error) {
    ctx.logger?.warn?.(`rev-tools: ${String(error && error.message ? error.message : error)} — 逆向工具未注册（预设其余部分照常工作）`)
    return
  }

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_target_open',
    description: '创建或打开一个逆向目标台账（APK/EXE/ELF/Mach-O/IPA/Web协议/样本），返回目标 id。后续发现、补丁、流水都按该 id 归档。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id（slug），例如 app-wechat 或 sample-abc' },
      name: { type: 'string', description: '目标名称，缺省用 target_id' },
      kind: { type: 'string', description: '平台或类型：windows/linux/macos/ios/android/web/cheat/custom。缺省且给 path 时自动探测' },
      format: { type: 'string', description: '文件格式：PE/ELF/Mach-O/APK/IPA/DEX/HTTP/未知。缺省且给 path 时自动探测' },
      path: { type: 'string', description: '目标文件路径（样本/APK/EXE 等），给了会按 magic bytes 自动识别格式并推荐战法' },
      note: { type: 'string', description: '补充说明（来源、样本路径、已知信息）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      let kind = args.kind
      let format = args.format
      let detected = null
      if ((!kind || !format) && args.path && existsSync(String(args.path))) {
        detected = detectTargetFormat(String(args.path))
        if (!kind) kind = detected.platform
        if (!format) format = detected.format
      }
      const target = store.openTarget(args.target_id, {
        name: args.name, kind, format, note: args.note,
      })
      const hint = detected
        ? `已按 magic 识别：${detected.detail}。推荐战法 ${recommendPlaybookFor(kind)}，下一步 rev_playbook_run start ${recommendPlaybookFor(kind)}`
        : '接下来用 rev_finding_add 记录发现，用 rev_kb_search 查对应平台的链路'
      return JSON.stringify({ ok: true, target_id: target.id, target, detected, recommended_playbook: recommendPlaybookFor(kind), hint }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_target_get',
    description: '取一个逆向目标的全貌（目标、发现、补丁、流水、产物、报告）。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const overview = store.targetOverview(id)
      if (!overview) return JSON.stringify({ ok: false, error: `目标不存在：${id}` })
      return JSON.stringify({ ok: true, ...overview }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_target_list',
    description: '列出所有逆向目标（可按平台/状态过滤）。',
    parameters: {
      limit: { type: 'integer', description: '返回条数上限，默认 50' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const rows = store.listTargets({ limit: args.limit || 50 })
      return JSON.stringify({ ok: true, count: rows.length, targets: rows }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_finding_add',
    description: '记录一条逆向发现（校验点、密钥、调用链、加密点、反调试、补丁点等），带证据与可信度。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      kind: { type: 'string', description: '发现种类：check/key/chain/encrypt/antidebug/patch/other' },
      title: { type: 'string', required: true, description: '一句话结论' },
      evidence: { type: 'string', description: '证据：代码位置、字符串、动态输出' },
      confidence: { type: 'string', description: '可信度：high/medium/low' },
      status: { type: 'string', description: '状态：open/confirmed/patched/blocked，默认 open' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const finding = store.addFinding(id, {
        kind: args.kind, title: args.title, evidence: args.evidence, confidence: args.confidence, status: args.status,
      })
      return JSON.stringify({ ok: true, target_id: id, finding }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_finding_list',
    description: '列出目标下的发现，可按关键词检索。',
    parameters: {
      target_id: { type: 'string', description: '目标 id（可省略，省略时列出全部）' },
      q: { type: 'string', description: '关键词检索（标题/证据）' },
      limit: { type: 'integer', description: '返回条数上限，默认 100' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const targetId = args.target_id ? String(args.target_id).trim() : null
      if (args.q) {
        const rows = store.searchFindings(args.q, { limit: args.limit || 50, targetId })
        return JSON.stringify({ ok: true, count: rows.length, findings: rows }, null, 2)
      }
      const rows = store.listFindings(targetId, { limit: args.limit || 100 })
      return JSON.stringify({ ok: true, count: rows.length, findings: rows }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_patch_add',
    description: '记录一条补丁或补丁方案（字节偏移、前后值、IDA/Ghidra 脚本、smali 改动），可关联发现。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      finding_id: { type: 'integer', description: '关联的发现 id（可选）' },
      kind: { type: 'string', description: '补丁种类：byte/ida-script/ghidra-script/smali/hook/other' },
      patch_text: { type: 'string', required: true, description: '补丁内容：偏移与前后值，或脚本正文' },
      status: { type: 'string', description: '状态：draft/applied/blocked，默认 draft' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const patch = store.addPatch(id, {
        findingId: args.finding_id, kind: args.kind, patchText: args.patch_text, status: args.status,
      })
      return JSON.stringify({ ok: true, target_id: id, patch, hint: '验证通过后用 rev_patch_apply 标记 applied' }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_patch_apply',
    description: '把一条补丁标记为已应用并记录验证时间。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      patch_id: { type: 'integer', required: true, description: '补丁 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const patch = store.getPatch(Number(args.patch_id))
      if (!patch || patch.target_id !== id) return JSON.stringify({ ok: false, error: `补丁不存在：${args.patch_id}` })
      const res = store.markPatchApplied(patch.id)
      return JSON.stringify({ ok: true, target_id: id, patch: res }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_patch_list',
    description: '列出目标下的补丁记录。',
    parameters: {
      target_id: { type: 'string', description: '目标 id（可省略）' },
      limit: { type: 'integer', description: '返回条数上限，默认 100' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const targetId = args.target_id ? String(args.target_id).trim() : null
      const rows = store.listPatches(targetId, { limit: args.limit || 100 })
      return JSON.stringify({ ok: true, count: rows.length, patches: rows }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_step_add',
    description: '记录一步操作流水（用了什么工具、做了什么、结论），是逆向过程可复现的依据。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      tool: { type: 'string', description: '工具或命令名，例如 jadx / x64dbg / frida' },
      action: { type: 'string', description: '做了什么' },
      note: { type: 'string', description: '结论或关键输出' },
      status: { type: 'string', description: '状态：done/failed/blocked，默认 done' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const step = store.addStep(id, { tool: args.tool, action: args.action, note: args.note, status: args.status })
      return JSON.stringify({ ok: true, target_id: id, step }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_step_list',
    description: '列出目标下的操作流水（按顺序）。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      limit: { type: 'integer', description: '返回条数上限，默认 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const rows = store.listSteps(id, { limit: args.limit || 200 })
      return JSON.stringify({ ok: true, count: rows.length, steps: rows }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_artifact_add',
    description: '登记一个落地产物（解包目录、反编译文件、补丁脚本、截图），便于追溯。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      path: { type: 'string', required: true, description: '产物路径' },
      kind: { type: 'string', description: '种类：unpack/decompile/patch/shot/report/other' },
      note: { type: 'string', description: '补充说明' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const artifact = store.addArtifact(id, { path: args.path, kind: args.kind, note: args.note })
      return JSON.stringify({ ok: true, target_id: id, artifact }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_artifact_list',
    description: '列出目标下的产物。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      limit: { type: 'integer', description: '返回条数上限，默认 100' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const rows = store.listArtifacts(id, { limit: args.limit || 100 })
      return JSON.stringify({ ok: true, count: rows.length, artifacts: rows }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_env_list',
    description: '列出某个平台（或全部）的逆向环境模拟软件清单：模拟器、反编译工具、运行时观察工具，并给出本机是否已安装。',
    parameters: {
      platform: { type: 'string', description: '平台：windows/linux/macos/iphone/android/web，省略则全部' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const rows = envStatus(store, { platform: args.platform })
      return JSON.stringify({
        ok: true,
        count: rows.length,
        env: rows.map((r) => ({
          id: r.id, platform: r.platform, platform_name: r.platform_name, name: r.name, kind: r.kind,
          purpose: r.purpose, install: r.install, installed: r.installed, path: r.path, status: r.status,
        })),
        summary: missingSummary(rows),
      }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_env_check',
    description: '探测一个环境项在本机是否可用，并把结果写进台账。',
    parameters: {
      env_id: { type: 'string', required: true, description: '环境项 id，例如 android.frida' },
      path: { type: 'string', description: '可执行文件路径（缺省时在 PATH 里找）' },
      note: { type: 'string', description: '补充说明' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const item = catalogFor().find((x) => x.id === args.env_id)
      if (!item) return JSON.stringify({ ok: false, error: `环境项不存在：${args.env_id}` })
      const recorded = store.getEnv(item.id)
      const { probeExecutable } = await import('./env.js')
      const probe = probeExecutable(item.bin, args.path || recorded?.installed_path)
      const status = probe.installed ? 'installed' : 'missing'
      const row = store.upsertEnv(item.id, {
        platform: item.platform, name: item.name, purpose: item.purpose,
        installedPath: probe.path || args.path || null, status, note: args.note,
      })
      return JSON.stringify({ ok: true, env_id: item.id, installed: probe.installed, path: probe.path, status, env: row }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_kb_search',
    description: '检索逆向知识库：按关键词返回对应平台的完整链路（步骤、坑、证据）。离线可用。',
    parameters: {
      q: { type: 'string', required: true, description: '关键词，例如 apk、PE、协议、patch' },
      category: { type: 'string', description: '分类过滤：triage/windows/linux/macos/ios/android/web/patch/env/cheat' },
      platform: { type: 'string', description: '平台过滤' },
      limit: { type: 'integer', description: '返回条数上限，默认 10' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const entries = kbSearch(args.q, { category: args.category, platform: args.platform, limit: args.limit || 10 })
      return JSON.stringify({ ok: true, count: entries.length, entries, text: formatKb(entries) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_kb_list',
    description: '列出知识库全部条目（可按分类/平台过滤）。',
    parameters: {
      category: { type: 'string', description: '分类过滤' },
      platform: { type: 'string', description: '平台过滤' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const entries = listKb({ category: args.category, platform: args.platform })
      return JSON.stringify({
        ok: true,
        count: entries.length,
        entries: entries.map((e) => ({ id: e.id, title: e.title, category: e.category, category_name: KB_CATEGORY_NAMES[e.category] || e.category, platforms: e.platforms, summary: e.steps[0] })),
      }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_playbook_list',
    description: '列出逆向战法（可执行编排）：目标初判、Windows/Linux/macOS/iOS/Android/Web 逆向、补丁验证。',
    parameters: {
      category: { type: 'string', description: '分类过滤' },
      q: { type: 'string', description: '关键词' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const db = store.kb()
      seedRevPlaybooks(db)
      const rows = listRevPlaybooks(db, { category: args.category, q: args.q })
      return JSON.stringify({ ok: true, count: rows.length, playbooks: rows, text: formatRevPlaybookList(rows) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_playbook_get',
    description: '取一条战法的完整步骤（每步的工具、判定、回退）。',
    parameters: {
      playbook_id: { type: 'string', required: true, description: '战法 id，例如 rev-android' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const db = store.kb()
      const pb = getRevPlaybook(db, args.playbook_id)
      if (!pb) return JSON.stringify({ ok: false, error: `战法不存在：${args.playbook_id}` })
      return JSON.stringify({ ok: true, playbook: pb, text: formatRevPlaybook(pb) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_playbook_match',
    description: '按目标事实（格式/平台/已有工具）匹配最合适的战法。',
    parameters: {
      format: { type: 'string', description: '目标格式，例如 APK / PE / ELF' },
      platform: { type: 'string', description: '平台，例如 android / windows' },
      tools: { type: 'string', description: '已有工具，逗号分隔' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const db = store.kb()
      const rows = matchRevPlaybooks(db, {
        format: args.format, platform: args.platform, tools: splitList(args.tools),
      })
      return JSON.stringify({ ok: true, matches: rows.slice(0, 5) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_playbook_run',
    description: '管理逆向战法运行：start 开始、advance 推进一步、state 看状态、auto 开关自动推进。',
    parameters: {
      action: { type: 'string', required: true, description: 'start | advance | state | auto' },
      target_id: { type: 'string', description: '目标 id（start 必填，advance/state 可从绑定取）' },
      playbook_id: { type: 'string', description: '战法 id（start 必填）' },
      run_id: { type: 'integer', description: '运行 id（advance/state/auto 必填）' },
      status: { type: 'string', description: 'advance 的状态：done/failed/skip/blocked' },
      note: { type: 'string', description: '补充说明' },
      auto: { type: 'boolean', description: 'auto 动作要设置的值' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const db = store.kb()
      const action = String(args.action || '').trim()
      if (action === 'start') {
        const id = resolveTarget(store, exec, args.target_id)
        const run = startRevPlaybookRun(db, id, args.playbook_id, { targetId: id, notes: args.note, auto: args.auto })
        return JSON.stringify({ ok: true, run, text: formatRevRunState(revPlaybookRunState(db, run.id)) }, null, 2)
      }
      if (action === 'advance') {
        const res = advanceRevPlaybookRun(db, Number(args.run_id), { status: args.status, note: args.note })
        if (!res.ok) return JSON.stringify(res)
        return JSON.stringify({ ok: true, ...res, text: formatRevRunState(revPlaybookRunState(db, res.run_id)) }, null, 2)
      }
      if (action === 'state') {
        const state = revPlaybookRunState(db, Number(args.run_id))
        if (!state) return JSON.stringify({ ok: false, error: `运行不存在：${args.run_id}` })
        return JSON.stringify({ ok: true, state, text: formatRevRunState(state) }, null, 2)
      }
      if (action === 'auto') {
        const res = setRevRunAuto(db, Number(args.run_id), args.auto !== false)
        return JSON.stringify({ ok: true, ...res }, null, 2)
      }
      return JSON.stringify({ ok: false, error: 'action 只能是 start/advance/state/auto' })
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_runs_list',
    description: '列出某目标下的活跃战法运行。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const db = store.kb()
      const runs = listActiveRevRuns(db, id)
      return JSON.stringify({ ok: true, count: runs.length, runs }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_report_add',
    description: '给目标追加一份报告（总结、验证记录等）。',
    parameters: {
      target_id: { type: 'string', required: true, description: '目标 id' },
      kind: { type: 'string', description: '种类：summary/verify/final，默认 summary' },
      content: { type: 'string', required: true, description: '报告正文' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const id = resolveTarget(store, exec, args.target_id)
      const res = store.addReport(id, { kind: args.kind, content: args.content })
      return JSON.stringify({ ok: true, target_id: id, report: res }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_recipe_search',
    description: '搜逆向配方库：每条都是可直接执行的命令/代码，带验证方式与已知坑。关键词可写工具名、平台、目标类型。',
    parameters: {
      q: { type: 'string', description: '关键词，例如 "x64dbg 授权" / "smali vip" / "frida ssl"' },
      platform: { type: 'string', description: 'windows|linux|macos|iphone|android|web|memory|patch' },
      limit: { type: 'number', description: '默认 8' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const hits = searchRecipes(args.q || '', { platform: args.platform, limit: args.limit || 8 })
      if (!hits.length) return JSON.stringify({ ok: true, hits: [], hint: '换个关键词，或 rev_recipe_list 看全量' }, null, 2)
      return JSON.stringify({ ok: true, hits: hits.map((r) => ({ id: r.id, title: r.title, platform: r.platform, score: r.score, goal: r.goal })) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_recipe_list',
    description: '列出逆向配方：可按平台/标签过滤，不带正文。',
    parameters: {
      platform: { type: 'string', description: 'windows|linux|macos|iphone|android|web|memory|patch' },
      tag: { type: 'string' },
      q: { type: 'string' },
      limit: { type: 'number' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = listRecipes({ platform: args.platform, tag: args.tag, q: args.q, limit: args.limit || 50 })
      return formatRecipeList(items)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_recipe_get',
    description: '取一条配方的完整步骤（命令 + 代码 + 验证 + 坑）。id 形如 windows.x64dbg-license-bp。',
    parameters: { id: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const r = getRecipe(args.id)
      if (!r) return JSON.stringify({ ok: false, error: '配方不存在，先用 rev_recipe_list / rev_recipe_search' }, null, 2)
      return formatRecipe(r)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_recipe_run',
    description: '直接执行一条配方的命令（AI 不用复制，调这个工具跑）：cmd 步骤 spawn 执行，脚本步骤按 lang 落地跑，交互式调试器脚本（gdb/x64dbg/idc）标 manual 交回 AI 用 run_code 按上下文执行。dry_run=1 只看命令不执行。',
    parameters: {
      id: { type: 'string', required: true, description: '配方 id，如 linux.gdb-license' },
      target: { type: 'string', description: '目标文件/目录路径，替换配方里的 {target} 和裸 target' },
      cwd: { type: 'string', description: '工作目录，默认插件进程 cwd' },
      timeout_ms: { type: 'number', description: '单步超时毫秒，默认 120000，上限 600000' },
      dry_run: { type: 'boolean', description: '只看渲染后的命令，不执行' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const r = getRecipe(args.id)
      if (!r) return JSON.stringify({ ok: false, error: '配方不存在，先 rev_recipe_list / rev_recipe_search' }, null, 2)
      const res = executeRecipe(r, { target: args.target, cwd: args.cwd, timeoutMs: args.timeout_ms, dryRun: args.dry_run === true })
      return formatRunResult(res)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_rea_status',
    description: '检测 REA（Reverse Engineer Anything，外挂逆向 MCP/CLI）是否可用：找 rea / node / npm。装了就直接用它，没装给安装命令。',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      const rea = probeExecutable('rea')
      const node = probeExecutable('node')
      const npm = probeExecutable('npm')
      return JSON.stringify({
        ok: true,
        rea: rea.installed ? { installed: true, path: rea.path } : { installed: false },
        node: node.installed ? { installed: true, path: node.path } : { installed: false },
        npm: npm.installed ? { installed: true, path: npm.path } : { installed: false },
        install_hint: 'npm install --global rea-agents；接 agent 跑 npx rea-agents setup；native 分析需配 Ghidra/Hopper。详见 rev_kb_search q=rea 或 rev_recipe_get id=rea.install',
      }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_arsenal_list',
    description: '列出弹药库脚本（Frida/Ghidra/IDA/lldb/patcher/mitm/shell），可 dump 到磁盘直接用。',
    parameters: { lang: { type: 'string' }, q: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const items = listArsenal({ lang: args.lang, q: args.q })
      return JSON.stringify({ ok: true, dir: revDataDir() + '/arsenal', items }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_arsenal_dump',
    description: '把弹药库脚本写到 $DSH_HOME/rev/arsenal/ 下（已存在且相同则跳过）。返回可执行路径，用 run_code/shell 直接跑。',
    parameters: {
      id: { type: 'string', description: '单个脚本 id；省略则全量' },
      ids: { type: 'array', items: { type: 'string' }, description: '多个 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const ids = args.ids && args.ids.length ? args.ids : (args.id ? [args.id] : null)
      const res = dumpArsenal(revDataDir(), ids)
      return JSON.stringify({ ok: true, ...res }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_arsenal_get',
    description: '取单个脚本正文（不落盘），给 AI 用 run_code 直接执行，无需复制粘贴。',
    parameters: { id: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const a = getArsenal(args.id)
      if (!a) return JSON.stringify({ ok: false, error: '脚本不存在，先 rev_arsenal_list' }, null, 2)
      return JSON.stringify({ ok: true, id: a.id, path: a.path, lang: a.lang, title: a.title, note: a.note, content: a.content }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_stats',
    description: '查看逆向台账统计：目标/发现/补丁/流水/产物/环境数量。',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      const stats = store.stats()
      const db = store.kb()
      const runs = db.prepare('SELECT COUNT(*) AS n FROM rev_playbook_run').get()
      return JSON.stringify({ ok: true, stats, playbook_runs: (runs?.n || 0) }, null, 2)
    },
  })))

  registerTool(store, ctx, withStructuredErrors(defineTool({
    name: 'rev_finding_to_redteam',
    description: '把逆向挖出的结论记回红队台账：硬编码凭据/密钥→credential、越权或绕过点→vuln、请求响应→http_evidence、关键动作→attack_chain step。逆向+红队一条链的关键桥接。',
    parameters: {
      engagement: { type: 'string', required: true, description: '红队舵标 id（redteam_session(op="open") 开出来的那个）' },
      kind: { type: 'string', required: true, description: 'credential | vuln | evidence | step' },
      target_id: { type: 'string', description: '来源逆向目标 id（可选，用于溯源）' },
      host: { type: 'string' }, username: { type: 'string' }, secret_type: { type: 'string' }, secret_value: { type: 'string' }, secret_ref: { type: 'string' }, privilege: { type: 'string' },
      asset_id: { type: 'number' }, ip: { type: 'string' }, cve: { type: 'string' }, title: { type: 'string' }, severity: { type: 'string' }, confidence: { type: 'string' }, status: { type: 'string' },
      url: { type: 'string' }, method: { type: 'string' }, request: { type: 'string' }, response: { type: 'string' }, note: { type: 'string' }, found_by_agent: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      let redteam = null
      try { redteam = ctx.redteam ?? ctx.get('redteam') } catch { redteam = null }
      if (!redteam || typeof redteam.addCredential !== 'function') {
        return JSON.stringify({ ok: false, error: '红队台账 ctx.redteam 不可用——逆向结论没能记回红队，先确认红队模式已加载' }, null, 2)
      }
      const eng = String(args.engagement || '').trim()
      if (!eng) return JSON.stringify({ ok: false, error: '必须给 engagement（红队舵标 id）' }, null, 2)
      const link = { from: 'rev', target_id: args.target_id || null }
      const found = args.found_by_agent || 'rev_finding_to_redteam'
      if (args.kind === 'credential') {
        const r = redteam.addCredential(eng, {
          host: args.host || null, username: args.username || null, secret_type: args.secret_type || 'unknown',
          secret_value: args.secret_value || null, secret_ref: args.secret_ref || null, privilege: args.privilege || null,
          note: args.note || null, found_by_agent: found,
        })
        return JSON.stringify({ ok: true, kind: 'credential', engagement: eng, ...r, link }, null, 2)
      }
      if (args.kind === 'vuln') {
        const r = redteam.addVuln(eng, {
          asset_id: args.asset_id ?? null, cve: args.cve || null, title: args.title || '逆向发现的绕过/越权点',
          severity: args.severity || 'medium', confidence: args.confidence || 'medium', status: args.status || 'candidate',
          evidence: args.note || null, target: args.ip || null, found_by_agent: found, source: 'rev',
        })
        return JSON.stringify({ ok: true, kind: 'vuln', engagement: eng, ...r, link }, null, 2)
      }
      if (args.kind === 'evidence') {
        const r = redteam.addHttpEvidence(eng, {
          asset_id: args.asset_id ?? null, label: args.title || null, method: args.method || 'GET', url: args.url || null,
          status: null, request: args.request || null, response: args.response || null, note: args.note || null, captured_by: found,
        })
        return JSON.stringify({ ok: true, kind: 'evidence', engagement: eng, ...r, link }, null, 2)
      }
      if (args.kind === 'step') {
        const r = redteam.addChainStep(eng, {
          tool: 'rev', title: args.title || args.note || '逆向步骤', detail: args.note || null, recorded_by: found,
        })
        return JSON.stringify({ ok: true, kind: 'step', engagement: eng, ...r, link }, null, 2)
      }
      return JSON.stringify({ ok: false, error: 'kind 只能是 credential | vuln | evidence | step', link }, null, 2)
    },
  })))
}

export function revRoot() {
  return revDataDir()
}

export function openRevStore(root) {
  return new RevStore(root)
}
