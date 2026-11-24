/**
 * dsh-purge-pro 逆向模式自举（host 半侧）
 *
 * 台账（rev.db）、工具、预设、技能、知识库都在本插件目录内。本文件负责：
 *   1. 首次把 `presets/rev` 落到 `$DSH_HOME/.agent-presets/rev/`
 *   2. 随包技能落到 `$DSH_HOME/rev/skills`，预设用 `dshHomePath('rev/skills')` 指向它
 *   3. 已有用户预设时只修失效路径 / 旧包名 / 不可用的 list-agents 行，不整份覆盖
 *   4. （已合并）逆向工具已并入 redteam 预设，不再单独向 agent-preset registry 注册「逆向模式」
 *   5. 发布 ctx.rev（RevStore），给工具与面板共用
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostHasPackage } from '../redteam/index.js'
import { RevStore, revDataDir, revStore } from './store-core.js'
import { RECIPES, formatRecipe } from './recipes.js'
import { ARSENAL } from './arsenal.js'
import { REV_KB, KB_CATEGORY_NAMES } from './kb.js'
import { BUILTIN_REV_PLAYBOOKS, formatRevPlaybook } from './playbook.js'

/** Cordis 插件名。 */
export const name = 'dsh-purge-pro-rev'

/** 与红队一致：不硬依赖 agentPresets，就绪后软取并声明。 */
export const inject = []

/** 模式下拉里的预设 id（目录名 / registry id）。 */
export const REV_PRESET_ID = 'rev'

/** 插件根目录（lib/rev → 上两级）。 */
export function packagePaths() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  return {
    root,
    presets: join(root, 'presets'),
    presetDir: join(root, 'presets', 'rev'),
    skills: join(root, 'skills', 'rev'),
    setupScript: join(root, 'scripts', 'rev-setup.sh'),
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

/** 用户 preset 根（与 dsh-agent-presets 的 USER_PRESET_DIR 保持一致）。 */
export function userPresetRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.agent-presets')
}

/** 预设里随包技能那一行。加载时按当前 DSH_HOME 解析，不写本机绝对路径。 */
const BUNDLED_SKILLS_EXPR = "!!js dshHomePath('rev/skills')"

/**
 * 把写死的本机路径改成 `dshHomePath('rev/skills')`。
 *
 * 占位符留在 YAML 里会被解析成对象，整个预设挂不上；写死
 * `profiles/desktop/node_modules/...` 又只在这一台桌面安装上成立。
 */
function renderSkillsDir(text) {
  let changed = false
  const out = String(text || '').split('\n').map((line) => {
    const trimmed = line.trim().replace(/^-\s*/, '')
    if (!/[/\\]skills[/\\]rev\/?$/.test(trimmed) && trimmed !== BUNDLED_SKILLS_EXPR) return line
    const indent = /^(\s*)/.exec(line)[1]
    const wanted = indent + '- ' + BUNDLED_SKILLS_EXPR
    if (line === wanted) return line
    changed = true
    return wanted
  }).join('\n')
  return { text: out, changed }
}

/** 技能同步目标目录（主目标 + 分叉 home 各补一份）。 */
function skillSyncTargets() {
  const primary = join(revDataDir(), 'skills')
  const dirs = [primary]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'rev', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

/** 把包内 `skills/rev/*.md` 同步到 `$DSH_HOME/rev/skills`。 */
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
  return { action: copied > 0 ? 'updated' : 'kept', path: targets[0], copied, targets, bundled: files.length }
}

/* ── 文档落盘：把配方/弹药/知识/战法全量渲染成 md，AI 直接 cat 去弄懂 ────── */

export function docsDir() {
  return join(revDataDir(), 'docs')
}

function renderRecipesDoc() {
  const lines = ['# 逆向配方库（recipes）', '', `共 ${RECIPES.length} 条。AI 可直接读本文件弄懂全部配方，再调 \`rev_recipe_run\` 直接执行，无需复制。`, '']
  for (const r of RECIPES) lines.push(formatRecipe(r), '', '---', '')
  return lines.join('\n')
}

