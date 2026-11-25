/**
 * dsh-purge-pro 软件开发模式自举（host 半侧）
 *
 * 与演练台/逆向同构：预设 + 技能 + 台账库都在本插件目录内。本文件负责：
 *   1. 首次把 `presets/dev` 落到 `$DSH_HOME/.agent-presets/dev/`
 *   2. 随包技能落到 `$DSH_HOME/dev/skills`，预设用 `dshHomePath` 指向它
 *   3. 已有用户预设时只修旧包名 / 失效路径，不整份覆盖
 *   4. 把 dev 预设注册进 agent-preset registry（模式下拉里出现「软件开发模式」）
 *   5. 创建台账库并 `ctx.provide('dev', store)`，供 `dsh-purge-pro/dev/tools` 使用
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPresetDefinition } from '../redteam/preset-composition.js'
import { hostHasPackage } from '../redteam/index.js'
import { devStore } from './store.js'

/** Cordis 插件名。 */
export const name = 'dsh-purge-pro-dev'

/** 与红队一致：不硬依赖 agentPresets，就绪后软取并声明。 */
export const inject = []

/** 模式下拉里的预设 id（目录名 / registry id）。 */
const DEV_PRESET_ID = 'dev'

/** 插件根目录（lib/dev → 上两级）。 */
export function packagePaths() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  return {
    root,
    presets: join(root, 'presets'),
    presetDir: join(root, 'presets', 'dev'),
    skills: join(root, 'skills', 'dev'),
  }
}

/** `$DSH_HOME` 可能是插件 env，也可能是 `homedir()/.dsh`。两边都在就都修。 */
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

/** 环境数据目录（与 store/tools 用的同一份约定）。 */
export function devDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dev')
}

/** 用户 preset 根（与 dsh-agent-presets 的 USER_PRESET_DIR 保持一致）。 */
export function userPresetRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.agent-presets')
}

