import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPresetDefinition } from '../redteam/preset-composition.js'
import { hostHasPackage, setRowDisabled, disableUnavailableListAgents, disableUnavailableWorkflow } from '../redteam/index.js'
import { devStore } from './store.js'
import { ensureAnnounceRule } from '../preset-announce.js'
import { openSyncManifest, writeSyncFile } from '../skill-sync.js'
import { ensureBaseSkillDir, ensureDevSkillRule, remapDevSkillNames } from '../preset-foundation.js'

export const name = 'dsh-purge-pro-dev'

export const inject = []

const DEV_PRESET_ID = 'dev'

export function packagePaths() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  return {
    root,
    presets: join(root, 'presets'),
    presetDir: join(root, 'presets', 'dev'),
    skills: join(root, 'skills', 'dev'),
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

export function devDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dev')
}

export function userPresetRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.agent-presets')
}

// 2.0.2-0.41 把 19 篇并成 10 篇：这些文件不再随包发。内容仍是我们写过的那份才删，改过的改名成 .retired。
const RETIRED_DEV_SKILLS = [
  { name: 'dev-planning', hash: 'b4c954db36e15ddb0d90721da165feea8752f1d0277c247bc3a7f74eaa038119' },
  { name: 'dev-requirements', hash: 'caf72d341b8973ffc98ad3c386a4812c71fa452fc426b229ed0ff9625348103c' },
  { name: 'dev-testing', hash: '64f0ee5a512e9724feea134af64a0913b39aad0749fa9dd80a9faa6f2f2dcc38' },
  { name: 'dev-frontend', hash: '345667461cc460b402eee4510fea312d78351ae8a54bde8c32fe280a63e7f28e' },
  { name: 'dev-refactor', hash: '667f652edb083eabf839e01642b4a83c74f5f797d5ce0ac145ce1d0e38c661d1' },
  { name: 'dev-security', hash: '438dda15ffc55e1113c0c1d2367fd390d8c701f0ed08050c963675a517a31d29' },
  { name: 'dev-devops', hash: 'b5d7570c258e0542ca6584c8935643ecd0e47b0f9bd2093021598da637705980' },
  { name: 'dev-docs', hash: 'f9362c5ff8ae1f4d97e7f3c5b4602f8a4aa2f88c3a10a17eb23f5be4d135eee4' },
  { name: 'dev-skill-creator', hash: '8a1c89449006a1d328fb2a5b65834ca3500aa243fadf30962231b29e02cc3eb3' },
]

