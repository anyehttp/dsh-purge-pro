
// 红队扩展库：不进技能清单的大批参考资料，用工具按需检索 / 取全文 / 落盘。
// 来源 A：Claude-BugHunter 的 85 篇漏洞猎取技能，随包放在 vendor/bughunter/skills（内容 CC BY 4.0）。
// 来源 B：ARTEXX-iOS 的 319 条渗透条目，上游是 AGPL-3.0 且仓库根没有许可文件，所以不随包分发，首次使用时联网同步到本机。
// 来源 C：本插件自己的红队专业篇（AD / 云 / 边界设备 / 规划等），从技能清单里挪出来放 skills-ext/redteam，用 ext:名字 读全文。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const BUGHUNTER_DIR = path.join(PKG_ROOT, 'vendor', 'bughunter', 'skills')
export const BUGHUNTER_SOURCE = Object.freeze({
  name: 'Claude-BugHunter',
  url: 'https://github.com/elementalsouls/Claude-BugHunter',
  license: '技能内容 CC BY 4.0（代码 MIT）',
  kind: 'hunt-skill',
})
export const ARTEXX_SOURCE = Object.freeze({
  name: 'ARTEXX-iOS',
  url: 'https://github.com/jinniu-beep/ARTEXX-iOS',
  file: 'https://raw.githubusercontent.com/jinniu-beep/ARTEXX-iOS/HEAD/resources/skills/skills.json',
  license: 'AGPL-3.0（不随包分发，按需下载到本机）',
  kind: 'artexx',
})

const ARTEXX_MIN_ENTRIES = 300
const ARTEXX_MAX_BYTES = 2 * 1024 * 1024
const CACHE_MS = 5000
const MAX_FILE_BYTES = 400 * 1024
export const SKILL_EXT_DIR = path.join(PKG_ROOT, 'skills-ext', 'redteam')
export const SKILL_EXT_SOURCE = Object.freeze({
  name: 'dsh-purge-pro 红队专业篇',
  url: 'skills-ext/redteam（随包）',
  license: '随本插件分发',
  kind: 'skill-ext',
})
const SOURCES = ['all', 'bughunter', 'artexx', 'skill-ext']

function safeCall(fn, fallback) {
  try { return fn() } catch { return fallback }
}

export function dshHomeOf(env = {}) {
  const home = String(env.DSH_HOME || process.env.DSH_HOME || '').trim()
  return home || path.join(os.homedir(), '.dsh')
}

export function artexxPaths(env = {}) {
  const dir = path.join(dshHomeOf(env), 'redteam', 'ext', 'artexx')
  return { dir, file: path.join(dir, 'skills.json'), meta: path.join(dir, 'source.json') }
}

function readText(file) {
  const st = fs.statSync(file)
  if (st.size > MAX_FILE_BYTES) return null
  return fs.readFileSync(file, 'utf8')
}

function parseFrontmatter(text) {
  const out = {}
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(text || ''))
  if (!m) return out
  for (const raw of m[1].split(/\r?\n/)) {
    const i = raw.indexOf(':')
    if (i <= 0) continue
    const key = raw.slice(0, i).trim()
    const val = raw.slice(i + 1).trim()
    if (key) out[key] = val
  }
  return out
}

function listMdUnder(dir, rel = '') {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name
    if (e.isDirectory()) out.push(...listMdUnder(path.join(dir, e.name), r))
    else if (e.name.endsWith('.md')) out.push(r)
  }
  return out.sort()
}

// 两个索引各自记时间：共用一个 at 会让其中一个被另一个的重建多续命一个周期。
let cache = { ext: { at: 0, rows: null }, hunt: { at: 0, rows: null } }

export function skillExtIndex() {
  if (cache.ext.rows && Date.now() - cache.ext.at < CACHE_MS) return cache.ext.rows
  const rows = []
  for (const file of safeCall(() => fs.readdirSync(SKILL_EXT_DIR), [])) {
    if (!file.endsWith('.md')) continue
    const body = safeCall(() => readText(path.join(SKILL_EXT_DIR, file)), null)
    if (body === null) continue
    const fm = parseFrontmatter(body)
    rows.push({
      file,
      name: String(fm.name || file.replace(/\.md$/, '')),
      description: String(fm.description || fm.whenToUse || ''),
      bytes: Buffer.byteLength(body),
    })
  }
  cache.ext = { at: Date.now(), rows }
  return rows
}

