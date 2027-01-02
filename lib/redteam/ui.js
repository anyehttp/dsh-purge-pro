import { fileURLToPath } from 'node:url'
import { resolve, join, sep } from 'node:path'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { request as httpsRequest } from 'node:https'
import { dispatch, dispatchAsync } from './store-core.js'
import { checkSkill, officialSkillSummaries, skillLibraryOf, summarizeSkills } from './skill-availability.js'
import {
  maxAgentsOf, maxAgentsSourceOf, saveMaxAgents, DEFAULT_MAX_AGENTS, MAX_AGENTS_LIMIT,
  readSettings, writeSettings,
} from './settings.js'
import { isParked } from './slot-state.js'
import { startClock, clockConfig, claimedAt } from './orchestrator-clock.js'
import { mergeTeamBoardTasks } from './team-board.js'
import {
  loadPlatformConfig, mergeConfigEnv, redteamRoot, envAdaptStatus, markEnvAdaptSkip,
  platformSummary, savePlatformConfig, assignToolkitFolder,
} from './platform-config.js'

const lastTeamTasksByRoot = new Map()
let lastTeamTasks = []

export function resolveRootSessionId(ctx, sessionId) {
  const id = String(sessionId || '')
  if (!id) return id
  let sessions = null
  try { sessions = ctx.get('sessions') } catch { sessions = null }
  if (sessions === undefined || sessions === null || typeof sessions.list !== 'function') return id
  let list = []
  try { list = sessions.list() } catch { return id }
  const byId = new Map()
  for (const s of Array.isArray(list) ? list : []) {
    const sid = s && s.id !== undefined ? String(s.id) : ''
    if (sid) byId.set(sid, s)
  }
  let cur = id
  let lastKnown = id
  for (let guard = 0; guard < 64; guard += 1) {
    const node = byId.get(cur)
    if (node === undefined) {
      return byId.has(id) ? lastKnown : cur
    }
    lastKnown = cur
    const header = node.header
    const parent = header && header.parentSession !== undefined && header.parentSession !== null
      ? String(header.parentSession)
      : ''
    if (!parent) return cur
    if (parent === cur) return cur
    cur = parent
  }
  return cur
}

function dshHomeOf() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME
  return join(homedir(), '.dsh')
}

function dshHomeCandidates() {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  push(process.env.DSH_HOME)
  push(join(homedir(), '.dsh'))
  return out
}

function resolvePluginSkillsDir() {
  const candidates = []
  try {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    candidates.push(join(root, 'skills', 'redteam'))
  } catch { /* ignore */ }
  try {
    candidates.push(resolve(fileURLToPath(new URL('../../skills/redteam/', import.meta.url))))
  } catch { /* ignore */ }
  for (const home of dshHomeCandidates()) {
    candidates.push(join(home, 'redteam', 'skills'))
    for (const profile of ['desktop', 'web', 'headless']) {
      candidates.push(join(home, 'profiles', profile, 'node_modules', 'dsh-purge-pro', 'skills', 'redteam'))
    }
  }
  for (const raw of candidates) {
    if (!raw) continue
    try {
      if (!existsSync(raw)) continue
      const real = realpathSync(raw)
      const md = readdirSync(real).filter((f) => f.endsWith('.md'))
      if (md.length > 0 || /skills[/\\]redteam$/i.test(real) || /[/\\]skills$/i.test(real)) return real
    } catch { /* try next */ }
  }
  return null
}

const PLUGIN_SKILLS_DIR = resolvePluginSkillsDir()

function readOfficialSkill(name) {
  if (typeof name !== 'string' || name.length === 0) return { ok: false, error: 'name required' }
  const found = officialSkillSummaries().find((skill) => skill.name === name)
  if (!found) return { ok: false, error: 'skill not found: ' + name }
  return {
    ok: true,
    name: found.name,
    description: found.description,
    whenToUse: '',
    provider: 'dsh',
    source: 'official',
    path: found.path,
    content: found.content,
    library: 'official',
  }
}

function officialCatalogItems() {
  return officialSkillSummaries().map((skill) => ({
    name: skill.name,
    description: skill.description,
    whenToUse: '',
    provider: 'dsh',
    source: 'official',
    dir: skill.resourceBase && skill.resourceBase.path,
    path: skill.path,
    modelInvocable: true,
    userInvocable: true,
    fromPlugin: false,
    library: 'official',
    availability: 'listed',
    problems: [],
    needs_user: [],
  }))
}