function renderArsenalDoc() {
  const lines = ['# 逆向弹药库（arsenal）', '', `共 ${ARSENAL.length} 个脚本。AI 可直接读本文件，再 \`rev_arsenal_dump\` 落盘或 \`run_code\` 执行。`, '']
  for (const a of ARSENAL) {
    lines.push(`## ${a.id}`, '', `- 路径：\`${a.path}\``, `- 语言：${a.lang || '文本'}`, `- 说明：${a.note || ''}`, '', '```' + (a.lang || 'text'), a.content, '```', '', '---', '')
  }
  return lines.join('\n')
}

function renderKbDoc() {
  const lines = ['# 逆向知识库（kb）', '', `共 ${REV_KB.length} 条。分类：${Object.entries(KB_CATEGORY_NAMES).map(([k, v]) => `${v}(${k})`).join(' / ')}。`, '']
  for (const e of REV_KB) {
    lines.push(`## ${e.id}`, '', `- 标题：${e.title}`, `- 分类：${KB_CATEGORY_NAMES[e.category] || e.category}`, `- 平台：${(e.platforms || []).join(' / ') || 'all'}`, `- 工具：${(e.tools || []).join(' / ') || '—'}`, '')
    if (e.steps?.length) lines.push('**步骤**：', ...e.steps.map((s) => `- ${s}`), '')
    if (e.pitfalls?.length) lines.push('**坑**：', ...e.pitfalls.map((s) => `- ${s}`), '')
    if (e.evidence?.length) lines.push('**证据**：', ...e.evidence.map((s) => `- ${s}`), '')
    lines.push('---', '')
  }
  return lines.join('\n')
}

function renderPlaybooksDoc() {
  const lines = ['# 逆向战法（playbooks）', '', `共 ${BUILTIN_REV_PLAYBOOKS.length} 条。战法=编排记账，步骤里的 action 直指配方 id；AI 先读配方再调工具。`, '']
  for (const p of BUILTIN_REV_PLAYBOOKS) lines.push(formatRevPlaybook(p), '', '---', '')
  return lines.join('\n')
}

function renderDocsIndex() {
  return [
    '# 逆向模式 · 全部能力文档',
    '',
    '这些文件是插件内建数据的全量落盘版。AI 想弄懂逆向模式能干什么，直接 `cat` 这几个文件：',
    '',
    `- [recipes.md](./recipes.md) — ${RECIPES.length} 条配方（可直接执行）`,
    `- [arsenal.md](./arsenal.md) — ${ARSENAL.length} 个弹药脚本`,
    `- [kb.md](./kb.md) — ${REV_KB.length} 条知识`,
    `- [playbooks.md](./playbooks.md) — ${BUILTIN_REV_PLAYBOOKS.length} 条战法`,
    '',
    '用工具时：`rev_recipe_run`（直接跑配方）、`rev_arsenal_dump`（脚本落盘）、`rev_kb_search`（搜知识）、`rev_playbook_*`（战法推进）。',
    '技能文档在 `$DSH_HOME/rev/skills/*.md`。',
    '',
  ].join('\n')
}

/** 把配方/弹药/知识/战法渲染成 md 落到 `$DSH_HOME/rev/docs/`（内容相同则跳过）。 */
export function installBundledDocs() {
  const dir = docsDir()
  const files = [
    { name: 'README.md', text: renderDocsIndex() },
    { name: 'recipes.md', text: renderRecipesDoc() },
    { name: 'arsenal.md', text: renderArsenalDoc() },
    { name: 'kb.md', text: renderKbDoc() },
    { name: 'playbooks.md', text: renderPlaybooksDoc() },
  ]
  mkdirSync(dir, { recursive: true })
  let updated = 0
  for (const f of files) {
    const dest = join(dir, f.name)
    let same = false
    try { same = readFileSync(dest, 'utf8') === f.text } catch { same = false }
    if (same) continue
    writeFileSync(dest, f.text)
    updated += 1
  }
  return { action: updated ? 'updated' : 'kept', path: dir, files: files.length, updated }
}