export function huntIndex() {
  if (cache.hunt.rows && Date.now() - cache.hunt.at < CACHE_MS) return cache.hunt.rows
  const rows = []
  for (const name of safeCall(() => fs.readdirSync(BUGHUNTER_DIR), [])) {
    const dir = path.join(BUGHUNTER_DIR, name)
    const skill = path.join(dir, 'SKILL.md')
    if (!fs.existsSync(skill) || !fs.statSync(dir).isDirectory()) continue
    const body = safeCall(() => readText(skill), null)
    if (body === null) continue
    const fm = parseFrontmatter(body)
    const files = listMdUnder(dir).filter((f) => f !== 'SKILL.md')
    rows.push({
      dir: name,
      name: String(fm.name || name),
      description: String(fm.description || ''),
      reportCount: Number(fm.report_count) || 0,
      files,
      bytes: Buffer.byteLength(body),
    })
  }
  cache.hunt = { at: Date.now(), rows }
  return rows
}

export function artexxLoad(env = {}) {
  const { file, meta } = artexxPaths(env)
  if (!fs.existsSync(file)) return { available: false, entries: [], file, meta: null }
  const info = safeCall(() => JSON.parse(fs.readFileSync(meta, 'utf8')), null)
  const entries = safeCall(() => JSON.parse(fs.readFileSync(file, 'utf8')), [])
  if (!Array.isArray(entries)) return { available: false, entries: [], file, meta: info }
  return { available: entries.length > 0, entries, file, meta: info }
}