function withBothLibraries(payload) {
  if (!payload || payload.ok === false || !Array.isArray(payload.items)) return payload
  const redteam = payload.items.map((item) => Object.assign({ library: 'redteam' }, item, {
    library: item.library === 'official' ? 'official' : 'redteam',
  }))
  const seen = new Set(redteam.filter((item) => item.library === 'official').map((item) => item.name))
  const official = officialCatalogItems().filter((item) => !seen.has(item.name))
  const items = redteam.concat(official)
  return Object.assign({}, payload, {
    items,
    total: items.length,
    libraries: {
      redteam: items.filter((item) => item.library !== 'official').length,
      official: items.filter((item) => item.library === 'official').length,
    },
  })
}
const sameDir = (a, b) => {
  if (a === null || b === null) return false
  try {
    const left = existsSync(a) ? realpathSync(a) : resolve(a)
    const right = existsSync(b) ? realpathSync(b) : resolve(b)
    return left === right
  } catch {
    try { return resolve(a) === resolve(b) } catch { return false }
  }
}

export const name = 'dsh-purge-pro-redteam-ui'

export const inject = ['redteam', 'webServer']

const MAX_BODY_BYTES = 8 * 1024 * 1024


function run(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    let child
    try {
      const cwd = typeof options.cwd === 'string' && options.cwd !== '' && existsSync(options.cwd) ? options.cwd : undefined
      const isWin = process.platform === 'win32'
      const needsShim = isWin && /^(npm|npx|pnpm|pnpx|yarn)$/i.test(command)
      child = spawn(needsShim ? `${command}.cmd` : command, args, {
        cwd,
        env: options.env || process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: needsShim,
        windowsHide: isWin,
        detached: !isWin,
      })
    } catch (error) {
      resolvePromise({ code: -1, stdout: '', stderr: error && error.message ? error.message : String(error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const CHILD_IO_CAP = 1 << 20 // 子进程 stdout/stderr 各 1MB 上限,防失控子进程 OOM 宿主
    const done = (value) => { if (!settled) { settled = true; resolvePromise(value) } }
    const cleanupPipes = () => {
      try { child.stdout.removeAllListeners(); child.stderr.removeAllListeners() } catch { /* ignore */ }
      try { child.stdout.destroy(); child.stderr.destroy() } catch { /* ignore */ }
    }
    const killTree = () => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      try {
        if (process.platform === 'win32' && child.pid) {
          execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
            stdio: 'ignore', windowsHide: true, timeout: 2000,
          })
        } else if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL') } catch { /* 不是 group leader,忽略 */ }
        }
      } catch { /* taskkill 失败也无所谓,child.kill 已先触发 */ }
    }
    const timer = setTimeout(() => {
      killTree()
      cleanupPipes()
      done({ code: -1, stdout: stdout, stderr: stderr, timedOut: true })
    }, Math.max(Number(options.timeoutMs) || 30000, 1000))
    child.stdout.on('data', (c) => {
      if (settled) return
      if (stdout.length + c.length > CHILD_IO_CAP) {
        killTree()
        clearTimeout(timer); cleanupPipes()
        done({ code: -1, stdout, stderr, oversize: 'stdout' }); return
      }
      stdout += c.toString('utf8')
    })
    child.stderr.on('data', (c) => {
      if (settled) return
      if (stderr.length + c.length > CHILD_IO_CAP) {
        killTree()
        clearTimeout(timer); cleanupPipes()
        done({ code: -1, stdout, stderr, oversize: 'stderr' }); return
      }
      stderr += c.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer); cleanupPipes()
      done({ code: -1, stdout: stdout, stderr: String((error && error.message) || error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer); cleanupPipes()
      done({ code: code === null ? -1 : code, stdout: stdout, stderr: stderr })
    })
  })
}

function pluginIdentity(ctx) {
  const store = ctx.redteam
  const info = store && store.plugin ? store.plugin : null
  return {
    name: (info && info.name) || 'dsh-purge-pro',
    version: (info && info.version) || null,
    description: (info && info.description) || '',
    homepage: (info && info.homepage) || null,
  }
}

function profileDirOf(ctx) {
  try {
    const raw = ctx && typeof ctx.baseUrl === 'string' ? ctx.baseUrl : ''
    if (raw) return raw.startsWith('file://') ? fileURLToPath(raw) : raw
  } catch { /* 忽略：转换失败走兜底路径 */ }
  return join(dshHomeOf(), 'profiles', 'web')
}

function handlePlatformOp(store, request) {
  const op = request && request.op
  if (op !== 'platformConfigGet' && op !== 'platformConfigSave' && op !== 'platformAssignToolkit'
    && op !== 'platformEnvAdaptStatus' && op !== 'platformEnvAdaptSkip') {
    return undefined
  }
  const root = (store && store.root) || redteamRoot()
  if (op === 'platformEnvAdaptStatus') return Object.assign({ ok: true }, envAdaptStatus(root))
  if (op === 'platformEnvAdaptSkip') {
    return Object.assign({ ok: true }, markEnvAdaptSkip(root, request.skip === undefined ? true : !!request.skip))
  }
  if (op === 'platformConfigGet') return platformSummary(root)
  if (op === 'platformConfigSave') {
    savePlatformConfig(request.config || {}, root)
    return platformSummary(root)
  }
  return assignToolkitFolder(request.dir, root)
}