/** 技能同步目标目录（主目标 + 候选 home 各一份）。 */
function skillSyncTargets() {
  const primary = join(devDataDir(), 'skills')
  const dirs = [primary]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'dev', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

/**
 * 把包内 `skills/dev/*.md` 同步到 `$DSH_HOME/dev/skills`（分叉时两个 home 都放一份）。
 * 同名文件按包内内容覆盖。用户自己的副本在 `$DSH_HOME/skills`，不在这里改。
 */
export function installBundledSkills() {
  const paths = packagePaths()
  const targets = skillSyncTargets()
  if (!existsSync(paths.skills)) return { action: 'missing', path: targets[0], copied: 0 }
  const files = readdirSync(paths.skills).filter((f) => f.endsWith('.md'))
  let copied = 0
  for (const target of targets) {
    mkdirSync(target, { recursive: true })
    for (const file of files) {
      const wanted = readFileSync(join(paths.skills, file))
      const dest = join(target, file)
      let same = false
      try { same = readFileSync(dest).equals(wanted) } catch { same = false }
      if (same) continue
      writeFileSync(dest, wanted)
      if (target === targets[0]) copied += 1
    }
  }
  return { action: copied > 0 ? 'updated' : 'kept', path: targets[0], copied, targets }
}

/** 把旧包名归一成当前包名（软件开发模式从独立包迁进 dsh-purge-pro 的兼容路径）。 */
function renderToolsPackage(text) {
  const src = String(text || '')
  let next = src
  for (const pattern of [
    /dsh-purge-safe\/dev\/tools/g,
    /dsh-purge\/dev\/tools/g,
    /dsh-dev-mode\/tools/g,
  ]) {
    next = next.replace(pattern, 'dsh-purge-pro/dev/tools')
  }
  if (next === src) return { text: src, changed: false }
  return { text: next, changed: true }
}

/** 预设里随包技能那一行。加载时按当前 DSH_HOME 解析，不写本机绝对路径。 */
const BUNDLED_SKILLS_EXPR = "!!js dshHomePath('dev/skills')"

/** customSkillDirs 里"像本包 skills/ 目录"的那一行。 */
function isSkillsDirLine(line) {
  const text = line.trim().replace(/^-\s*/, '')
  return text === '{{DEV_SKILLS_DIR}}'
    || /[/\\]skills[/\\]dev\/?$/.test(text)
    || /[/\\]dsh-dev-mode[/\\]skills\/?$/.test(text)
}

/** 把占位符或写死的本机路径改成 `dshHomePath('dev/skills')`。 */
function renderSkillsDir(text) {
  if (text.includes('{{DEV_SKILLS_DIR}}')) {
    return { text: text.split('{{DEV_SKILLS_DIR}}').join(BUNDLED_SKILLS_EXPR), changed: true, reason: 'placeholder' }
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

/** 修 persona 里被写错的工具名（dev_task_done 不存在，真实工具是 dev_task_set），
 *  并把老版本的「指挥职责」工具清单补上新工具（规格 / 参考实现分析）。 */
function renderToolNames(text) {
  const src = String(text || '')
  let next = src
  for (const [from, to] of [
    ['`dev_task_done`', '`dev_task_set`'],
    ['dev_task_done ', 'dev_task_set '],
    // 0.5 的清单：没有 dev_spec_* / dev_rea_*，老用户升级后要补上，否则模型不知道有这些工具
    ['`dev_project_* / dev_task_*', '`dev_project_* / dev_spec_* / dev_task_*'],
    ['dev_artifact_* / dev_commit_* / dev_stats`', 'dev_artifact_* / dev_commit_* / dev_rea_* / dev_stats`'],
  ]) {
    next = next.split(from).join(to)
  }
  if (next === src) return { text: src, changed: false }
  return { text: next, changed: true }
}

/** 把某个插件的 `disabled:` 改成指定值；块内没有就补一行（沿用 name 行的缩进）。 */
function setRowDisabled(text, id, disabled) {
  const src = String(text || '')
  const idLine = `- id: ${id}`
  const at = src.indexOf(idLine)
  if (at < 0) return { text: src, changed: false }
  const rest = src.slice(at + idLine.length)
  const endRel = rest.search(/\n[ \t]*- id: /)
  const block = endRel < 0 ? rest : rest.slice(0, endRel)
  if (new RegExp(`disabled:\\s*${disabled}`).test(block)) return { text: src, changed: false }
  let nextBlock = block
  if (/disabled:\s*(true|false)/.test(block)) {
    nextBlock = block.replace(/disabled:\s*(true|false)/, `disabled: ${disabled}`)
  } else {
    const lines = block.split('\n')
    const nameIdx = lines.findIndex((l) => /^\s*name:/.test(l))
    if (nameIdx < 0) return { text: src, changed: false }
    const indent = /^(\s*)/.exec(lines[nameIdx])[1]
    lines.splice(nameIdx + 1, 0, `${indent}disabled: ${disabled}`)
    nextBlock = lines.join('\n')
  }
  return { text: src.slice(0, at + idLine.length) + nextBlock + (endRel < 0 ? '' : rest.slice(endRel)), changed: true }
}

/**
 * 宿主 0.2.2+ 的 `@deepseek-ai/dsh-tool-subagent-control` 不再导出 `./list-agents`
 * 子路径。预设里那行一旦是 enabled，registry 会判 `never started`，整份预设 broken，
 * 下拉里显示「加载失败」。可用则不动，不可用就禁用该行。
 */
function disableUnavailableListAgents(text) {
  const id = 'tool-subagent-list-agents'
  if (!String(text || '').includes(id)) return { text, changed: false }
  let available = false
  try {
    available = hostHasPackage('@deepseek-ai/dsh-tool-subagent-control/list-agents')
  } catch {
    available = false
  }
  if (available) return { text, changed: false }
  return setRowDisabled(text, id, true)
}

/** 老预设缺「需求规格先行」段时补进去（放在「作业流程」之前）。
 *  这一段是硬约束，老用户升级后不补上就等于没这个功能。 */
const SPEC_SECTION = [
  '      ## 需求规格先行（硬约束，第一步）',
  '      绝大多数用户是**许愿式**需求：他脑子里有画面，但说不出功能清单和验收标准。这不是他的问题，是你的活。',
  '      1. 先跑 `dev_spec_save` 把需求写成规格（问题/用户/任务/must/must_not/验收/假设），看返回的 `missing` 与 `vague`；',
  '      2. 规格里每条 must 必须能被观察，出现「好用/美观/流畅/高级/稳定/简洁」这类词就是没写清，换成可验证的结果；',
  '      3. 你替用户做的判断全部写进 `unknowns` 的 `assumption`，并在回复里点出来；',
  '      4. 压成三行发给用户确认（做什么 / 不做什么 / 怎么算做完），他回「对」再 `dev_spec_save status="confirmed"`；',
  '      5. **`ready=true` 且 `confirmed=true` 之前不许写实现代码**。急着要就砍 must 到 2–3 条，不许跳过规格。',
  '      用户说「像 X 那样」或给不出清单时：先 `dev_rea_status` → `dev_rea_recipe` 拆参考实现（见 dev-rea 技能），把「像 X」翻译成条目再来确认。',
  '      完整方法见 `dev-spec` 技能（七问 + 用户答不上时的推断规则 + 范例）。',
  '',
].join('\n')

function ensureSpecSection(text) {
  const src = String(text || '')
  if (src.includes('## 需求规格先行')) return { text: src, changed: false }
  const anchor = '      ## 作业流程（每个任务按需走，简单任务跳过不必要步骤）'
  if (!src.includes(anchor)) return { text: src, changed: false }
  return { text: src.split(anchor).join(SPEC_SECTION + anchor), changed: true }
}

/** 对已存在的用户预设做最小自愈（修旧包名 / 技能目录路径 / 错误工具名 / 不可用的 list-agents 行），不整份覆盖。 */
function repairExistingPresetFile(fp) {
  const raw = readFileSync(fp, 'utf8')
  let text = raw
  const repaired = []
  let result = renderToolsPackage(text)
  if (result.changed) { text = result.text; repaired.push('tools-package') }
  result = renderSkillsDir(text)
  if (result.changed) { text = result.text; repaired.push('skills-dir') }
  result = renderToolNames(text)
  if (result.changed) { text = result.text; repaired.push('tool-names') }
  result = ensureSpecSection(text)
  if (result.changed) { text = result.text; repaired.push('spec-section') }
  result = disableUnavailableListAgents(text)
  if (result.changed) { text = result.text; repaired.push('list-agents') }
  if (text !== raw) writeFileSync(fp, text, 'utf8')
  return { repaired, changed: text !== raw }
}

/**
 * 首次把 `presets/dev` 三件套（agent.cordis.yml / preset.yml / anchor-gate.mjs）
 * 落到 `$DSH_HOME/.agent-presets/dev/`。
 *
 * 语义：目标不存在 → 装；已存在 → 只修失效路径/旧包名，不覆盖（用户可能改过人设）。
 * `DEV_PRESET_REFRESH=1` 强制整份刷新。
 */
export function installPreset({ force = false, log = () => {}, ctx } = {}) {
  const paths = packagePaths()
  const primary = join(userPresetRoot(), 'dev')
  const agentYml = join(primary, 'agent.cordis.yml')
  const presetYml = join(primary, 'preset.yml')
  const anchorGate = join(primary, 'anchor-gate.mjs')

  if (!existsSync(paths.presetDir)) {
    return { action: 'missing', dir: primary, skillsDir: join(devDataDir(), 'skills'), skills: 0 }
  }

  const bundledFiles = ['agent.cordis.yml', 'preset.yml', 'anchor-gate.mjs']
    .map((f) => join(paths.presetDir, f))
    .filter((fp) => existsSync(fp))

  if (!existsSync(agentYml) || force) {
    mkdirSync(primary, { recursive: true })
    for (const fp of bundledFiles) {
      const base = fp.split(/[\\/]/).pop()
      const dest = join(primary, base)
      if (base === 'agent.cordis.yml') {
        // 首次落地也要过一遍 list-agents 门：宿主导出里没有该子路径时，
        // 留 enabled 会让整份预设 broken（下拉显示「加载失败」）。
        const patched = disableUnavailableListAgents(readFileSync(fp, 'utf8'))
        writeFileSync(dest, patched.text, 'utf8')
        continue
      }
      writeFileSync(dest, readFileSync(fp))
    }
    log(`已把软件开发模式预设落到 ${primary}`)
    return { action: force ? 'refreshed' : 'installed', dir: primary, skillsDir: join(devDataDir(), 'skills'), skills: bundledFiles.length }
  }

  const fixed = repairExistingPresetFile(agentYml)
  if (fixed.changed) log(`已有软件开发模式预设，自愈：${fixed.repaired.join('+') || '无'}`)
  return { action: fixed.changed ? 'repaired' : 'kept', dir: primary, skillsDir: join(devDataDir(), 'skills'), skills: bundledFiles.length, repaired: fixed.repaired }
}

/**
 * 注册 dev 预设到 agent-preset registry。
 *
 * 与 redteam 同一范式：Web 0.1.7+ 模式下拉只认 `registry.register()`，
 * 扫磁盘 `.agent-presets` 不会出现在下拉里。所以这里用软取 + 轮询 + 两轮自愈。
 */
export function apply(ctx) {
  const paths = packagePaths()
  let result
  try {
    result = installPreset({
      force: process.env.DEV_PRESET_REFRESH === '1',
      log: (msg) => ctx.logger?.info?.('dev-mode: ' + msg),
      ctx,
    })
  } catch (error) {
    ctx.logger?.error?.('dev-mode: 预设安装失败：%s', error && error.message ? error.message : String(error))
    result = { action: 'failed', dir: join(userPresetRoot(), 'dev'), skillsDir: join(devDataDir(), 'skills'), skills: 0 }
  }

  let skillsResult
  try {
    skillsResult = installBundledSkills()
  } catch (error) {
    skillsResult = { action: 'missing', copied: 0, error: error && error.message ? error.message : String(error) }
  }
  if (skillsResult.action === 'updated') {
    ctx.logger?.info?.('dev-mode: 随包技能已同步到 %s（%d 篇）', skillsResult.path, skillsResult.copied)
  }

  const statusFile = join(devDataDir(), 'preset-declare.json')
  const writeStatus = (patch) => {
    try {
      mkdirSync(devDataDir(), { recursive: true })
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
      ctx.logger?.warn?.('dev-mode: undeclare failed: %s', error?.message || String(error))
    }
  }
  const buildDefinition = () => {
    const fromDisk = join(userPresetRoot(), 'dev')
    if (!existsSync(join(fromDisk, 'agent.cordis.yml'))) {
      installPreset({ force: false, log: () => {}, ctx })
    }
    const readyDir = existsSync(join(userPresetRoot(), 'dev', 'agent.cordis.yml'))
      ? join(userPresetRoot(), 'dev')
      : paths.presetDir
    return readPresetDefinition(DEV_PRESET_ID, readyDir)
  }
  const registerOnce = (registry) => {
    let definition
    try {
      definition = buildDefinition()
    } catch (error) {
      writeStatus({ ok: false, phase: 'read-failed', error: error?.message || String(error) })
      ctx.logger?.warn?.('dev-mode: read preset failed: %s', error?.message || String(error))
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
            try { current = buildDefinition() } catch { break }
          }
          await undeclare()
          releaseDeclared = await registry.register(current)
          broken = null
          try {
            const row = (await registry.list()).find((p) => p.id === DEV_PRESET_ID)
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
        if (broken) ctx.logger?.warn?.('dev-mode: declared but broken: %s', broken)
        else ctx.logger?.info?.('dev-mode: declared for mode dropdown: %s', current.name || DEV_PRESET_ID)
      })
      .catch((error) => {
        writeStatus({ ok: false, phase: 'register-failed', error: error?.message || String(error) })
        ctx.logger?.warn?.('dev-mode: register failed: %s', error?.message || String(error))
      })
  }

  ctx.effect(() => {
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
    }
  }, 'dsh-purge-pro-dev: declare agent preset')

  // 台账库：创建并发布到 host 平面，让 dsh-purge-pro/dev/tools 软取。
  let store = null
  try {
    store = devStore()
  } catch (error) {
    ctx.logger?.warn?.('dev-mode: 台账库打不开：%s', error?.message || String(error))
  }
  if (store) {
    ctx.provide('dev', store)
    const off = () => { try { store.close() } catch { /* 已关闭 */ } }
    ctx.effect(() => off, 'dsh-purge-pro-dev: store close')
  }

  ctx.provide('devMode', Object.freeze({ paths, preset: result, skills: skillsResult }))
  ctx.logger?.info?.(
    'dev-mode: 就绪（数据目录默认 $DSH_HOME/dev；预设 %s；技能目录 %s）',
    result.dir, result.skillsDir,
  )
}

export default { name, inject, apply }