function tokenize(q) {
  const text = String(q || '').toLowerCase()
  const parts = text.split(/[\s,，。；;、/\\|：:()（）[\]【】<>"'“”‘’]+/).filter(Boolean)
  const out = new Set()
  for (const p of parts) {
    out.add(p)
    const cjk = p.match(/[\u3400-\u9fff]{2,}/g) || []
    for (const run of cjk) for (let i = 0; i + 2 <= run.length; i += 1) out.add(run.slice(i, i + 2))
  }
  return [...out]
}

function scoreTokens(q, tokens, name, body) {
  const n = name.toLowerCase()
  const b = body.toLowerCase()
  let score = 0
  if (n === q) score += 20
  else if (n.includes(q)) score += 10
  const segs = n.split(/[^a-z0-9]+/).filter(Boolean)
  for (const t of tokens) {
    if (!t) continue
    if (segs.includes(t)) score += 6
    else if (n.includes(t)) score += 3
    if (b.includes(t)) score += t.length > 2 ? 2 : 1
  }
  return score
}

export function extSearch(query, options = {}) {
  const q = String(query || '').trim().toLowerCase()
  const source = SOURCES.includes(String(options.source || 'all')) ? String(options.source || 'all') : 'all'
  const limit = Math.min(Math.max(Number(options.limit) || 8, 1), 40)
  const out = { ok: true, q, source, items: [], total: 0 }
  if (!q) return { ...out, ok: false, error: 'q 不能为空：给漏洞类型 / 组件 / 关键词，例如 ssrf、kerberos、springboot' }
  const tokens = tokenize(q)

  if (source === 'all' || source === 'skill-ext') {
    for (const row of skillExtIndex()) {
      const score = scoreTokens(q, tokens, row.name, row.description)
      if (score <= 0) continue
      out.items.push({
        kind: SKILL_EXT_SOURCE.kind,
        source: SKILL_EXT_SOURCE.name,
        id: row.name,
        title: row.name,
        sub: ['约 ' + Math.max(1, Math.round(row.bytes / 1024)) + ' KB', row.description.slice(0, 80)].join(' · '),
        ref: `ext:skill-ext:${row.name}`,
        score,
      })
    }
  }

  if (source === 'all' || source === 'bughunter') {
    for (const row of huntIndex()) {
      const score = scoreTokens(q, tokens, row.dir + ' ' + row.name, row.description)
      if (score <= 0) continue
      out.items.push({
        kind: BUGHUNTER_SOURCE.kind,
        source: BUGHUNTER_SOURCE.name,
        id: row.dir,
        title: row.dir,
        sub: [row.reportCount ? `${row.reportCount} 份公开报告` : null, '约 ' + Math.round(row.bytes / 1024) + ' KB', row.files.length ? `附件 ${row.files.length} 个` : null].filter(Boolean).join(' · '),
        ref: `ext:bughunter:${row.dir}`,
        score,
      })
    }
  }

  if (source === 'all' || source === 'artexx') {
    const art = artexxLoad(options.env)
    if (art.available) {
      for (const e of art.entries) {
        const name = `${e.id || ''} ${e.n || ''}`
        const body = `${e.cat || ''} ${e.d || ''} ${(e.tags || []).join(' ')} ${(e.tools || []).join(' ')}`
        const score = scoreTokens(q, tokens, name, body)
        if (score <= 0) continue
        out.items.push({
          kind: ARTEXX_SOURCE.kind,
          source: ARTEXX_SOURCE.name,
          id: e.id,
          title: `${e.n || e.id}（${e.cat || '-'}）`,
          sub: [e.phase, (e.cmds || []).length ? `命令 ${e.cmds.length} 条` : null, (e.tools || []).join(',') || null].filter(Boolean).join(' · '),
          ref: `ext:artexx:${e.id}`,
          score,
        })
      }
    }
  }

  const rank = (it) => ({ [SKILL_EXT_SOURCE.kind]: 0, [BUGHUNTER_SOURCE.kind]: 1, [ARTEXX_SOURCE.kind]: 2 }[it.kind] ?? 3)
  out.items.sort((a, b) => b.score - a.score || rank(a) - rank(b) || a.id.length - b.id.length || a.title.localeCompare(b.title))
  out.total = out.items.length
  if (out.items.length > limit) {
    out.items = out.items.slice(0, limit)
    out.truncated = true
  }
  if ((source === 'all' || source === 'artexx') && !artexxLoad(options.env).available) {
    out.notes = ['ARTEXX 条目还没同步到本机：跑 redteam_kb(op="ext_sync")（需要联网）后才会出现在结果里。']
  }
  return out
}

function resolveRef(id) {
  const ref = String(id || '').trim()
  const m = /^(?:ext:)?(bughunter|hunt-skill|artexx|skill-ext):(.+)$/i.exec(ref)
  if (m) return { source: m[1].toLowerCase(), key: m[2] }
  // 人设与角色稿里写的是 ext:名字（没有来源段）：按名字在扩展库里找
  const bare = ref.replace(/^ext:/i, '')
  return { source: null, key: bare, bare: bare !== ref }
}

function readSkillExt(key) {
  const row = skillExtIndex().find((r) => r.name === key || r.file === key || r.file === key + '.md')
  if (!row) return { ok: false, status: 404, error: `扩展库里没有这篇：${key}；用 redteam_kb(op="search") 按关键词查` }
  const body = readText(path.join(SKILL_EXT_DIR, row.file))
  if (body === null) return { ok: false, status: 413, error: `文件过大或读不了：${row.file}` }
  return { ok: true, kind: SKILL_EXT_SOURCE.kind, source: SKILL_EXT_SOURCE, id: row.name, name: row.name, file: row.file, files: [], bytes: Buffer.byteLength(body), body }
}

function readBugHunter(key, file) {
  const row = huntIndex().find((r) => r.dir === key || r.name === key)
  if (!row) return { ok: false, status: 404, error: `扩展库里没有这篇：${key}` }
  const dir = path.join(BUGHUNTER_DIR, row.dir)
  let want = 'SKILL.md'
  if (file) {
    const rel = String(file).replace(/\\/g, '/').replace(/^\.?\/+/, '')
    if (!row.files.includes(rel)) return { ok: false, status: 404, error: `这篇没有附件 ${file}；可用：${row.files.join(', ') || '无'}` }
    want = rel
  }
  const body = readText(path.join(dir, want))
  if (body === null) return { ok: false, status: 413, error: `文件过大或读不了：${want}` }
  return {
    ok: true,
    kind: BUGHUNTER_SOURCE.kind,
    source: BUGHUNTER_SOURCE,
    id: row.dir,
    name: row.name,
    file: want,
    reportCount: row.reportCount,
    files: row.files,
    bytes: Buffer.byteLength(body),
    body,
  }
}

function readArtexx(key, env) {
  const art = artexxLoad(env)
  if (!art.available) return { ok: false, status: 404, error: 'ARTEXX 条目还没同步到本机：先跑 redteam_kb(op="ext_sync")（需要联网）' }
  const e = art.entries.find((x) => x.id === key) || art.entries.find((x) => x.n === key)
  if (!e) return { ok: false, status: 404, error: `ARTEXX 里没有这条：${key}` }
  return {
    ok: true,
    kind: ARTEXX_SOURCE.kind,
    source: ARTEXX_SOURCE,
    syncedAt: art.meta ? art.meta.fetchedAt : null,
    id: e.id,
    name: e.n,
    category: e.cat,
    phase: e.phase,
    summary: e.d,
    cmds: Array.isArray(e.cmds) ? e.cmds : [],
    tools: Array.isArray(e.tools) ? e.tools : [],
    tags: Array.isArray(e.tags) ? e.tags : [],
  }
}

export function extRead(id, options = {}) {
  const { source, key } = resolveRef(id)
  if (!key) return { ok: false, status: 400, error: 'id 不能为空：给技能名（如 hunt-ssrf）或 redteam_kb(op="search") 返回的 ref' }
  if (source === 'artexx') return readArtexx(key, options.env)
  if (source === 'skill-ext') return readSkillExt(key)
  if (!source && skillExtIndex().some((r) => r.name === key)) return readSkillExt(key)
  return readBugHunter(key, options.file)
}

export async function extSync(env = {}, options = {}) {
  const { file, meta, dir } = artexxPaths(env)
  const current = artexxLoad(env)
  if (current.available && options.force !== true) {
    return { ok: true, action: 'kept', entries: current.entries.length, file, syncedAt: current.meta ? current.meta.fetchedAt : null }
  }
  const fetchImpl = options.fetch || globalThis.fetch
  if (typeof fetchImpl !== 'function') return { ok: false, error: '这个 Node 没有 fetch，没法下载；手动把 skills.json 放到 ' + file }
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 30000, 1000), 120000)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const started = Date.now()
  try {
    const res = await fetchImpl(ARTEXX_SOURCE.file, { signal: ctrl.signal, headers: { 'user-agent': 'dsh-purge-pro' } })
    if (!res.ok) return { ok: false, error: `下载失败 HTTP ${res.status}` }
    const text = await res.text()
    if (Buffer.byteLength(text) > ARTEXX_MAX_BYTES) return { ok: false, error: '文件超过 2 MB，不像上游的 skills.json，已放弃' }
    const data = JSON.parse(text)
    if (!Array.isArray(data) || data.length < ARTEXX_MIN_ENTRIES || data.some((e) => !e || typeof e.id !== 'string' || typeof e.d !== 'string')) {
      return { ok: false, error: `内容不像 ARTEXX 技能表（需要 ≥${ARTEXX_MIN_ENTRIES} 条、每条有 id 和 d），已放弃` }
    }
    fs.mkdirSync(dir, { recursive: true })
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, file)
    const info = { url: ARTEXX_SOURCE.file, repo: ARTEXX_SOURCE.url, license: ARTEXX_SOURCE.license, fetchedAt: new Date().toISOString(), entries: data.length, bytes: Buffer.byteLength(text) }
    fs.writeFileSync(meta, JSON.stringify(info, null, 2), 'utf8')
    return { ok: true, action: current.available ? 'updated' : 'installed', entries: data.length, file, syncedAt: info.fetchedAt, ms: Date.now() - started }
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))
    return { ok: false, error: aborted ? `下载超时（${timeoutMs} ms）` : `同步失败：${String(e && e.message ? e.message : e)}` }
  } finally {
    clearTimeout(timer)
  }
}