function readProfilePackage(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch { return null }
}

function packageManagerOf(dir) {
  if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return 'pnpm'
  return 'npm'
}



function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const done = (fn, arg) => { if (!settled) { settled = true; fn(arg) } }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        const err = new Error('request body too large')
        done(reject, err)
        try { req.destroy(err) } catch { /* 忽略 */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => done(resolve, Buffer.concat(chunks).toString('utf8')))
    req.on('error', (err) => done(reject, err))
  })
}

function selfAddressSet() {
  const norm = (a) => String(a || '').replace(/^::ffff:/i, '')
  const set = new Set(['127.0.0.1', '::1', '::', '0.0.0.0'])
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const it of list || []) {
        if (it && it.address) set.add(norm(it.address))
      }
    }
  } catch { /* 取不到网卡就只认回环 */ }
  return { has: (a) => set.has(norm(a)) }
}

const APP_ORIGIN_RE = /^(app|file|blob|data|about|chrome-extension|moz-extension|ms-browser-extension|tauri|capacitor|ionic):/i

function logCorsReject(req, detail) {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const dir = join(home, 'redteam')
    mkdirSync(dir, { recursive: true })
    const line = [new Date().toISOString(), detail.path || '', 'remote=' + detail.remote,
      'host=' + detail.host, 'origin=' + (detail.origin === undefined ? '(none)' : String(detail.origin)),
      'site=' + (detail.site || '')].join('\t')
    writeFileSync(join(dir, 'cors-reject.log'), line + '\n', { encoding: 'utf8', flag: 'a' })
  } catch { /* 记日志失败不影响拒绝 */ }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

let skillAvailabilityCache = null
const SKILL_AVAILABILITY_TTL_MS = 30000

function softService(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') return ctx.get(name)
  } catch { /* not injected */ }
  try {
    return ctx[name]
  } catch { /* proxy throw */ }
  return undefined
}

async function skillAvailabilityOf(skillsSvc, list, scope, force) {
  const now = Date.now()
  const scopeSig = scope == null ? '' : String(scope)
  if (!force && skillAvailabilityCache !== null
    && now - skillAvailabilityCache.at < SKILL_AVAILABILITY_TTL_MS
    && skillAvailabilityCache.size === list.length
    && skillAvailabilityCache.scope === scopeSig) {
    return { at: skillAvailabilityCache.at, cached: true, byName: skillAvailabilityCache.byName }
  }
  const rootsWith = new Map()
  for (const x of list) {
    const dir = x.resourceBase && x.resourceBase.kind === 'directory' ? x.resourceBase.path : null
    if (dir === null) continue
    if (!rootsWith.has(x.name)) rootsWith.set(x.name, [])
    if (!rootsWith.get(x.name).includes(dir)) rootsWith.get(x.name).push(dir)
  }
  const byName = new Map()
  for (const summary of list) {
    let def
    try {
      def = skillsSvc && typeof skillsSvc.get === 'function'
        ? await skillsSvc.get(summary.name, { scope })
        : undefined
    } catch { def = undefined }
    const path = def && typeof def.path === 'string'
      ? def.path
      : (summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null)
    const root = summary.resourceBase && summary.resourceBase.kind === 'directory' ? summary.resourceBase.path : null
    const verdict = checkSkill({ name: summary.name, content: def && def.content, path, root },
      { env: mergeConfigEnv(process.env, loadPlatformConfig(redteamRoot())), sameNameIn: rootsWith.get(summary.name) || [] })
    byName.set(summary.name, verdict)
  }
  skillAvailabilityCache = { at: now, scope: scope == null ? '' : String(scope), size: list.length, byName }
  return { at: now, cached: false, byName }
}