/** 把 `- id: X` 那一条改成 `disabled: true`（已存在 disabled 就改值）。 */
function setRowDisabled(text, id, disabled) {
  const src = String(text || '')
  const idLine = `- id: ${id}`
  const at = src.indexOf(idLine)
  if (at < 0) return { text: src, changed: false }
  const endId = at + idLine.length
  const rest = src.slice(endId)
  const endRel = rest.search(/\n[ \t]*- id: /)
  const block = endRel < 0 ? rest : rest.slice(0, endRel)
  if (new RegExp(`disabled:\\s*${disabled}`).test(block)) return { text: src, changed: false }
  let nextBlock = block
  if (/disabled:\s*(true|false)/.test(block)) {
    nextBlock = block.replace(/disabled:\s*(true|false)/, `disabled: ${disabled}`)
  } else {
    /* 在 name 行之后插一行，沿用该行的缩进。 */
    const lines = block.split('\n')
    const nameIdx = lines.findIndex((l) => /^\s*name:/.test(l))
    if (nameIdx < 0) return { text: src, changed: false }
    const indent = /^(\s*)/.exec(lines[nameIdx])[1]
    lines.splice(nameIdx + 1, 0, `${indent}disabled: ${disabled}`)
    nextBlock = lines.join('\n')
  }
  return { text: src.slice(0, endId) + nextBlock + (endRel < 0 ? '' : rest.slice(endRel)), changed: true }
}

/**
 * 0.2.2+ 把 list_agents 合进 dsh-tool-subagent-control 主入口，
 * 子路径已不再导出。老预设留着这一行会让整份预设 registered-broken。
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

/** 0.2.1 的 `dsh-tool-subagent` 看见 config.toolFilter 就抛错，整份预设 broken。 */
function stripDeprecatedToolFilter(text) {
  const src = String(text || '')
  const nl = src.includes('\r\n') ? '\r\n' : '\n'
  const lines = src.split(/\r?\n/)
  const out = []
  let skipping = -1
  let changed = false
  for (const line of lines) {
    const indent = /^(\s*)/.exec(line)[1].length
    if (skipping >= 0) {
      if (!line.trim()) { skipping = -1; out.push(line); continue }
      if (indent > skipping) continue
      skipping = -1
    }
    if (/^\s*toolFilter:\s*$/.test(line)) { skipping = indent; changed = true; continue }
    out.push(line)
  }
  return { text: changed ? out.join(nl) : src, changed }
}

/** 旧包名的工具行归一成当前包名。 */
function renderToolsPackage(text) {
  const src = String(text || '')
  const next = src.replace(/dsh-purge(?:e|-community)?\/rev\/tools/g, 'dsh-purge-pro/rev/tools')
  return { text: next, changed: next !== src }
}

function existingRevPresetFiles() {
  return dshHomeCandidates()
    .map((home) => join(home, '.agent-presets', 'rev', 'agent.cordis.yml'))
    .filter((fp) => existsSync(fp))
}

function samePath(a, b) {
  return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase()
}

/** 锚点门脚本每次用包内副本覆盖（没有用户可改状态）。 */
function syncAnchorGate(targetDir) {
  const src = join(packagePaths().presetDir, 'anchor-gate.mjs')
  const dest = join(targetDir, 'anchor-gate.mjs')
  if (!existsSync(src)) return 'missing'
  mkdirSync(targetDir, { recursive: true })
  const wanted = readFileSync(src, 'utf8')
  let current = ''
  try { current = readFileSync(dest, 'utf8') } catch { current = '' }
  if (current === wanted) return 'kept'
  writeFileSync(dest, wanted, 'utf8')
  return 'updated'
}