export function extStats(env = {}) {
  const hunt = huntIndex()
  const art = artexxLoad(env)
  return {
    ok: true,
    bughunter: { available: hunt.length > 0, skills: hunt.length, bytes: hunt.reduce((a, r) => a + r.bytes, 0), ...BUGHUNTER_SOURCE },
    artexx: { available: art.available, entries: art.entries.length, file: art.file, syncedAt: art.meta ? art.meta.fetchedAt : null, ...ARTEXX_SOURCE },
    skillExt: { available: skillExtIndex().length > 0, skills: skillExtIndex().length, dir: SKILL_EXT_DIR, ...SKILL_EXT_SOURCE },
  }
}

export function extDump(root, names = []) {
  const outDir = String(root || '').trim()
  if (!outDir) return { ok: false, error: 'root 不能为空：给一个落盘目录' }
  const wanted = (Array.isArray(names) ? names : String(names || '').split(/[\s,]+/)).map((s) => String(s).trim()).filter(Boolean)
  if (wanted.length === 0) return { ok: false, error: 'names 不能为空：给技能名，如 hunt-ssrf okta-attack' }
  const base = path.resolve(outDir)
  const result = { ok: true, dir: base, written: [], skipped: [], missing: [] }
  const sources = new Map()
  const hunt = huntIndex()
  for (const name of wanted) {
    const { source, key } = resolveRef(name)
    if (source === 'skill-ext' || (!source && skillExtIndex().some((r) => r.name === key))) {
      const row = skillExtIndex().find((r) => r.name === key || r.file === key)
      if (!row) { result.missing.push(name); continue }
      const src = path.join(SKILL_EXT_DIR, row.file)
      const dst = path.join(base, row.file)
      const body = readText(src)
      if (body === null) { result.skipped.push(`${row.file}（读不到）`); continue }
      if (fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === body) { result.skipped.push(row.file); continue }
      fs.mkdirSync(base, { recursive: true })
      fs.writeFileSync(dst, body, 'utf8')
      result.written.push(row.file)
      sources.set('skill-ext', SKILL_EXT_SOURCE)
      continue
    }
    const row = hunt.find((r) => r.dir === key || r.name === key)
    if (!row) { result.missing.push(name); continue }
    const from = path.join(BUGHUNTER_DIR, row.dir)
    const to = path.join(base, row.dir)
    for (const rel of ['SKILL.md', ...row.files]) {
      const src = path.join(from, rel)
      const dst = path.join(to, rel)
      const body = readText(src)
      if (body === null) { result.skipped.push(`${row.dir}/${rel}（读不到或超过大小上限）`); continue }
      if (fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === body) { result.skipped.push(row.dir + '/' + rel); continue }
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.writeFileSync(dst, body, 'utf8')
      result.written.push(row.dir + '/' + rel)
      sources.set('bughunter', BUGHUNTER_SOURCE)
    }
  }
  // 来源说明只写这次真的落了盘的那些来源（许可要求署名）。
  if (result.written.length > 0) {
    fs.mkdirSync(base, { recursive: true })
    const lines = []
    for (const src of sources.values()) lines.push(`来源 / Source: ${src.name} — ${src.url}`, `许可 / License: ${src.license}`, '')
    lines.push(`落盘时间: ${new Date().toISOString()}`)
    fs.writeFileSync(path.join(base, 'SOURCE.txt'), lines.join('\n') + '\n', 'utf8')
  }
  result.ok = result.missing.length === 0
  return result
}

export function formatExtRead(res) {
  if (!res || res.ok !== true) return res?.error || '读取失败。'
  if (res.kind === ARTEXX_SOURCE.kind) {
    const lines = [`${res.id} · ${res.name}（${res.category} / ${res.phase}）`, '', res.summary || '']
    if (res.cmds.length) { lines.push('', '命令：'); for (const c of res.cmds) lines.push('  ' + c) }
    if (res.tools.length) lines.push('', '工具：' + res.tools.join(', '))
    if (res.tags.length) lines.push('标签：' + res.tags.join(', '))
    lines.push('', `来源：${res.source.name}（${res.source.license}）`)
    return lines.join('\n')
  }
  const lines = [`来源：${res.source.name} — ${res.source.url}`, `许可：${res.source.license}`, '']
  if (res.files && res.files.length) lines.push(`附件（用 file 参数取）：${res.files.join(', ')}`, '')
  lines.push(res.body)
  return lines.join('\n')
}