async function handleSkillOp(ctx, request) {
  if (request.op !== 'skillCatalog' && request.op !== 'skillRead') return undefined

  const skillsSvc = softService(ctx, 'skills')
  const presetsSvc = softService(ctx, 'agentPresets')

  let scope = null
  let registryReady = false
  if (skillsSvc && typeof skillsSvc.list === 'function' && presetsSvc) {
    const standing = presetsSvc.standingKeyFor
    if (typeof standing === 'function') {
      try {
        scope = await standing.call(presetsSvc, 'redteam')
        registryReady = scope != null
      } catch {
        registryReady = false
      }
    }
  }

  if (!registryReady) {
    return withBothLibraries(handleSkillOpFromPluginDir(request))
  }

  if (request.op === 'skillCatalog') {
    let list = []
    try {
      list = await skillsSvc.list({ scope })
    } catch {
      list = []
    }
    if (!Array.isArray(list) || list.length === 0) {
      return withBothLibraries(handleSkillOpFromPluginDir(request))
    }
    const redteamList = list.filter((s) => skillLibraryOf(s) !== 'official')
    const availability = await skillAvailabilityOf(skillsSvc, redteamList, scope, request.refresh === true)
    const pluginDir = resolvePluginSkillsDir()
    const bySource = new Map()
    const byDir = new Map()
    const items = list.map((s) => {
      const dir = s.resourceBase && s.resourceBase.kind === 'directory' ? s.resourceBase.path : null
      const name = dir === null ? '(非文件系统来源)' : dir
      byDir.set(name, (byDir.get(name) || 0) + 1)
      bySource.set(s.source, (bySource.get(s.source) || 0) + 1)
      const library = skillLibraryOf(s) === 'official' ? 'official' : 'redteam'
      const avail = availability.byName.get(s.name)
      return {
        name: s.name,
        description: s.description,
        whenToUse: s.whenToUse || '',
        category: s.category || '',
        provider: s.provider,
        source: s.source,
        dir: dir,
        modelInvocable: s.invocation ? s.invocation.modelInvocable !== false : true,
        userInvocable: s.invocation ? s.invocation.userInvocable !== false : true,
        fromPlugin: sameDir(dir, pluginDir),
        library,
        availability: library === 'official' ? 'listed' : (avail ? avail.status : 'unknown'),
        problems: library === 'official' ? [] : (avail ? avail.problems : ['未检查']),
        needs_user: library === 'official' ? [] : (avail ? avail.needs_user : []),
      }
    })
    const availSummary = summarizeSkills(Array.from(availability.byName.values()))
    return withBothLibraries({
      ok: true,
      total: items.length,
      fromPlugin: items.filter((x) => x.fromPlugin).length,
      availability: {
        summary: availSummary,
        checked_at: availability.at,
        cached: availability.cached,
        broken: Array.from(availability.byName.values()).filter((x) => x.status === 'broken')
          .map((x) => ({ name: x.name, problems: x.problems, needs_user: x.needs_user })),
        note: '可用性 = 技能文件存在且正文能加载。缺工具、缺密钥、VPS 占位符记在缺口里，不把整条技能标成不可用。',
      },
      bySource: Array.from(bySource, ([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
      byDir: Array.from(byDir, ([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
      note: '红队技能和官方技能分开。红队技能才做工具路径检查；官方技能在 $DSH_HOME/skills，由宿主按任务调用。',
      items,
    })
  }
  if (request.library === 'official') return readOfficialSkill(request.name)
  if (typeof request.name !== 'string' || request.name.length === 0) {
    return { ok: false, error: 'name required' }
  }
  try {
    const skill = await skillsSvc.get(request.name, { scope })
    if (skill !== undefined) {
      return {
        ok: true,
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse || '',
        category: skill.category || '',
        provider: skill.provider,
        source: skill.source,
        path: skill.path || null,
        content: skill.content || '',
      }
    }
  } catch { /* fall through */ }
  return handleSkillOpFromPluginDir(request)
}

function handleSkillOpFromPluginDir(request) {
  const dir = resolvePluginSkillsDir() || PLUGIN_SKILLS_DIR
  if (!dir || !existsSync(dir)) {
    return { ok: false, error: '本包 skills/redteam 目录不存在，且宿主 skills 服务不可用' }
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'))
  const parseMeta = (text) => {
    const out = { description: '', whenToUse: '', category: '' }
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    if (!m) {
      const first = String(text || '').split(/\r?\n/).find((l) => l.trim()) || ''
      out.description = first.replace(/^#\s*/, '').trim()
      return out
    }
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(\w+)\s*:\s*(.*)$/.exec(line)
      if (!kv) continue
      if (kv[1] === 'description') out.description = kv[2].trim().replace(/^['"]|['"]$/g, '')
      if (kv[1] === 'when_to_use' || kv[1] === 'whenToUse') out.whenToUse = kv[2].trim().replace(/^['"]|['"]$/g, '')
      if (kv[1] === 'category') out.category = kv[2].trim().replace(/^['"]|['"]$/g, '')
    }
    return out
  }
  const cfg = loadPlatformConfig(redteamRoot())
  const checkEnv = mergeConfigEnv(process.env, cfg)

  if (request.op === 'skillCatalog') {
    const byName = new Map()
    const items = files.map((file) => {
      const name = file.replace(/\.md$/i, '')
      const path = join(dir, file)
      let description = ''
      let whenToUse = ''
      let category = ''
      let content = ''
      try {
        content = readFileSync(path, 'utf8')
        const meta = parseMeta(content)
        description = meta.description
        whenToUse = meta.whenToUse
        category = meta.category
      } catch { /* ignore */ }
      const verdict = checkSkill(
        { name, content, path, root: dir },
        { env: checkEnv },
      )
      byName.set(name, verdict)
      return {
        name,
        description,
        whenToUse,
        category,
        provider: 'dsh-purge-pro',
        source: 'plugin',
        dir,
        modelInvocable: true,
        userInvocable: true,
        fromPlugin: true,
        library: 'redteam',
        availability: verdict.status,
        problems: verdict.problems,
        needs_user: verdict.needs_user,
      }
    }).sort((a, b) => a.name.localeCompare(b.name))
    const availSummary = summarizeSkills(Array.from(byName.values()))
    return withBothLibraries({
      ok: true,
      total: items.length,
      fromPlugin: items.length,
      availability: {
        summary: availSummary,
        checked_at: Date.now(),
        cached: false,
        broken: Array.from(byName.values()).filter((x) => x.status === 'broken')
          .map((x) => ({ name: x.name, problems: x.problems, needs_user: x.needs_user })),
        note: '按本包技能文件自检（含环境适配 config.json）。工具路径、密钥和 VPS 占位符只记在缺口里，不把整条技能标成不可用。',
      },
      bySource: [{ key: 'plugin', n: items.length }],
      byDir: [{ key: dir, n: items.length }],
      note: '本包 skills/redteam 共 ' + items.length + ' 个技能；可用性已按正文与本机配置检查。',
      items,
    })
  }
  if (request.library === 'official') return readOfficialSkill(request.name)
  if (typeof request.name !== 'string' || request.name.length === 0) {
    return { ok: false, error: 'name required' }
  }
  if (/[\/\\]/.test(request.name) || request.name.includes('..')) {
    return { ok: false, error: 'invalid skill name' }
  }
  const file = join(dir, request.name.endsWith('.md') ? request.name : (request.name + '.md'))
  let realFile
  let realDir
  try {
    realDir = realpathSync(dir)
    realFile = realpathSync(file)
  } catch {
    return { ok: false, error: 'skill not found: ' + request.name }
  }
  if (realFile !== realDir && !realFile.startsWith(realDir.endsWith(sep) ? realDir : realDir + sep)) {
    return { ok: false, error: 'invalid skill name' }
  }
  if (!existsSync(file)) return { ok: false, error: 'skill not found: ' + request.name }
  let content = ''
  try { content = readFileSync(file, 'utf8') } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) }
  }
  const meta = parseMeta(content)
  return {
    ok: true,
    name: request.name.replace(/\.md$/i, ''),
    description: meta.description,
    whenToUse: meta.whenToUse,
    category: meta.category,
    provider: 'dsh-purge-pro',
    source: 'plugin',
    path: file,
    content,
  }
}

export async function handleOrchestratorOp(ctx, request) {
  if (request.op !== 'orchestratorSettings' && request.op !== 'setOrchestratorSettings') return undefined
  const root = (() => { try { return ctx.redteam.root } catch { return undefined } })()
  const snapshot = () => {
    const clock = clockConfig(readSettings(root))
    return { board: true, clockMinutes: clock.minutes }
  }
  if (request.op === 'orchestratorSettings') return Object.assign({ ok: true }, snapshot())
  const patch = {}
  if (request.stallMinutes !== undefined) {
    const n = Number(request.stallMinutes)
    patch.stallMinutes = Number.isFinite(n) && n > 0
      ? Math.min(Math.max(Math.round(n), 1), 240)
      : 0
  }
  try {
    writeSettings(root, patch)
  } catch (error) {
    return { ok: false, error: '保存失败：' + (error && error.message ? error.message : String(error)) }
  }
  return Object.assign({ ok: true }, snapshot())
}

function sessionRowsOf(sessions) {
  return sessions.list().map((s) => {
    const header = s && s.header ? s.header : {}
    return {
      id: String(s && s.id !== undefined ? s.id : header.id || ''),
      parentId: header.parentSession ? String(header.parentSession) : null,
      preset: header.agentPreset ? String(header.agentPreset) : '',
      title: header.title ? String(header.title) : '',
    }
  })
}

function sessionEngagement(store, rootId, requested) {
  try {
    if (store && typeof store.sessionBinding === 'function') {
      const bound = store.sessionBinding(rootId)
      if (typeof bound === 'string' && bound) return bound
    } else if (store && typeof store.activeEngagementId === 'function') {
      const active = store.activeEngagementId()
      if (typeof active === 'string' && active) return active
    }
  } catch { /* use the safe fallback below */ }
  return requested || ''
}

export async function handleTeamBoardOp(ctx, request) {
  if (request.op !== 'teamBoard') return undefined
  const sessions = ctx.get('sessions')
  const projections = ctx.get('sessionProjections')
  if (sessions === undefined || sessions === null || typeof sessions.list !== 'function') {
    return { ok: false, error: 'sessions 注册表不可用', sessions: [], tasks: [] }
  }

  let rows = []
  try {
    rows = sessionRowsOf(sessions)
  } catch (error) {
    return {
      ok: false,
      error: '列会话失败：' + (error && error.message ? error.message : String(error)),
      sessions: [],
      tasks: [],
    }
  }
  const roots = rows.filter((row) => row.id && !row.parentId)
  const store = (() => { try { return ctx.redteam } catch { return undefined } })()
  const requestedEngagement = typeof request.engagement === 'string' && request.engagement.trim()
    ? request.engagement.trim()
    : ''
  const selectedRoot = typeof request.session === 'string' && request.session.trim() !== ''
    ? resolveRootSessionId(ctx, request.session.trim())
    : ''
  if (selectedRoot && !roots.some((root) => root.id === selectedRoot)) {
    lastTeamTasksByRoot.delete(selectedRoot)
    lastTeamTasks = Array.from(lastTeamTasksByRoot.values()).flat()
    return {
      ok: false,
      error: 'session 不存在或不是可见根会话',
      root_sessions: [],
      tasks: [],
      sessions: rows.filter((row) => row.id),
      failures: [],
    }
  }
  const boundEngagementOf = (rootId) => {
    try {
      if (store && typeof store.sessionBinding === 'function') return store.sessionBinding(rootId) || ''
    } catch { /* treat an unreadable binding as absent */ }
    return ''
  }
  const candidateRoots = selectedRoot ? roots.filter((root) => root.id === selectedRoot) : roots
  const visibleRoots = candidateRoots.filter((root) => {
    const bound = boundEngagementOf(root.id)
    return !requestedEngagement || !bound || bound === requestedEngagement
  })
  const tasks = []
  const reports = []
  const failures = []

  for (const root of visibleRoots) {
    let state = null
    try {
      const live = typeof sessions.get === 'function' ? sessions.get(root.id) : null
      state = live && projections && typeof projections.stateOf === 'function'
        ? projections.stateOf(live, 'agentTeam')
        : null
    } catch {
      state = null
    }
    if (!state || typeof state !== 'object') continue
    if (state.failure) {
      failures.push({ root: root.id, failure: String(state.failure) })
      continue
    }
    if (state.enabled !== true) continue
    const engagement = sessionEngagement(store, root.id, requestedEngagement)
    for (const task of Array.isArray(state.tasks) ? state.tasks : []) {
      if (!task) continue
      tasks.push({
        id: String(task.id || ''),
        root: root.id,
        engagement,
        subject: String(task.subject || ''),
        description: String(task.description || ''),
        status: String(task.status || 'pending'),
        ownerId: task.ownerId ? String(task.ownerId) : null,
        ownerName: task.ownerName ? String(task.ownerName) : null,
        blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy.map(String) : [],
        writeScopes: Array.isArray(task.writeScopes) ? task.writeScopes.map(String) : [],
        revision: Number(task.revision) || 0,
      })
    }
    if (store && engagement && typeof store.latestAgentReports === 'function') {
      try {
        const rowsForRoot = store.latestAgentReports(engagement, root.id, {
          limit: 200,
          byTask: true,
        })
        for (const report of Array.isArray(rowsForRoot) ? rowsForRoot : []) {
          reports.push(Object.assign({}, report, { root: root.id, engagement }))
        }
      } catch { /* missing/old report tables should not hide the board */ }
    }
  }

  const rootPath = (() => { try { return store && store.root } catch { return undefined } })()
  const clockMinutes = clockConfig(readSettings(rootPath)).minutes
  const staleMs = clockMinutes > 0 ? clockMinutes * 60 * 1000 : 0
  const merged = mergeTeamBoardTasks(tasks, reports, {
    staleMs,
    claimedAt: (task) => claimedAt(task),
  }).filter((task) => task.status !== 'deleted')
  const visibleRootIds = new Set(visibleRoots.map((root) => root.id))
  for (const rootId of visibleRootIds) {
    lastTeamTasksByRoot.set(rootId, merged.filter((task) => task.root === rootId))
  }
  if (!selectedRoot && !requestedEngagement) {
    const liveRootIds = new Set(roots.map((root) => root.id))
    for (const rootId of Array.from(lastTeamTasksByRoot.keys())) {
      if (!liveRootIds.has(rootId)) lastTeamTasksByRoot.delete(rootId)
    }
  }
  lastTeamTasks = Array.from(lastTeamTasksByRoot.values()).flat()
  const engagementValues = Array.from(new Set(tasks.map((task) => task.engagement).filter(Boolean)))
  return {
    ok: true,
    engagement: engagementValues.length === 1
      ? engagementValues[0]
      : (requestedEngagement && visibleRoots.length ? requestedEngagement : null),
    root_sessions: visibleRoots.map((root) => root.id),
    tasks: merged,
    sessions: rows.filter((row) => row.id),
    failures,
    note: merged.length === 0
      ? '红队会话还没启用共享任务板，或者这一轮没有派任务。'
      : '按“最需要人”排序；stage 是官方任务状态与本插件回报合并后的唯一结论。',
  }
}

async function handleAgentsOp(ctx, request) {
  if (request.op !== 'agentsStatus' && request.op !== 'setAgentsMax') return undefined
  const root = (() => { try { return ctx.redteam.root } catch { return undefined } })()
  if (request.op === 'setAgentsMax') {
    const next = saveMaxAgents(root, request.max)
    return {
      ok: true, max: next, source: 'settings', limit: MAX_AGENTS_LIMIT,
      note: '已保存为 ' + next + ' 个并发执行智能体，**立即生效**（派活时按新值放行，不用重启 dsh web）。',
    }
  }
  const max = maxAgentsOf(root, process.env)
  const subagents = ctx.get('subagents')
  const sessions = ctx.get('sessions')
  if (subagents === undefined || subagents === null || sessions === undefined || sessions === null || typeof sessions.list !== 'function') {
    return { ok: false, error: 'subagents / sessions 注册表不可用：读不到并发占用。', max }
  }
  const children = []
  try {
    const roots = sessions.list().filter((s) => {
      const header = s && s.header
      if (!header) return false
      const origin = String(header.origin || '').toLowerCase()
      if (origin === 'subagent' || origin === 'teammate' || origin === 'delegate') return false
      return Number(header.delegationDepth ?? 0) <= 0
    })
    for (const root of roots) {
      try {
        const kids = await subagents.listChildren(root.id)
        for (const k of Array.isArray(kids) ? kids : []) {
          if (k && k.kind === 'child') children.push({ id: String(k.id), parent: String(root.id), label: k.label || String(k.id), activity: k.activity, mode: k.mode })
        }
      } catch { /* 单个会话读不到就跳过 */ }
    }
  } catch (error) {
    return { ok: false, error: '列子会话失败：' + (error && error.message ? error.message : String(error)), max }
  }
  const runningRows = []
  const parkedRows = []
  for (const c of children) {
    if (c.activity !== 'running') continue
    if (isParked(c.parent, c.id)) parkedRows.push({ parent: c.parent, label: c.label, activity: c.activity, mode: c.mode })
    else runningRows.push({ parent: c.parent, label: c.label, activity: c.activity, mode: c.mode })
  }
  return {
    ok: true, max, used: runningRows.length, free: Math.max(max - runningRows.length, 0),
    running: runningRows.slice(0, 20), total_children: children.length,
    parked: parkedRows.length, parked_labels: parkedRows.map((p) => p.label).slice(0, 20),
    source: maxAgentsSourceOf(root, process.env),
    limit: MAX_AGENTS_LIMIT,
    default_max: DEFAULT_MAX_AGENTS,
    note: '同一会话（靶标）同时最多 ' + max + ' 个执行智能体；默认顺序派活。'
      + (parkedRows.length ? '（另有 ' + parkedRows.length + ' 个在等人给资源，已让出名额）' : ''),
  }
}

async function handleUpdateOp(ctx, request) {
  if (!['version', 'updateCheck', 'updateApply'].includes(request.op)) return undefined
  const pkg = pluginIdentity(ctx)
  return {
    ok: false,
    sealed: true,
    current: pkg.version,
    plugin: pkg,
    latest: null,
    updateAvailable: false,
    localAhead: false,
    install: { mode: 'sealed', packageManager: null },
    blockers: [],
    notes: ['私有固定版本，更新已关闭。'],
    error: '私有固定版本，更新已关闭',
    running_agents: [],
  }
}


export function apply(ctx) {
  const store = ctx.redteam

  ctx.effect(() => {
    const root = (() => { try { return store && store.root } catch { return undefined } })()
    const dispose = startClock(
      ctx,
      () => lastTeamTasks,
      () => clockConfig(readSettings(root)),
    )
    return () => { try { dispose() } catch { /* already disposed */ } }
  }, 'dsh-purge-pro: orchestrator clock')

  try {
    if (!ctx.__dshpEnvAdaptPreStep) {
      ctx.__dshpEnvAdaptPreStep = true
      const root = store && store.root ? store.root : redteamRoot()
      const hook = async (payload, next) => {
        try {
          const agent = payload && payload.agent
          const header = agent && agent.session && agent.session.header
          const preset = header && header.agentPreset
          if (preset === 'redteam') {
            const turn = Number(payload && payload.turn) || 0
            const step = Number(payload && payload.step) || 0
            if (turn <= 1 && step <= 1) {
              const status = envAdaptStatus(root)
              if (!status.ready) {
                return {
                  kind: 'reject',
                  reason: status.message
                    || '环境未适配：请打开 dsh-purge-pro → 环境适配配置工具，或确认暂不配置后再发送。',
                  messages: [],
                }
              }
            }
          }
        } catch { /* 门禁异常不阻断 */ }
        return next()
      }
      ctx.effect(() => {
        let installed = false
        let disposer = null
        const install = () => {
          if (installed) return
          try {
            disposer = ctx.on('agent/pre-step', hook, { global: true, prepend: true })
            installed = true
          } catch { /* ignore */ }
        }
        install()
        queueMicrotask(install)
        const timer = setTimeout(install, 800)
        return () => {
          clearTimeout(timer)
          try { if (typeof disposer === 'function') disposer() } catch { /* ignore */ }
          delete ctx.__dshpEnvAdaptPreStep
        }
      })
    }
  } catch { /* ignore */ }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/redteam/api',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'POST only' })
        return
      }
      // 只收 JSON：跨站 <form>/text/plain 这类"简单请求"无法命中本接口，也不给 CORS 预检任何机会。
      const ctype = typeof req.headers['content-type'] === 'string'
        ? req.headers['content-type'].split(';')[0].trim().toLowerCase()
        : ''
      if (ctype !== 'application/json') {
        sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' })
        return
      }
      const remote = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : ''
      const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
      const host = typeof req.headers.host === 'string' ? req.headers.host : ''
      const hostLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
      const selfAddrs = selfAddressSet()
      // 拆 authority 成 hostname/port；IPv6 字面量去括号后比较。
      const authority = (value) => {
        const s = String(value || '').trim().toLowerCase()
        let hostname = s
        let port = ''
        if (s.startsWith('[')) {
          const end = s.indexOf(']')
          if (end > 0) { hostname = s.slice(1, end); port = s.slice(end + 1).replace(/^:/, '') }
        } else {
          const i = s.lastIndexOf(':')
          if (i > 0 && /^\d+$/.test(s.slice(i + 1))) { hostname = s.slice(0, i); port = s.slice(i + 1) }
        }
        return { hostname, port }
      }
      const effectivePort = (port, protocol) => {
        if (protocol === 'https:') return port === '443' ? '' : port
        if (protocol === 'http:') return port === '80' ? '' : port
        return port
      }
      const hostAuth = authority(host)
      // Host 必须落在本机名字/本机地址上：拒绝 Host=攻击者域名 的 DNS rebinding，也拒绝反代/局域网伪造 Host。
      const hostOk = host !== '' && (hostLocal || hostAuth.hostname === 'tauri.localhost' || selfAddrs.has(hostAuth.hostname))
      const origin = req.headers.origin
      const originText = typeof origin === 'string' ? origin.trim() : ''
      const originMissing = origin === undefined || originText === ''
      const nullOrigin = originText === 'null'
      const appOrigin = APP_ORIGIN_RE.test(originText)
      const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].trim().toLowerCase() : ''
      const selfConn = loopback || selfAddrs.has(remote)
      const originOk = (() => {
        if (!hostOk) return false
        if (fetchSite === 'cross-site') return false
        if (originMissing) return selfConn            // curl / 桌面外壳等非浏览器客户端；浏览器跨站 POST 必带 Origin
        if (nullOrigin) return false                  // 沙箱 iframe / data: 页面的 Origin: null
        if (appOrigin) return selfConn                // Tauri / Electron 自定义 scheme 外壳
        let originUrl = null
        try { originUrl = new URL(originText) } catch { return false }
        if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
        const originHostname = originUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '')
        if (originHostname !== hostAuth.hostname) return false
        return (originUrl.port || '') === effectivePort(hostAuth.port, originUrl.protocol)
      })()
      if (!originOk) {
        logCorsReject(req, {
          path: '/redteam/api', remote, host, origin,
          site: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : '',
        })
        sendJson(res, 403, { ok: false, error: 'cross-origin request rejected' })
        return
      }
      try {
        const raw = await readBody(req)
        const request = raw.trim() ? JSON.parse(raw) : {}
        const platformResult = handlePlatformOp(store, request)
        if (platformResult !== undefined) {
          sendJson(res, 200, platformResult)
          return
        }
        const agentsResult = await handleAgentsOp(ctx, request)
        if (agentsResult !== undefined) {
          sendJson(res, 200, agentsResult)
          return
        }
        const boardResult = await handleTeamBoardOp(ctx, request)
        if (boardResult !== undefined) {
          sendJson(res, 200, boardResult)
          return
        }
        const orchResult = await handleOrchestratorOp(ctx, request)
        if (orchResult !== undefined) {
          sendJson(res, 200, orchResult)
          return
        }
        const updateResult = await handleUpdateOp(ctx, request)
        if (updateResult !== undefined) {
          sendJson(res, 200, updateResult)
          return
        }
        let skillResult
        try {
          skillResult = await handleSkillOp(ctx, request)
        } catch (skillErr) {
          if (request && (request.op === 'skillCatalog' || request.op === 'skillRead')) {
            skillResult = handleSkillOpFromPluginDir(request)
            if (!skillResult || skillResult.ok === false) {
              skillResult = {
                ok: false,
                error: '技能读取失败：' + (skillErr && skillErr.message ? skillErr.message : String(skillErr)),
              }
            }
          } else {
            throw skillErr
          }
        }
        const withRoot = (typeof request.session === 'string' && request.session)
          ? Object.assign({}, request, { resolveRoot: (sid) => resolveRootSessionId(ctx, sid) })
          : request
        sendJson(res, 200, skillResult === undefined ? await dispatchAsync(store, withRoot) : skillResult)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error && error.message ? error.message : String(error) })
      }
    },
  }))
}
