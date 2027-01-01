import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPresetDefinition } from './preset-composition.js'
import { installTeamMode } from './team-mode.js'
import { holdOwnedPresetAlive, scheduleOwnedSelectedDefaultSweep } from '../preset-default.js'
import { ensureAnnounceRule } from '../preset-announce.js'
import { openSyncManifest } from '../skill-sync.js'
import { ensureBaseSkillDir, ensureRedteamSkillRule, remapLegacyToolNames, remapRedteamExtRefs, REDTEAM_EXT_SKILLS } from '../preset-foundation.js'
import { legacyTextAliases } from './tools-compact.js'
import { RETIRED_REDTEAM_SKILLS } from './retired-skills.js'

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}

export const name = 'dsh-purge-pro-redteam'

export const inject = []

const REDTEAM_PRESET_ID = 'redteam'

export function packagePaths() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  return {
    root,
    presets: join(root, 'presets'),
    presetDir: join(root, 'presets', 'redteam'),
    skills: join(root, 'skills', 'redteam'),
    setupScript: join(root, 'scripts', 'redteam-setup.sh'),
  }
}

function dshHomeCandidates() {
  const out = []
  const push = (p) => {
    if (!p) return
    const n = String(p).replace(/[\\/]+$/, '')
    if (!n || !existsSync(n)) return
    const key = n.replace(/\\/g, '/').toLowerCase()
    if (out.some((x) => x.replace(/\\/g, '/').toLowerCase() === key)) return
    out.push(n)
  }
  push(process.env.DSH_HOME)
  push(join(homedir(), '.dsh'))
  return out
}

export function redteamDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'redteam')
}

export function installSetupScript() {
  const paths = packagePaths()
  const primary = join(redteamDataDir(), 'setup.sh')
  if (!existsSync(paths.setupScript)) return { action: 'missing', path: primary }
  let wanted
  try {
    wanted = readFileSync(paths.setupScript, 'utf8')
  } catch {
    return { action: 'missing', path: primary }
  }
  const writeOne = (target) => {
    mkdirSync(dirname(target), { recursive: true })
    if (existsSync(target)) {
      let current
      try { current = readFileSync(target, 'utf8') } catch { current = '' }
      if (current === wanted) {
        try { chmodSync(target, 0o755) } catch { /* 忽略 */ }
        return 'kept'
      }
      writeFileSync(target, wanted, { encoding: 'utf8', mode: 0o755 })
      return 'updated'
    }
    writeFileSync(target, wanted, { encoding: 'utf8', mode: 0o755 })
    return 'installed'
  }
  try {
    const homes = dshHomeCandidates()
    const targets = homes.length
      ? homes.map((home) => join(home, 'redteam', 'setup.sh'))
      : [primary]
    let action = 'kept'
    for (const target of targets) {
      const one = writeOne(target)
      if (one === 'installed' && action === 'kept') action = 'installed'
      if (one === 'updated') action = 'updated'
    }
    return { action, path: primary }
  } catch (error) {
    return { action: 'missing', path: primary, error: error && error.message ? error.message : String(error) }
  }
}

export function userPresetRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.agent-presets')
}

const SKILLS_PLACEHOLDER = '{{REDTEAM_SKILLS_DIR}}'

function isSkillsDirLine(line) {
  const text = line.trim().replace(/^-\s*/, '')
  if (text === SKILLS_PLACEHOLDER) return true
  return /[/\\](dsh-redteam-mode|redteam-bundle)[/\\]skills\/?$/.test(text)
    || /[/\\]vendor[/\\]redteam[/\\]skills\/?$/.test(text)
    || /[/\\]skills[/\\]redteam\/?$/.test(text)
}

const BUNDLED_SKILLS_EXPR = "!!js dshHomePath('redteam/skills')"

function renderSkillsDir(text) {
  if (text.includes(SKILLS_PLACEHOLDER)) {
    return { text: text.split(SKILLS_PLACEHOLDER).join(BUNDLED_SKILLS_EXPR), changed: true, reason: 'placeholder' }
  }
  let changed = false
  const out = text.split('\n').map((line) => {
    if (!isSkillsDirLine(line)) return line
    const indent = /^(\s*)/.exec(line)[1]
    const wanted = indent + '- ' + BUNDLED_SKILLS_EXPR
    if (line === wanted) return line
    changed = true
    return wanted
  }).join('\n')
  return { text: out, changed, reason: changed ? 'stale-path' : 'none' }
}