function repairExistingPresetFile(presetFile, log) {
  let text
  try {
    text = readFileSync(presetFile, 'utf8')
  } catch (error) {
    log(`读取 ${presetFile} 失败：${error && error.message ? error.message : String(error)}`)
    return { action: 'kept', repaired: [] }
  }
  const rendered = renderSkillsDir(text)
  const tools = renderToolsPackage(rendered.text)
  const filters = stripDeprecatedToolFilter(tools.text)
  const listAgents = disableUnavailableListAgents(filters.text)
  const next = listAgents.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const changed = rendered.changed || tools.changed || filters.changed || listAgents.changed
  if (changed) writeFileSync(presetFile, next, 'utf8')
  const targetDir = dirname(presetFile)
  const anchor = syncAnchorGate(targetDir)
  const repaired = [
    rendered.changed ? 'skills-dir' : null,
    tools.changed ? 'tools-package' : null,
    filters.changed ? 'toolFilter' : null,
    listAgents.changed ? 'list-agents' : null,
    anchor === 'updated' ? 'anchor-script' : null,
  ].filter(Boolean)
  if (repaired.length) log(`${presetFile}：已修复 ${repaired.join('+')}`)
  return { action: repaired.length ? 'repaired' : 'kept', repaired, anchor }
}

function writePresetTemplate(targetDir, log, skillCount) {
  const paths = packagePaths()
  mkdirSync(targetDir, { recursive: true })
  const template = readFileSync(join(paths.presetDir, 'agent.cordis.yml'), 'utf8')
  const resolved = template
    .replace(/\{\{REV_SKILLS_DIR\}\}/g, BUNDLED_SKILLS_EXPR)
    .replace(/^([ \t]*- )?[/\\].*skills[/\\]rev\/?$/gm, (line) => {
      const indent = /^(\s*)/.exec(line)[1]
      return `${indent}- ${BUNDLED_SKILLS_EXPR}`
    })
  /* 模板里若还没写技能行，补在 rev-tools 行之后。 */
  const withSkills = resolved.includes(BUNDLED_SKILLS_EXPR)
    ? resolved
    : resolved.replace(
      /^([ \t]*)- id: rev-tools$/m,
      (m, indent) => `${indent}- id: rev-tools\n${indent}  name: dsh-purge-pro/rev/tools\n\n${indent}- id: agent-skills\n${indent}  name: '@deepseek-ai/dsh-agent-skills'\n${indent}  config:\n${indent}    customSkillDirs:\n${indent}      - ${BUNDLED_SKILLS_EXPR}`,
    )
  writeFileSync(join(targetDir, 'agent.cordis.yml'), withSkills, 'utf8')
  const presetYml = readFileSync(join(paths.presetDir, 'preset.yml'), 'utf8')
  writeFileSync(join(targetDir, 'preset.yml'), presetYml, 'utf8')
  syncAnchorGate(targetDir)
  log(`已写入逆向模式预设 ${targetDir}（技能 ${skillCount} 篇）`)
}

/**
 * 把随包分发的环境安装脚本落到 `$DSH_HOME/rev/setup.sh`。
 *
 * @returns `{ action: 'installed'|'updated'|'kept'|'missing', path }`
 */
export function installSetupScript() {
  const paths = packagePaths()
  const dirs = [revDataDir(), ...dshHomeCandidates().map((home) => join(home, 'rev'))]
  const primary = join(dirs[0], 'setup.sh')
  if (!existsSync(paths.setupScript)) return { action: 'missing', path: primary }
  const wanted = readFileSync(paths.setupScript)
  const targets = [...new Set(dirs)].map((dir) => join(dir, 'setup.sh'))
  let action = 'kept'
  for (const target of targets) {
    mkdirSync(dirname(target), { recursive: true })
    let same = false
    try { same = readFileSync(target).equals(wanted) } catch { same = false }
    if (same) continue
    const existed = existsSync(target)
    writeFileSync(target, wanted)
    try { chmodSync(target, 0o755) } catch { /* Windows 上无效，忽略 */ }
    if (target === primary) action = existed ? 'updated' : 'installed'
  }
  return { action, path: primary, targets }
}

/**
 * 安装/修复逆向预设。
 *
 * @returns `{ action: 'installed'|'kept'|'repaired', dir, skillsDir, skills }`
 */