function skillSyncTargets() {
  const primary = join(devDataDir(), 'skills')
  const dirs = [primary]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'dev', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

export function installBundledSkills() {
  const paths = packagePaths()
  const targets = skillSyncTargets()
  if (!existsSync(paths.skills)) return { action: 'missing', path: targets[0], copied: 0, errors: [] }
  const files = readdirSync(paths.skills).filter((f) => f.endsWith('.md'))
  const errors = []
  let copied = 0
  for (const target of targets) {
    let guard
    try {
      mkdirSync(target, { recursive: true })
      guard = openSyncManifest(target)
    } catch (error) {
      errors.push(`${target}: ${error && error.message ? error.message : String(error)}`)
      continue
    }
    for (const file of files) {
      // 一个文件读写出错（比如同名位置是个目录）不该让其余技能也不同步。
      try {
        const wanted = readFileSync(join(paths.skills, file))
        const dest = join(target, file)
        if (guard.decide(file, dest, wanted) !== 'write') continue
        writeSyncFile(dest, wanted)
        copied += 1
      } catch (error) {
        // 这个文件这次没处理成（多半是没读出来）：告诉清单别把它对应的已装文件当成「不再随包」删掉。
        guard.skip(file)
        errors.push(`${file}: ${error && error.message ? error.message : String(error)}`)
      }
    }
    guard.prune(RETIRED_DEV_SKILLS.map(({ name, hash }) => ({ name: name + '.md', hashes: [hash] })))
    const failed = guard.commit()
    if (failed) errors.push(`sync manifest: ${failed}`)
  }
  return { action: copied > 0 ? 'updated' : 'kept', path: targets[0], copied, targets, errors }
}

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

const BUNDLED_SKILLS_EXPR = "!!js dshHomePath('dev/skills')"

function isSkillsDirLine(line) {
  const text = line.trim().replace(/^-\s*/, '')
  return text === '{{DEV_SKILLS_DIR}}'
    || /[/\\]skills[/\\]dev\/?$/.test(text)
    || /[/\\]dsh-dev-mode[/\\]skills\/?$/.test(text)
}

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

function renderToolNames(text) {
  const src = String(text || '')
  let next = src
  for (const [from, to] of [
    ['`dev_task_done`', '`dev_task_set`'],
    ['dev_task_done ', 'dev_task_set '],
    ['`dev_project_* / dev_task_*', '`dev_project_* / dev_spec_* / dev_task_*'],
    ['dev_artifact_* / dev_commit_* / dev_stats`', 'dev_artifact_* / dev_commit_* / dev_rea_* / dev_stats`'],
  ]) {
    next = next.split(from).join(to)
  }
  if (next === src) return { text: src, changed: false }
  return { text: next, changed: true }
}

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
  result = remapDevSkillNames(text)
  if (result.changed) { text = result.text; repaired.push('skill-names') }
  result = ensureBaseSkillDir(text)
  if (result.changed) { text = result.text; repaired.push('base-skills-dir') }
  result = ensureDevSkillRule(text)
  if (result.changed) { text = result.text; repaired.push('skill-rule') }
  result = ensureAnnounceRule(text)
  if (result.changed) { text = result.text; repaired.push('announce-rule') }
  result = disableUnavailableListAgents(text)
  if (result.changed) { text = result.text; repaired.push('list-agents') }
  result = disableUnavailableWorkflow(text)
  if (result.changed) { text = result.text; repaired.push('workflow') }
  if (text !== raw) writeFileSync(fp, text, 'utf8')
  return { repaired, changed: text !== raw }
}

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
        const listed = disableUnavailableListAgents(readFileSync(fp, 'utf8'))
        const patched = disableUnavailableWorkflow(listed.text)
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
  if (Array.isArray(skillsResult.errors) && skillsResult.errors.length) {
    ctx.logger?.warn?.('dev-mode: 技能同步有 %d 处没做成（其余照常）：%s', skillsResult.errors.length, skillsResult.errors.slice(0, 5).join('；'))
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
        let verified = false
        let current = definition
        for (let round = 0; round < 2; round += 1) {
          if (round === 1) {
            try { installPreset({ force: false, log: () => {}, ctx }) } catch { /* 再自愈一次 */ }
            try { current = buildDefinition() } catch { break }
          }
          await undeclare()
          releaseDeclared = await registry.register(current)
          if (closed) { await undeclare(); return }
          broken = null
          verified = false
          try {
            const row = (await registry.list()).find((p) => p.id === DEV_PRESET_ID)
            if (row !== undefined) {
              verified = true
              broken = row.broken || null
            }
          } catch { /* list 失败：无法确认，不能当作已注册成功 */ }
          if (verified && !broken) break
        }
        writeStatus({
          ok: verified && !broken,
          phase: broken ? 'registered-broken' : (verified ? 'registered' : 'registered-unverified'),
          id: current.id,
          name: current.name,
          plugins: Array.isArray(current.plugins) ? current.plugins.length : -1,
          broken,
        })
        if (broken) ctx.logger?.warn?.('dev-mode: declared but broken: %s', broken)
        else if (verified) ctx.logger?.info?.('dev-mode: declared for mode dropdown: %s', current.name || DEV_PRESET_ID)
        else ctx.logger?.warn?.('dev-mode: declared but unverified (registry.list failed or preset row missing)')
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