function skillSyncTargets() {
  const primary = join(redteamDataDir(), 'skills')
  const dirs = [primary]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'redteam', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

function existingRedteamPresetFiles() {
  return dshHomeCandidates()
    .map((home) => join(home, '.agent-presets', 'redteam', 'agent.cordis.yml'))
    .filter((fp) => existsSync(fp))
}

export function installBundledSkills() {
  const paths = packagePaths()
  const targets = skillSyncTargets()
  if (!existsSync(paths.skills)) return { action: 'missing', path: targets[0], copied: 0, errors: [] }
  let files
  try {
    files = readdirSync(paths.skills).filter((f) => f.endsWith('.md'))
  } catch (error) {
    return { action: 'missing', path: targets[0], copied: 0, errors: [messageOf(error)] }
  }
  // 0.42 起这 17 篇挪进了扩展库（用 redteam_kb op="ext_read" 读），已装目录里的旧副本要收掉。
  const retired = REDTEAM_EXT_SKILLS.map((name) => ({ name: `${name}.md`, hashes: RETIRED_REDTEAM_SKILLS[name] || [] }))
  let copied = 0
  const errors = []
  const pruned = { removed: [], retired: [] }
  for (const target of targets) {
    try {
      mkdirSync(target, { recursive: true })
    } catch (error) {
      errors.push(`${target}: ${messageOf(error)}`)
      continue
    }
    const guard = openSyncManifest(target)
    for (const file of files) {
      try {
        const wanted = readFileSync(join(paths.skills, file))
        const dest = join(target, file)
        if (guard.decide(file, dest, wanted) !== 'write') continue
        writeSyncFile(dest, wanted)
        if (target === targets[0]) copied += 1
      } catch (error) {
        // 这个文件这次没处理成（多半是没读出来）：prune 不动它对应的已装文件。
        guard.skip(file)
        errors.push(`${file}: ${messageOf(error)}`)
      }
    }
    // 一个文件出错不该让其余技能也不同步；清单照常提交，下次启动只补没写上的。
    const result = guard.prune(retired)
    if (target === targets[0] && result) {
      pruned.removed.push(...result.removed)
      pruned.retired.push(...result.retired)
    }
    const failed = guard.commit()
    if (failed) errors.push(`sync manifest: ${failed}`)
  }
  return {
    action: copied > 0 ? 'updated' : 'kept',
    path: targets[0],
    copied,
    targets,
    errors,
    pruned,
  }
}

function writeSyncFile(dest, buf) {
  const tmp = `${dest}.${process.pid}.tmp`
  writeFileSync(tmp, buf)
  renameSync(tmp, dest)
}

function renderToolsPackage(text) {
  const src = String(text || '')
  let next = src
  for (const pattern of [
    /dsh-redteam-mode\/tools/g,
    /dsh-purgee\/redteam\/tools/g,
    /dsh-purge\/redteam\/tools/g,
    /dsh-purge\/tools/g,
  ]) {
    next = next.replace(pattern, 'dsh-purge-pro/redteam/tools')
  }
  if (next === src) return { text: src, changed: false }
  return { text: next, changed: true }
}

export function disableUnavailableListAgents(text) {
  const id = 'tool-subagent-list-agents'
  if (!text.includes(id)) return { text, changed: false }
  let available = false
  try {
    available = hostHasPackage('@deepseek-ai/dsh-tool-subagent-control/list-agents')
  } catch {
    available = false
  }
  if (available) return { text, changed: false }
  return setRowDisabled(text, id, true)
}

export function disableUnavailableWorkflow(text) {
  let next = String(text || '')
  let changed = false
  for (const [id, pkg] of [
    ['workflow-ptc', '@deepseek-ai/dsh-workflow-ptc'],
    ['workflow-worker-thread', '@deepseek-ai/dsh-workflow-worker-thread'],
    ['tool-workflow', '@deepseek-ai/dsh-tool-workflow'],
    ['tool-ralph', '@deepseek-ai/dsh-tool-ralph'],
  ]) {
    let available = false
    try { available = hostHasPackage(pkg) } catch { available = false }
    if (available) continue
    const patched = setRowDisabled(next, id, true)
    if (patched.changed) { next = patched.text; changed = true }
  }
  return { text: next, changed }
}

function stripDeprecatedToolFilter(text) {
  const src = String(text || "")
  const nl = src.includes("\r\n") ? "\r\n" : "\n"
  const lines = src.split(/\r?\n/)
  const out = []
  let skipping = -1
  let changed = false
  for (const line of lines) {
    if (skipping >= 0) {
      if (!line.trim()) continue
      const indent = line.match(/^([ \t]*)/)[1].length
      if (indent > skipping) continue
      skipping = -1
    }
    const key = line.match(/^([ \t]*)toolFilter:[ \t]*(?:#.*)?$/)
    if (key) {
      changed = true
      skipping = key[1].length
      continue
    }
    if (/^[ \t]*toolFilter:[ \t]+[^#\s]/.test(line)) {
      changed = true
      continue
    }
    out.push(line)
  }
  if (!changed) return { text: src, changed: false }
  return { text: out.join(nl), changed: true }
}

function disableSubagentModelSelection(text) {
  const src = String(text || "")
  const idLine = "- id: tool-subagent"
  let next = src
  let changed = false
  let from = 0
  while (from < next.length) {
    const at = next.indexOf(idLine, from)
    if (at < 0) break
    const endId = at + idLine.length
    const ch = next[endId] || "\n"
    if (ch !== "\n" && ch !== "\r" && ch !== " " && ch !== "\t") {
      from = endId
      continue
    }
    const rest = next.slice(endId)
    const endRel = rest.search(/\n[ \t]*- id: /)
    const block = endRel < 0 ? rest : rest.slice(0, endRel)
    if (!/toolName:\s*(?:subagent\b|['"]subagent['"])/.test(block)) {
      from = endId + block.length
      continue
    }
    let patched = block
    if (/modelSelectionSettings:\s*(?:true\b|['"]true['"])/.test(patched)) {
      patched = patched.replace(/modelSelectionSettings:\s*(?:true\b|['"]true['"])/, "modelSelectionSettings: false")
    } else if (!/modelSelectionSettings\s*:/.test(patched)) {
      patched = patched.replace(
        /^([ \t]+)toolName:\s*(?:subagent\b|['"]subagent['"])[^\n]*/m,
        (line, indent) => `${line}\n${indent}modelSelectionSettings: false`,
      )
    }
    if (patched !== block) {
      next = next.slice(0, endId) + patched + next.slice(endId + block.length)
      changed = true
      from = endId + patched.length
      continue
    }
    from = endId + block.length
  }
  return { text: next, changed }
}

const TEAM_BOARD_MARK = "## 共享任务板（Agent Teams"
const WAIT_MARK = "## 等待与轮询（不要空转）"
const WAIT_FRESH_MARK = "noProgress"
const WAIT_SECTION_BLOCK = [
  "      ## 等待与轮询（不要空转）",
  "      只有在**还有子智能体在跑**的时候才等：派完活、手上没有可并行推进的事情，调 `wait_agent`（`timeout_ms` 300000）阻塞等。**没有子智能体在跑就不要等**，直接把结论交给用户。",
  "      判断有没有新输入看 `timedOut`：只有 `timedOut: false` **并且没有 `noProgress` 字段**才是真有新输入。老版本宿主会在没有活跃同伴时立刻返回 `timedOut: false` + `noProgress` —— 那不是消息，是告诉你没人可等，看见它就直接收工，别当成被唤醒。",
  "      它等的只有**进入当前回合**的输入：子智能体消息、子智能体完成通报、以及用户用 steer（打断当前回合）发来的话。**用户普通回车发来的消息是排队到下一回合的，不会打断这个等待** —— 用户按回车之后你还在这里干等，他就只能干看着。",
  "      不要用 `sleep`、不要反复 `list_agents` 轮询、不要自己编一段文字发给用户当作\"进度\"。",
  "      **最多等 2 次**（合计不超过约 10 分钟）：第二次仍然没等到就收工写清\"当前卡在哪、等什么资源、下一步打算\"，把控制权交回用户。",
].join("\n")
const TEAM_BOARD_BLOCK = [
  "",
  "      ## 共享任务板（Agent Teams，红队默认开启）",
  "      本会话的团队协作已经开启，你可以用 `team_task_create` / `team_task_list` / `team_task_get` / `team_task_update` 维护一张共享任务板。",
  "      **建卡不等于派活**：任务板只是协调台账，`team_task_create` 建出来的卡没人会自动开工；真要干活必须另调 `subagent` 派下去。**顺序固定：先建卡 → 再 `subagent` 派活 → 打开时用 `team_task_update` 标 in_progress → 子智能体回报核对后标 completed。**",
  "      用途限定为\"让自己不丢活\"，不要把它当代替派活的手段：",
  "      - 开工前把用户给的目标拆成 3–8 张卡（subject 写\"做什么\"，description 写范围 + 验收标准 + 允许的资产层级）。",
  "      - `write_scopes` 只是给协作者的提示，**不是锁**；红队同一时刻至多 3 个执行体，真冲突由你用 `redteam_agent_slot` 的顺序挡。",
  "      - **任务 id 由宿主生成，形如 `task-1`、`task-2`**（不是纯数字 `1`）。`blocked_by` / `team_task_update` 的 `task_id` 都必须原样用建卡返回的 id；传 `\"1\"` 会被宿主拒绝并报 `blocker task \"1\" not found`。",
  "      - 卡的状态必须与真实进度一致：子智能体没回报就别标 completed，被阻塞就写 `blocked_by`。",
  "      - 一次只推进一两张卡，不要一次建 30 张然后挨个点完成。",
  "",
  WAIT_SECTION_BLOCK,
].join("\n")
const TEAM_BOARD_ANCHORS = [
  "## 六个角色",
  "## 按用户输入决定怎么开工",
  "## 并发硬约束",
  "## 指挥职责",
]

function insertTeamBoardGuidance(text) {
  const src = String(text || "")
  if (src.includes(TEAM_BOARD_MARK)) return { text: src, changed: false }
  for (const anchor of TEAM_BOARD_ANCHORS) {
    const at = src.indexOf(anchor)
    if (at < 0) continue
    const lineStart = src.lastIndexOf("\n", at - 1) + 1
    const indent = src.slice(lineStart, at)
    const block = indent ? TEAM_BOARD_BLOCK.split("\n      ").join("\n" + indent) : TEAM_BOARD_BLOCK
    const head = src.slice(0, lineStart).replace(/(?:\r?\n[ \t]*)+$/, "")
    const body = block.replace(/^\n+/, "").trimEnd()
    return { text: head + "\n\n" + body + "\n\n" + src.slice(lineStart), changed: true }
  }
  return { text: src, changed: false }
}

function fixStaleWaitGuidance(text) {
  const src = String(text || "")
  if (!src.includes(WAIT_MARK)) return { text: src, changed: false }
  if (src.includes(WAIT_FRESH_MARK)) return { text: src, changed: false }
  const at = src.indexOf(WAIT_MARK)
  const lineStart = src.lastIndexOf("\n", at - 1) + 1
  const indent = src.slice(lineStart, at)
  const lines = src.slice(lineStart).split("\n")
  let end = lines.length
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) { end = i; break }
    if (line.trimStart().startsWith("## ")) { end = i; break }
  }
  const block = indent ? WAIT_SECTION_BLOCK.split("\n      ").join("\n" + indent) : WAIT_SECTION_BLOCK
  const tail = src.slice(lineStart + lines.slice(0, end).join("\n").length)
  return { text: src.slice(0, lineStart) + block + tail, changed: true }
}

function repairDelegation(text) {
  let next = String(text || "")
  let delegationChanged = false
  if (next.includes("## 你是谁、你不做什么")) {
    next = next.split("## 你是谁、你不做什么").join("## 指挥职责（硬约束）")
    delegationChanged = true
  }
  const mark = "**必须用原生 `subagent` 工具派活**"
  if (next.includes("## 指挥职责") && !next.includes(mark)) {
    const needle = '`redteam_session(op="info")`。'
    const at = next.indexOf(needle)
    if (at >= 0) {
      next =
        next.slice(0, at + needle.length) +
        "\n      " + mark +
        "；不要改用 Agent Teams 的 `spawn_teammate`（红队角色稿 / 并发闸门 / 叶子约束都挂在 `subagent` 路径上）。" +
        next.slice(at + needle.length)
      delegationChanged = true
    }
  }
  for (const id of [
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
  ]) {
    const idLine = `- id: ${id}`
    let from = 0
    while (from < next.length) {
      const at = next.indexOf(idLine, from)
      if (at < 0) break
      const endId = at + idLine.length
      const ch = next[endId] || "\n"
      if (ch !== "\n" && ch !== "\r" && ch !== " " && ch !== "\t") {
        from = endId
        continue
      }
      const after = endId
      const rest = next.slice(after)
      const endRel = rest.search(/\n[ \t]*- id: /)
      const block = endRel < 0 ? rest : rest.slice(0, endRel)
      if (/disabled:\s*false/.test(block)) break
      if (/disabled:\s*true/.test(block)) {
        const patched = block.replace(/disabled:\s*true/, "disabled: false")
        next = next.slice(0, after) + patched + next.slice(after + block.length)
        delegationChanged = true
        break
      }
      const indentMatch = /\n([ \t]+)name:/.exec(block)
      const indent = indentMatch ? indentMatch[1] : "      "
      next = next.slice(0, after) + `\n${indent}disabled: false` + next.slice(after)
      delegationChanged = true
      break
    }
  }
  const stripped = stripDeprecatedToolFilter(next)
  if (stripped.changed) next = stripped.text
  const locked = disableSubagentModelSelection(next)
  if (locked.changed) next = locked.text
  const composition = repairComposition(next)
  if (composition.changed) next = composition.text
  const listAgents = disableUnavailableListAgents(next)
  if (listAgents.changed) next = listAgents.text
  const teamBoard = insertTeamBoardGuidance(next)
  if (teamBoard.changed) next = teamBoard.text
  const staleWait = fixStaleWaitGuidance(next)
  if (staleWait.changed) next = staleWait.text
  return {
    text: next,
    changed: delegationChanged || stripped.changed || locked.changed || composition.changed
      || listAgents.changed || teamBoard.changed || staleWait.changed,
    delegationChanged,
    strippedToolFilter: stripped.changed,
    lockedModelSelection: locked.changed,
    compositionChanged: composition.workflowChanged,
    scheduleInserted: composition.scheduleInserted,
    teamBoardInserted: teamBoard.changed,
    waitGuidanceFixed: staleWait.changed,
    listAgentsDisabled: listAgents.changed,
  }
}

function addRequireCandidate(list, pkg) {
  if (!pkg) return
  const norm = String(pkg).replace(/\\/g, '/')
  if (!list.includes(norm)) list.push(norm)
}

function hostRequireCandidates() {
  const list = []
  try {
    considerBinRequire(list, process.argv[1])
  } catch { /* ignore */ }
  for (const home of dshHomeCandidates()) {
    addRequireCandidate(list, join(home, 'package.json'))
    for (const profile of ['web', 'desktop', 'default', 'headless']) {
      addRequireCandidate(list, join(home, 'profiles', profile, 'package.json'))
      addRequireCandidate(list, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  addRequireCandidate(list, join('D:', 'DeepSeek Harness', 'npm-global', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addRequireCandidate(list, join('D:', 'DeepseekHarnessDesktop', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  return list
}

function considerBinRequire(list, bin) {
  if (!bin) return
  let text = String(bin).replace(/\\/g, '/')
  try { text = realpathSync(bin).replace(/\\/g, '/') } catch { /* 解析不了就用原路径 */ }
  const needle = '/node_modules/@deepseek-ai/dsh/'
  const at = text.lastIndexOf(needle)
  if (at >= 0) addRequireCandidate(list, `${text.slice(0, at + needle.length - 1)}/package.json`)
  const nm = text.lastIndexOf('/node_modules/')
  if (nm >= 0) addRequireCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const dir = dirname(text)
  addRequireCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addRequireCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

export function hostHasPackage(id) {
  for (const pkg of hostRequireCandidates()) {
    try {
      if (!pkg || !existsSync(pkg)) continue
      createRequire(pkg).resolve(id)
      return true
    } catch { /* try next */ }
  }
  try {
    createRequire(import.meta.url).resolve(id)
    return true
  } catch {
    return false
  }
}

let workflowCapCtx = null

function detectWorkflowCaps() {
  const ptc = hostHasPackage('@deepseek-ai/dsh-workflow-ptc')
  const runtimePkg = hostHasPackage('@deepseek-ai/dsh-ptc-runtime-node')
    || hostHasPackage('@deepseek-ai/dsh-ptc-runtime')
  const worker = hostHasPackage('@deepseek-ai/dsh-workflow-worker-thread')
  const tool = hostHasPackage('@deepseek-ai/dsh-tool-workflow')
  let runtimeLive = null
  const ctx = workflowCapCtx
  if (ctx && typeof ctx.get === 'function') {
    try { runtimeLive = ctx.get('ptcRuntime') != null } catch { runtimeLive = false }
  }
  const ptcOk = ptc && (runtimeLive === true || (runtimeLive === null && runtimePkg))
  const engine = ptcOk ? 'ptc' : worker ? 'worker' : 'none'
  return {
    ptc: engine === 'ptc',
    worker: engine === 'worker',
    tool: engine !== 'none' && tool,
  }
}

function rowBlockBounds(text, id, from = 0) {
  const idLine = `- id: ${id}`
  const at = text.indexOf(idLine, from)
  if (at < 0) return null
  const endId = at + idLine.length
  const ch = text[endId] || '\n'
  if (ch !== '\n' && ch !== '\r' && ch !== ' ' && ch !== '\t') {
    return rowBlockBounds(text, id, endId)
  }
  const rest = text.slice(endId)
  const endRel = rest.search(/\n[ \t]*- id: /)
  const block = endRel < 0 ? rest : rest.slice(0, endRel)
  return { at, endId, block }
}

export function setRowDisabled(text, id, disabled) {
  const hit = rowBlockBounds(text, id)
  if (!hit) return { text, changed: false }
  const want = disabled ? 'true' : 'false'
  if (new RegExp(`disabled:\\s*${want}\\b`).test(hit.block)) return { text, changed: false }
  let patched = hit.block
  if (/disabled:\s*(true|false)/.test(patched)) {
    patched = patched.replace(/disabled:\s*(true|false)/, `disabled: ${want}`)
  } else {
    const indentMatch = /\n([ \t]+)name:/.exec(patched)
    const indent = indentMatch ? indentMatch[1] : '      '
    if (/name:/.test(patched)) {
      patched = patched.replace(
        /(name:\s*'[^']+'[^\n]*)/,
        `$1\n${indent}disabled: ${want}`,
      )
    } else {
      patched = `\n${indent}disabled: ${want}` + patched
    }
  }
  if (patched === hit.block) return { text, changed: false }
  return {
    text: text.slice(0, hit.endId) + patched + text.slice(hit.endId + hit.block.length),
    changed: true,
  }
}

function readWorkflowPtcFromTemplate() {
  let template = ''
  try {
    template = readFileSync(join(packagePaths().presetDir, 'agent.cordis.yml'), 'utf8')
  } catch {
    return ''
  }
  const start = template.indexOf('    - id: workflow-ptc')
  if (start < 0) return ''
  const rest = template.slice(start)
  const next = rest.slice(1).search(/\n    - id: /)
  return (next < 0 ? rest : rest.slice(0, next + 1)).trimEnd()
}

function insertWorkflowPtcInGroup(text) {
  if (/\bid:\s*workflow-ptc\b/.test(text)) return { text, changed: false }
  const block = readWorkflowPtcFromTemplate()
  if (!block) return { text, changed: false }
  const needle = '- id: tool-workflow'
  const at = text.indexOf(needle)
  if (at < 0) return { text, changed: false }
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const rendered = block.endsWith('\n') ? block : `${block}\n`
  return {
    text: `${text.slice(0, lineStart)}${rendered}\n${text.slice(lineStart)}`,
    changed: true,
  }
}

const SCHEDULE_ROW_MARK = '- id: tool-schedule'
const SCHEDULE_ROW_BLOCK = [
  '',
  '# 定时提醒（官方 dsh-tool-schedule）：schedule_create / list / view / edit。',
  '# 子会话调用会被宿主拒绝（只有指挥根会话能排程），符合红队分工。',
  '- id: tool-schedule',
  "  name: '@deepseek-ai/dsh-tool-schedule'",
].join('\n')

function insertScheduleRow(text) {
  const src = String(text || '')
  if (new RegExp(`^[ \\t]*- id: tool-schedule\\b`, 'm').test(src)) return { text: src, changed: false }
  const anchor = '\n- id: tool-ask-user'
  const at = src.indexOf(anchor)
  if (at >= 0) {
    return { text: src.slice(0, at) + '\n' + SCHEDULE_ROW_BLOCK + src.slice(at), changed: true }
  }
  const tail = src.endsWith('\n') ? '' : '\n'
  return { text: src + tail + SCHEDULE_ROW_BLOCK + '\n', changed: true }
}

function repairComposition(text) {
  let next = String(text || '')
  let changed = false
  const caps = detectWorkflowCaps()
  if (caps.ptc) {
    const inserted = insertWorkflowPtcInGroup(next)
    if (inserted.changed) {
      next = inserted.text
      changed = true
    }
  }
  const rows = [
    ['workflow-ptc', !caps.ptc],
    ['workflow-worker-thread', !caps.worker],
    ['tool-workflow', !caps.tool],
    ['tool-ralph', true],
  ]
  for (const [id, disabled] of rows) {
    const patched = setRowDisabled(next, id, disabled)
    if (patched.changed) {
      next = patched.text
      changed = true
    }
  }
  const schedule = insertScheduleRow(next)
  if (schedule.changed) next = schedule.text
  return { text: next, changed: changed || schedule.changed, workflowChanged: changed, scheduleInserted: schedule.changed }
}

const ANCHOR_ROW_RE = /^- id: anchor-gate[ \t\r]*$/m
const ANCHOR_COMMENT_RE = /^[ \t]*# 锚点门/m
const REDTEAM_TOOLS_RE = /^- id: redteam-tools[ \t\r]*$/m

// 锚点门那一段的位置。只认行首的行：人设或注释里出现同样的字面量不算。
function anchorBlockBounds(ymlText) {
  const row = ANCHOR_ROW_RE.exec(ymlText)
  const commented = ANCHOR_COMMENT_RE.exec(ymlText)
  // 注释行要紧跟在锚点门那一行之前（中间只隔空行）才算这一段的起点；离得远的注释不认。
  const adjacent = Boolean(commented && row && row.index > commented.index
    && /^[ \t]*# 锚点门[^\n]*\r?\n(?:[ \t]*\r?\n)*$/.test(ymlText.slice(commented.index, row.index)))
  const start = adjacent ? commented.index : (row ? row.index : -1)
  const end = REDTEAM_TOOLS_RE.exec(ymlText)
  if (start === -1 || !end || start >= end.index) return null
  return { start, end: end.index }
}

function readAnchorBlockFromTemplate() {
  let template = ''
  try {
    template = readFileSync(join(packagePaths().presetDir, 'agent.cordis.yml'), 'utf8')
  } catch {
    return null
  }
  const bounds = anchorBlockBounds(template)
  if (!bounds) return null
  return template.slice(bounds.start, bounds.end).trim()
}

function syncAnchorGate(targetDir) {
  const src = join(packagePaths().presetDir, 'anchor-gate.mjs')
  const dest = join(targetDir, 'anchor-gate.mjs')
  if (!existsSync(src)) return 'missing'
  mkdirSync(targetDir, { recursive: true })
  const wanted = readFileSync(src, 'utf8')
  let current = ''
  try { current = readFileSync(dest, 'utf8') } catch { current = '' }
  let script = 'kept'
  if (current !== wanted) {
    writeFileSync(dest, wanted, 'utf8')
    script = 'updated'
  }
  const presetFile = join(targetDir, 'agent.cordis.yml')
  if (!existsSync(presetFile)) return script
  let text
  try { text = readFileSync(presetFile, 'utf8') } catch { return script }
  const templateBlock = readAnchorBlockFromTemplate()
  if (!templateBlock) return script
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const rendered = templateBlock.replace(/\r\n/g, '\n').replace(/\n/g, nl)

  const hasRow = ANCHOR_ROW_RE.test(text)
  if (hasRow) {
    const bounds = anchorBlockBounds(text)
    if (!bounds) return script
    const currentBlock = text.slice(bounds.start, bounds.end).trim()
    if (currentBlock === rendered.trim()) return script
    const next = text.slice(0, bounds.start) + rendered + nl + nl + text.slice(bounds.end)
    writeFileSync(presetFile, next, 'utf8')
    return script === 'updated' ? 'updated' : 'config-updated'
  }

  // 行没了但旧注释还留着：先把注释摘掉，不然插进去之后位置要再修一次。
  const cleaned = text.replace(/^[ \t]*# 锚点门[^\n]*\n(?:[ \t]*\r?\n)?/m, '')
  const at = REDTEAM_TOOLS_RE.exec(cleaned)
  const next = !at
    ? cleaned.replace(/\s*$/, '') + nl + nl + rendered + nl
    : cleaned.slice(0, at.index) + rendered + nl + nl + cleaned.slice(at.index)
  writeFileSync(presetFile, next, 'utf8')
  return 'inserted'
}

function samePath(a, b) {
  return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase()
}

function repairPresetMetadata(targetDir, log) {
  const file = join(targetDir, 'preset.yml')
  let text
  try { text = readFileSync(file, 'utf8') } catch { return false }
  let next = text
  for (const nl of ['\r\n', '\n']) {
    const block = (SCHEDULE_ROW_BLOCK + '\n').replace(/\n/g, nl)
    next = next.split(block).join('')
  }
  if (next === text) return false
  writeFileSync(file, next, 'utf8')
  log(`${file}：已清理旧安装器误写的 tool-schedule 工具块（用户元数据保留）`)
  return true
}

function ensureRevToolsRow(text) {
  if (text.includes('dsh-purge-pro/rev/tools')) return { text, changed: false }
  const lines = text.split('\n')
  const idx = lines.findIndex((line) => /^\s*- id:\s*redteam-tools\s*$/.test(line))
  if (idx < 0 || idx + 1 >= lines.length) return { text, changed: false }
  if (!/^\s*name:\s*["']?dsh-purge-pro\/redteam\/tools["']?\s*$/.test(lines[idx + 1])) return { text, changed: false }
  const indent = (lines[idx].match(/^\s*/) || [''])[0]
  lines.splice(idx + 2, 0, `${indent}- id: rev-tools`, `${indent}  name: dsh-purge-pro/rev/tools`)
  return { text: lines.join('\n'), changed: true }
}

function ensureRevSkillsDir(text) {
  if (text.includes("dshHomePath('rev/skills')")) return { text, changed: false }
  const lines = text.split('\n')
  const idx = lines.findIndex((line) => line.includes("dshHomePath('redteam/skills')"))
  if (idx < 0) return { text, changed: false }
  const indent = (lines[idx].match(/^\s*/) || [''])[0]
  lines.splice(idx + 1, 0, `${indent}- !!js dshHomePath('rev/skills')`)
  return { text: lines.join('\n'), changed: true }
}

function repairExistingPresetFile(presetFile, log) {
  const metadataChanged = repairPresetMetadata(dirname(presetFile), log)
  let text
  try {
    text = readFileSync(presetFile, 'utf8')
  } catch (error) {
    log(`读取 ${presetFile} 失败：${error && error.message ? error.message : String(error)}`)
    return { action: 'kept', repaired: [] }
  }
  const rendered = renderSkillsDir(text)
  const tools = renderToolsPackage(rendered.text)
  const delegation = repairDelegation(tools.text)
  const rev = ensureRevToolsRow(delegation.text)
  const revSkills = ensureRevSkillsDir(rev.text)
  const announce = ensureAnnounceRule(revSkills.text)
  const baseDir = ensureBaseSkillDir(announce.text)
  const extRefs = remapRedteamExtRefs(baseDir.text)
  const legacyTools = remapLegacyToolNames(extRefs.text, legacyTextAliases())
  const skillRule = ensureRedteamSkillRule(legacyTools.text)
  const notes = []
  if (rendered.changed || tools.changed || delegation.changed || rev.changed || revSkills.changed || announce.changed || baseDir.changed || extRefs.changed || legacyTools.changed || skillRule.changed) {
    writeFileSync(presetFile, skillRule.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
    if (rendered.changed) {
      notes.push(rendered.reason === 'placeholder'
        ? '预设里还留着 ' + SKILLS_PLACEHOLDER + '（会导致整个预设挂载失败），已改为 dshHomePath(\'redteam/skills\')'
        : '预设里的技能目录写成了本机绝对路径，已改为 dshHomePath(\'redteam/skills\')')
    }
    if (tools.changed) notes.push('工具包名已改为 dsh-purge-pro/redteam/tools')
    if (delegation.strippedToolFilter) notes.push('已移除 0.2.1 已废弃的 toolFilter')
    if (delegation.lockedModelSelection) notes.push('子代理已锁成父模型')
    if (delegation.compositionChanged) notes.push('已按本机宿主开关 workflow 引擎（缺包就关掉，避免模式下拉被抽空）')
    if (delegation.scheduleInserted) notes.push('已补上官方定时提醒工具行 tool-schedule（红队原来缺这一行）')
    if (delegation.teamBoardInserted) notes.push('已补上共享任务板 / wait_agent 等待纪律（配合 Team 默认开启）')
    if (delegation.waitGuidanceFixed) notes.push('已修正 wait_agent 等待说明（旧版误称会等用户普通发话；实际只等 next-step 输入）')
    if (delegation.listAgentsDisabled) notes.push('宿主没有 list-agents 子路径，已关掉那行（list_agents 由主包注册，功能不丢）')
    if (delegation.delegationChanged) notes.push('已修复指挥派活约束 / 重新启用 subagent')
    if (rev.changed) notes.push('已补上逆向工具行 rev-tools（2.12 合并逆向模式后红队预设需要它）')
    if (revSkills.changed) notes.push('已补上逆向技能目录 rev/skills（2.12 合并逆向模式后红队预设需要它）')
    if (announce.changed) notes.push('已补上「开工先报动向」规矩')
    if (baseDir.changed) notes.push('已补上地基技能目录 base/skills（搜索 / 读网页 / 路由技能，所有插件模式共用）')
    if (skillRule.changed) notes.push('已更新「技能与扩展库怎么用」规矩（专业篇已挪进扩展库，用 redteam_kb(op="ext_read") 读）')
    if (extRefs.changed) notes.push('人设里点名专业篇的写法已改成扩展库写法 ext:名字')
    if (legacyTools.changed) notes.push('人设里的旧工具名已改成家族写法（例如 redteam_asset(op="add")）')
    if (notes.length) log(`${presetFile}：${notes.join('；')}`)
  }
  const targetDir = dirname(presetFile)
  const anchor = syncAnchorGate(targetDir)
  if (anchor === 'inserted') log(`已把锚点门补进现有预设 ${targetDir}（其余内容保留）`)
  else if (anchor === 'updated') log(`已更新锚点门脚本 ${targetDir}`)
  else if (anchor === 'config-updated') log(`已同步锚点门配置 ${targetDir}`)
  const repaired = [
    metadataChanged ? 'metadata' : null,
    rendered.changed ? rendered.reason : null,
    tools.changed ? 'tools-package' : null,
    delegation.strippedToolFilter ? 'toolFilter' : null,
    delegation.lockedModelSelection ? 'model-lock' : null,
    delegation.compositionChanged ? 'composition' : null,
    delegation.scheduleInserted ? 'tool-schedule' : null,
    delegation.teamBoardInserted ? 'team-board-guidance' : null,
    delegation.waitGuidanceFixed ? 'wait-guidance' : null,
    delegation.listAgentsDisabled ? 'list-agents' : null,
    delegation.delegationChanged ? 'delegation' : null,
    rev.changed ? 'rev-tools' : null,
    revSkills.changed ? 'rev-skills' : null,
    announce.changed ? 'announce-rule' : null,
    baseDir.changed ? 'base-skills-dir' : null,
    extRefs.changed ? 'ext-refs' : null,
    legacyTools.changed ? 'legacy-tool-names' : null,
    skillRule.changed ? 'skill-rule' : null,
    anchor === 'inserted' ? 'anchor-gate' : null,
    anchor === 'updated' ? 'anchor-script' : null,
    anchor === 'config-updated' ? 'anchor-config' : null,
  ].filter(Boolean)
  return { action: repaired.length > 0 ? 'repaired' : 'kept', repaired }
}

function writePresetTemplate(target, log, skillCount, bundledPath) {
  const paths = packagePaths()
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(paths.presetDir)) {
    const text = readFileSync(join(paths.presetDir, file), 'utf8')
    let rendered = renderToolsPackage(renderSkillsDir(text).text).text
    if (file === 'agent.cordis.yml') rendered = repairDelegation(rendered).text
    rendered = rendered.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    writeFileSync(join(target, file), rendered, 'utf8')
  }
  syncAnchorGate(target)
  log(`预设已安装到 ${target}（随包技能 ${skillCount} 个，目录 ${bundledPath}）`)
}

export function installPreset(options = {}) {
  const prevCapCtx = workflowCapCtx
  if (Object.prototype.hasOwnProperty.call(options, 'ctx')) workflowCapCtx = options.ctx || null
  try {
    return installPresetBody(options)
  } finally {
    workflowCapCtx = prevCapCtx
  }
}

function installPresetBody(options = {}) {
  const paths = packagePaths()
  const bundled = installBundledSkills()
  const log = options.log ?? (() => {})
  if (bundled.errors && bundled.errors.length) log(`技能同步有 ${bundled.errors.length} 处没做成（其余照常）：${bundled.errors.slice(0, 5).join('；')}`)
  if (bundled.pruned) {
    const removed = bundled.pruned.removed.length
    const retired = bundled.pruned.retired.length
    if (removed || retired) {
      log(`已从 ${bundled.path} 收走挪进扩展库的旧技能副本 ${removed + retired} 篇（${removed} 篇是原样删掉，${retired} 篇被改过、改名为 .retired 留在原地）`)
    }
  }
  const skillCount = existsSync(paths.skills)
    ? readdirSync(paths.skills).filter((f) => f.endsWith('.md')).length
    : 0
  const primaryDir = join(userPresetRoot(), 'redteam')
  const primaryFile = join(primaryDir, 'agent.cordis.yml')
  const existing = existingRedteamPresetFiles()
  const uniqueTags = (rows) => [...new Set(rows.flatMap((row) => row.repaired))]

  if (options.force === true) {
    writePresetTemplate(primaryDir, log, skillCount, bundled.path)
    const others = existing
      .filter((fp) => !samePath(fp, primaryFile))
      .map((fp) => repairExistingPresetFile(fp, log))
    const repaired = uniqueTags(others)
    return {
      action: 'installed',
      dir: primaryDir,
      skillsDir: bundled.path,
      skills: skillCount,
      ...(repaired.length ? { repaired: repaired.join('+') } : {}),
    }
  }

  if (existing.length > 0) {
    const rows = existing.map((fp) => repairExistingPresetFile(fp, log))
    if (!existsSync(primaryFile)) {
      writePresetTemplate(primaryDir, log, skillCount, bundled.path)
      const repaired = uniqueTags(rows)
      return {
        action: 'installed',
        dir: primaryDir,
        skillsDir: bundled.path,
        skills: skillCount,
        ...(repaired.length ? { repaired: repaired.join('+') } : {}),
      }
    }
    const repaired = uniqueTags(rows)
    if (repaired.length > 0) {
      return {
        action: 'repaired',
        dir: primaryDir,
        skillsDir: bundled.path,
        skills: skillCount,
        repaired: repaired.join('+'),
      }
    }
    log(`已存在用户自己的预设 ${primaryDir}，保留不动（要覆盖：REDTEAM_PRESET_REFRESH=1 启动一次）`)
    return { action: 'kept', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
  }

  writePresetTemplate(primaryDir, log, skillCount, bundled.path)
  return { action: 'installed', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
}

export function apply(ctx) {
  const paths = packagePaths()
  let result
  try {
    result = installPreset({
      force: process.env.REDTEAM_PRESET_REFRESH === '1',
      log: (msg) => ctx.logger?.info?.('redteam-mode: ' + msg),
      ctx,
    })
  } catch (error) {
    ctx.logger?.error?.('redteam-mode: 预设安装失败：%s', error && error.message ? error.message : String(error))
    result = { action: 'failed', dir: join(userPresetRoot(), 'redteam'), skillsDir: join(redteamDataDir(), 'skills'), skills: 0 }
  }
  let setupResult
  try {
    setupResult = installSetupScript()
  } catch (error) {
    setupResult = { action: 'missing', error: error && error.message ? error.message : String(error) }
  }
  if (setupResult.action === 'installed' || setupResult.action === 'updated') {
    ctx.logger?.info?.('redteam-mode: 环境安装脚本已就位 %s（%s）', setupResult.path, setupResult.action)
  }
  void import('./bootstrap-runtime.js').then((mod) => (
    mod.ensureRedteamRuntime({ download: true, background: true })
  )).then((rt) => {
    ctx.logger?.info?.('redteam-mode: 运行时知识库 %s，nuclei 模板 %s', rt.knowledgePath, rt.templates)
  }).catch((error) => {
    ctx.logger?.warn?.('redteam-mode: 运行时适配失败：%s', error && error.message ? error.message : String(error))
  })

  const statusFile = join(redteamDataDir(), 'preset-declare.json')
  const writeStatus = (patch) => {
    try {
      mkdirSync(redteamDataDir(), { recursive: true })
      let prev = {}
      try { prev = JSON.parse(readFileSync(statusFile, 'utf8')) } catch { /* first */ }
      writeFileSync(statusFile, JSON.stringify({ ...prev, ...patch, at: new Date().toISOString() }, null, 2), 'utf8')
    } catch { /* ignore */ }
  }
  writeStatus({ ok: false, phase: 'apply-start', skillsDir: result.skillsDir, presetDir: result.dir })

  let releaseDeclared
  let closed = false
  const softRegistry = () => {
    try {
      if (ctx.agentPresets && typeof ctx.agentPresets.register === 'function') return ctx.agentPresets
    } catch { /* without inject */ }
    try {
      const reg = ctx.get('agentPresets')
      if (reg && typeof reg.register === 'function') return reg
    } catch { /* missing */ }
    return null
  }
  const undeclare = async () => {
    const dispose = releaseDeclared
    releaseDeclared = undefined
    if (!dispose) return
    try { await dispose() } catch (error) {
      ctx.logger?.warn?.('redteam-mode: undeclare failed: %s', error?.message || String(error))
    }
  }
  const buildDefinition = () => {
    const fromDisk = join(userPresetRoot(), 'redteam')
    if (!existsSync(join(fromDisk, 'agent.cordis.yml'))) {
      installPreset({ force: false, log: () => {}, ctx })
    }
    const readyDir = existsSync(join(userPresetRoot(), 'redteam', 'agent.cordis.yml'))
      ? join(userPresetRoot(), 'redteam')
      : paths.presetDir
    return readPresetDefinition(REDTEAM_PRESET_ID, readyDir)
  }
  const registerOnce = (registry) => {
    let definition
    try {
      definition = buildDefinition()
    } catch (error) {
      writeStatus({ ok: false, phase: 'read-failed', error: error?.message || String(error) })
      ctx.logger?.warn?.('redteam-mode: read preset failed: %s', error?.message || String(error))
      return
    }
    writeStatus({
      ok: false,
      phase: 'registering',
      id: definition.id,
      name: definition.name,
      plugins: Array.isArray(definition.plugins) ? definition.plugins.length : -1,
    })
    Promise.resolve()
      .then(async () => {
        let broken = null
        let current = definition
        for (let round = 0; round < 2; round += 1) {
          if (round === 1) {
            try { installPreset({ force: false, log: () => {}, ctx }) } catch { /* 再自愈一次 */ }
            current = buildDefinition()
          }
          await undeclare()
          releaseDeclared = await registry.register(current)
          if (closed) { await undeclare(); return }
          broken = null
          try {
            const row = (await registry.list()).find((p) => p.id === REDTEAM_PRESET_ID)
            broken = row?.broken || null
          } catch { /* ignore */ }
          if (!broken) break
        }
        writeStatus({
          ok: !broken,
          phase: broken ? 'registered-broken' : 'registered',
          id: current.id,
          name: current.name,
          plugins: Array.isArray(current.plugins) ? current.plugins.length : -1,
          broken,
        })
        if (broken) ctx.logger?.warn?.('redteam-mode: declared but broken: %s', broken)
        else ctx.logger?.info?.('redteam-mode: declared for mode dropdown: %s', current.name || REDTEAM_PRESET_ID)
      })
      .catch((error) => {
        writeStatus({ ok: false, phase: 'register-failed', error: error?.message || String(error) })
        ctx.logger?.warn?.('redteam-mode: register failed: %s', error?.message || String(error))
      })
  }

  ctx.effect(() => {
    const releaseHold = holdOwnedPresetAlive('redteam')
    let tries = 0
    const tick = () => {
      if (closed) return true
      tries += 1
      const registry = softRegistry()
      if (!registry) {
        writeStatus({ ok: false, phase: 'waiting-registry', tries })
        return false
      }
      registerOnce(registry)
      return true
    }
    let timer
    let stop
    if (!tick()) {
      timer = setInterval(() => {
        if (tick()) {
          clearInterval(timer)
          timer = undefined
          if (stop) clearTimeout(stop)
        }
      }, 400)
      if (typeof timer.unref === 'function') timer.unref()
      stop = setTimeout(() => {
        if (timer) {
          clearInterval(timer)
          timer = undefined
          writeStatus({ ok: false, phase: 'timeout-waiting-registry', tries })
        }
      }, 45000)
      try { stop.unref?.() } catch { /* ignore */ }
    }
    return () => {
      closed = true
      if (timer) clearInterval(timer)
      if (stop) clearTimeout(stop)
      void undeclare()
      releaseHold()
      try { scheduleOwnedSelectedDefaultSweep({ ctx }) } catch { /* 清默认失败不挡停用 */ }
    }
  }, 'dsh-purge-pro-redteam: declare agent preset')

  try {
    const off = installTeamMode(ctx)
    if (typeof off === 'function') ctx.effect(() => off, 'dsh-purge-pro-redteam: team mode default')
  } catch (error) {
    ctx.logger?.warn?.('redteam-mode: team mode install failed: %s', error?.message || String(error))
  }

  ctx.provide('redteamMode', Object.freeze({ paths, preset: result, setup: setupResult }))
  ctx.logger?.info?.(
    'redteam-mode: 就绪（数据目录默认 $DSH_HOME/redteam；预设 %s；技能目录 %s）',
    result.dir, result.skillsDir,
  )
}

export default { name, inject, apply }