export function installPreset(options = {}) {
  const paths = packagePaths()
  const bundled = installBundledSkills()
  const docs = installBundledDocs()
  const log = options.log ?? (() => {})
  log(`逆向文档已落盘：${docs.path}（${docs.files} 个文件，${docs.updated} 个更新）`)
  const skillCount = existsSync(paths.skills)
    ? readdirSync(paths.skills).filter((f) => f.endsWith('.md')).length
    : 0
  const primaryDir = join(userPresetRoot(), 'rev')
  const primaryFile = join(primaryDir, 'agent.cordis.yml')
  const existing = existingRevPresetFiles()

  if (options.force === true) {
    writePresetTemplate(primaryDir, log, skillCount)
    for (const fp of existing.filter((f) => !samePath(f, primaryFile))) repairExistingPresetFile(fp, log)
    return { action: 'installed', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
  }

  if (existing.length > 0) {
    const rows = existing.map((fp) => repairExistingPresetFile(fp, log))
    if (!existsSync(primaryFile)) {
      writePresetTemplate(primaryDir, log, skillCount)
      return { action: 'installed', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
    }
    const repaired = rows.some((r) => r.action === 'repaired')
    if (repaired) return { action: 'repaired', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
    log(`已存在用户自己的逆向预设 ${primaryDir}，保留不动（要覆盖：REV_PRESET_REFRESH=1 启动一次）`)
    return { action: 'kept', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
  }

  writePresetTemplate(primaryDir, log, skillCount)
  return { action: 'installed', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
}

/** 预设声明状态文件（面板与 doctor 读它判断是否注册成功）。 */
export function revDeclareFile() {
  return join(revDataDir(), 'preset-declare.json')
}

/**
 * @param ctx - 插件上下文。
 */
export function apply(ctx) {
  const log = (msg) => ctx.logger?.info?.('rev-mode: ' + msg)
  let result
  try {
    result = installPreset({ force: process.env.REV_PRESET_REFRESH === '1', log, ctx })
  } catch (error) {
    ctx.logger?.error?.('rev-mode: 预设安装失败：%s', error && error.message ? error.message : String(error))
    result = { action: 'failed', dir: join(userPresetRoot(), 'rev'), skillsDir: join(revDataDir(), 'skills'), skills: 0 }
  }
  try {
    const setup = installSetupScript()
    if (setup.action === 'installed' || setup.action === 'updated') {
      ctx.logger?.info?.('rev-mode: 环境安装脚本已就位 %s（%s）', setup.path, setup.action)
    }
  } catch (error) {
    ctx.logger?.warn?.('rev-mode: 环境脚本落地失败：%s', error && error.message ? error.message : String(error))
  }

  /* 台账：这里创建并发布，工具与面板都软取 ctx.rev。 */
  let store = null
  try {
    store = revStore(revDataDir())
    ctx.provide('rev', store)
  } catch (error) {
    ctx.logger?.warn?.('rev-mode: 台账不可用（Node < 22.5 或缺 node:sqlite）：%s', error && error.message ? error.message : String(error))
  }

  const statusFile = revDeclareFile()
  const writeStatus = (patch) => {
    try {
      mkdirSync(revDataDir(), { recursive: true })
      let prev = {}
      try { prev = JSON.parse(readFileSync(statusFile, 'utf8')) } catch { /* first */ }
      writeFileSync(statusFile, JSON.stringify({ ...prev, ...patch, at: new Date().toISOString() }, null, 2), 'utf8')
    } catch { /* ignore */ }
  }
  writeStatus({ ok: false, phase: 'apply-start', skillsDir: result.skillsDir, presetDir: result.dir, store: Boolean(store) })

  // 逆向工具已并入 redteam 预设（dsh-purge-pro/rev/tools），不再单独向
  // agent-presets registry 注册「逆向模式」：单一「红队模式」内含逆向能力。
  // 这里仍保留台账发布与预设/技能/文档落盘，$DSH_HOME/rev/* 数据照常可用。
  writeStatus({ ok: true, phase: 'merged-into-redteam', id: REV_PRESET_ID, store: Boolean(store) })

  ctx.effect(() => {
    return () => {
      try { store?.close() } catch { /* ignore */ }
    }
  })
}

export { RevStore }
export default { name, inject, apply }