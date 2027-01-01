import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, sqliteAvailable, SQLITE_MIN_NODE } from '../redteam/sqlite.js'

export const DEV_DDL = `
CREATE TABLE IF NOT EXISTS dev_project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS dev_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'todo',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_dev_task_project ON dev_task(project_id);
CREATE TABLE IF NOT EXISTS dev_issue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  close_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_dev_issue_project ON dev_issue(project_id);
CREATE TABLE IF NOT EXISTS dev_review (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'suggestion',
  title TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dev_review_project ON dev_review(project_id);
CREATE TABLE IF NOT EXISTS dev_artifact (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dev_artifact_project ON dev_artifact(project_id);
CREATE TABLE IF NOT EXISTS dev_commit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  branch TEXT,
  message TEXT,
  files_changed INTEGER,
  author TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dev_commit_project ON dev_commit(project_id);

-- 需求规格：一个项目一份，version 递增。存在的意义是「把许愿翻译成可验收的东西」。
CREATE TABLE IF NOT EXISTS dev_spec (
  project_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  raw_request TEXT,
  problem TEXT,
  users TEXT,
  jobs TEXT,
  must TEXT,
  must_not TEXT,
  acceptance TEXT,
  unknowns TEXT,
  out_of_scope TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`

export const VAGUE_WORDS = [
  '好用', '美观', '漂亮', '好看', '流畅', '高级', '稳定', '简洁', '大气',
  '用户友好', '体验好', '性能好', '快一点', '优化一下', '差不多', '类似',
  'nice', 'beautiful', 'user-friendly', 'robust', 'clean',
]

export const SPEC_STATUS = ['draft', 'confirmed']

export const PROJECT_STATUS = ['active', 'done', 'blocked', 'archived']
export const TASK_STATUS = ['todo', 'doing', 'done', 'blocked']
export const ISSUE_SEVERITY = ['low', 'medium', 'high', 'critical']
export const REVIEW_SEVERITY = ['blocker', 'suggestion', 'question']

// 传给 SQLite 的 LIMIT 必须是有限整数；Infinity/NaN 会报 datatype mismatch。
function normalizeLimit(limit, fallback) {
  const n = Number(limit)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, n || fallback)
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 英文模糊词按词边界匹配（clean 不该命中 cleanup）；中文没有词边界，保持子串匹配。
function matchesVagueWord(text, word) {
  const hay = String(text || '').toLowerCase()
  const needle = String(word).toLowerCase()
  if (/^[a-z0-9][a-z0-9 -]*$/.test(needle)) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?![a-z0-9])`).test(hay)
  }
  return hay.includes(needle)
}

// 规格缺项与模糊词的唯一判定，saveSpec 的 confirmed 校验和 specCheck 共用。
function evaluateSpec(spec) {
  const missing = []
  if (!spec.problem) missing.push('problem')
  if (!spec.users.length) missing.push('users')
  if (spec.jobs.length < 2) missing.push('jobs(<2)')
  if (spec.must.length < 2) missing.push('must(<2)')
  if (!spec.acceptance.length) missing.push('acceptance')
  if (spec.acceptance.length && spec.acceptance.length < spec.must.length) missing.push('acceptance(<must)')
  const vague = []
  for (const field of ['problem', 'out_of_scope']) {
    const text = String(spec[field] || '')
    for (const w of VAGUE_WORDS) if (matchesVagueWord(text, w)) vague.push(`${field}:${w}`)
  }
  for (const field of ['must', 'acceptance', 'jobs']) {
    for (const item of spec[field]) {
      for (const w of VAGUE_WORDS) if (matchesVagueWord(item, w)) vague.push(`${field}:${w}`)
    }
  }
  return { missing, vague }
}

export function devDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dev')
}

export function devDbPath() {
  return join(devDataDir(), 'dev.db')
}

export class DevStore {
  constructor(root = devDataDir()) {
    this.root = root
    this.dbPath = join(root, 'dev.db')
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(DEV_DDL)
    // 老库没有 close_note 列：补上，免得关闭缺陷时把修复说明写进 note 覆盖原始复现说明。
    const issueCols = this.db.prepare('PRAGMA table_info(dev_issue)').all().map((c) => c.name)
    if (!issueCols.includes('close_note')) {
      try { this.db.exec('ALTER TABLE dev_issue ADD COLUMN close_note TEXT') } catch { /* 已由并发连接添加 */ }
    }
  }

  close() {
    try { this.db.close() } catch { /* 已关闭 */ }
    if (cache.get(this.root) === this) cache.delete(this.root)
  }

  kb() {
    return this.db
  }

  static unavailable() {
    if (!sqliteAvailable) {
      return `dsh-purge-pro: 开发模式需要 Node >= ${SQLITE_MIN_NODE} 的内置 node:sqlite（当前 ${process.version}）`
    }
    return 'dsh-purge-pro: 开发台账库无法打开'
  }


  #requireProject(projectId) {
    const cleanProject = String(projectId || '').trim()
    if (!cleanProject) throw new Error('必须给项目 id')
    if (!this.getProject(cleanProject)) {
      throw new Error(`项目 ${cleanProject} 不存在：先 dev_project_open 建档再记账`)
    }
    return cleanProject
  }

  openProject(id, { name, description, status } = {}) {
    const cleanId = String(id || '').trim()
    if (!cleanId) throw new Error('必须给项目 id（slug）')
    if (status !== undefined && !PROJECT_STATUS.includes(status)) {
      throw new Error(`项目状态只能是 ${PROJECT_STATUS.join(' / ')}`)
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const existing = this.getProject(cleanId)
    if (existing) {
      // 已存在：只更新显式传入的字段（未传 -> null -> COALESCE 保留原值），
      // 避免重新打开项目时把 name 重置成 slug、把 done/blocked 状态打回 active。
      this.db.prepare(
        `UPDATE dev_project SET name = COALESCE(?, name), description = COALESCE(?, description),
           status = COALESCE(?, status), updated_at = ? WHERE id = ?`,
      ).run(name ?? null, description ?? null, status ?? null, now, cleanId)
    } else {
      this.db.prepare(
        'INSERT INTO dev_project(id, name, description, status, updated_at) VALUES(?,?,?,?,?)',
      ).run(cleanId, name || cleanId, description || null, status ?? 'active', now)
    }
    return this.getProject(cleanId)
  }

  getProject(id) {
    return this.db.prepare('SELECT * FROM dev_project WHERE id = ?').get(String(id)) || null
  }

  listProjects({ limit = 100 } = {}) {
    return this.db.prepare('SELECT * FROM dev_project ORDER BY updated_at DESC LIMIT ?').all(normalizeLimit(limit, 100))
  }

  updateProjectStatus(id, status) {
    if (!PROJECT_STATUS.includes(status)) {
      throw new Error(`项目状态只能是 ${PROJECT_STATUS.join(' / ')}`)
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare('UPDATE dev_project SET status = ?, updated_at = ? WHERE id = ?').run(status, now, String(id))
    return this.getProject(id)
  }


  addTask(projectId, { title, description, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('task 必须有 title')
    const st = status == null || status === '' ? 'todo' : status
    if (!TASK_STATUS.includes(st)) {
      throw new Error(`任务状态只能是 ${TASK_STATUS.join(' / ')}`)
    }
    const res = this.db.prepare(
      'INSERT INTO dev_task(project_id, title, description, status) VALUES(?,?,?,?)',
    ).run(cleanProject, String(title), description || null, st)
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, title, status: st }
  }

  setTaskStatus(taskId, status) {
    if (!TASK_STATUS.includes(status)) {
      throw new Error(`任务状态只能是 ${TASK_STATUS.join(' / ')}`)
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      'UPDATE dev_task SET status = ?, done_at = ? WHERE id = ?',
    ).run(status, status === 'done' ? now : null, Number(taskId))
    return this.db.prepare('SELECT * FROM dev_task WHERE id = ?').get(Number(taskId)) || null
  }

  listTasks(projectId, { limit = 200, status } = {}) {
    const where = []
    const params = []
    if (projectId) { where.push('project_id = ?'); params.push(String(projectId)) }
    if (status) { where.push('status = ?'); params.push(String(status)) }
    params.push(normalizeLimit(limit, 200))
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.db.prepare(`SELECT * FROM dev_task ${w} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  addIssue(projectId, { title, severity, note, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('issue 必须有 title')
    const sev = severity == null || severity === '' ? 'medium' : severity
    if (!ISSUE_SEVERITY.includes(sev)) {
      throw new Error(`缺陷严重级别只能是 ${ISSUE_SEVERITY.join(' / ')}`)
    }
    const res = this.db.prepare(
      'INSERT INTO dev_issue(project_id, title, severity, note, status) VALUES(?,?,?,?,?)',
    ).run(cleanProject, String(title), sev, note || null, status || 'open')
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, title, severity: sev }
  }

  closeIssue(issueId, note) {
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      'UPDATE dev_issue SET status = ?, closed_at = ?, close_note = COALESCE(?, close_note) WHERE id = ?',
    ).run('closed', now, note || null, Number(issueId))
    return this.db.prepare('SELECT * FROM dev_issue WHERE id = ?').get(Number(issueId)) || null
  }

  listIssues(projectId, { limit = 200, status } = {}) {
    const where = []
    const params = []
    if (projectId) { where.push('project_id = ?'); params.push(String(projectId)) }
    if (status) { where.push('status = ?'); params.push(String(status)) }
    params.push(normalizeLimit(limit, 200))
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.db.prepare(`SELECT * FROM dev_issue ${w} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  addReview(projectId, { severity, title, note, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('review 必须有 title')
    const sev = severity == null || severity === '' ? 'suggestion' : severity
    if (!REVIEW_SEVERITY.includes(sev)) {
      throw new Error(`审查级别只能是 ${REVIEW_SEVERITY.join(' / ')}`)
    }
    const res = this.db.prepare(
      'INSERT INTO dev_review(project_id, severity, title, note, status) VALUES(?,?,?,?,?)',
    ).run(cleanProject, sev, String(title), note || null, status || 'open')
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, severity: sev, title }
  }

  listReviews(projectId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (projectId) { where = 'WHERE project_id = ?'; params.push(String(projectId)) }
    params.push(normalizeLimit(limit, 200))
    return this.db.prepare(`SELECT * FROM dev_review ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  addArtifact(projectId, { path, kind, note } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!path) throw new Error('artifact 必须有 path')
    const res = this.db.prepare(
      'INSERT INTO dev_artifact(project_id, path, kind, note) VALUES(?,?,?,?)',
    ).run(cleanProject, String(path), kind || null, note || null)
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, path, kind }
  }

  listArtifacts(projectId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (projectId) { where = 'WHERE project_id = ?'; params.push(String(projectId)) }
    params.push(normalizeLimit(limit, 200))
    return this.db.prepare(`SELECT * FROM dev_artifact ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  addCommit(projectId, { hash, branch, message, files_changed, author } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!hash) throw new Error('commit 必须有 hash')
    const res = this.db.prepare(
      'INSERT INTO dev_commit(project_id, hash, branch, message, files_changed, author) VALUES(?,?,?,?,?,?)',
    ).run(cleanProject, String(hash), branch || null, message || null,
      files_changed == null || files_changed === '' ? null
        : (Number.isFinite(Number(files_changed)) ? Number(files_changed) : null), author || null)
    return this.db.prepare('SELECT * FROM dev_commit WHERE id = ?').get(Number(res.lastInsertRowid))
  }

  listCommits(projectId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (projectId) { where = 'WHERE project_id = ?'; params.push(String(projectId)) }
    params.push(normalizeLimit(limit, 200))
    return this.db.prepare(`SELECT * FROM dev_commit ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  saveSpec(projectId, spec = {}) {
    const cleanProject = this.#requireProject(projectId)
    const list = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : [])
    const unknowns = Array.isArray(spec.unknowns)
      ? spec.unknowns
        .map((u) => (typeof u === 'string' ? { q: u.trim(), assumption: '' } : { q: String(u?.q || '').trim(), assumption: String(u?.assumption || '').trim() }))
        .filter((u) => u.q)
      : []
    const status = spec.status == null || spec.status === '' ? 'draft' : spec.status
    if (!SPEC_STATUS.includes(status)) {
      throw new Error(`规格状态只能是 ${SPEC_STATUS.join(' / ')}`)
    }
    const lists = {
      users: list(spec.users),
      jobs: list(spec.jobs),
      must: list(spec.must),
      acceptance: list(spec.acceptance),
    }
    const row = {
      raw_request: String(spec.raw_request || '').trim() || null,
      problem: String(spec.problem || '').trim() || null,
      users: JSON.stringify(lists.users),
      jobs: JSON.stringify(lists.jobs),
      must: JSON.stringify(lists.must),
      must_not: JSON.stringify(list(spec.must_not)),
      acceptance: JSON.stringify(lists.acceptance),
      unknowns: JSON.stringify(unknowns),
      out_of_scope: String(spec.out_of_scope || '').trim() || null,
      status,
    }
    if (status === 'confirmed') {
      // confirmed 只能给已经可开工的规格：缺项或模糊词非空时拒绝，避免绕过 ready 校验。
      const { missing, vague } = evaluateSpec({
        problem: row.problem,
        out_of_scope: row.out_of_scope,
        ...lists,
      })
      if (missing.length || vague.length) {
        throw new Error(`规格还不能 confirmed：missing=${missing.join(', ') || '无'}；vague=${vague.join(', ') || '无'}`)
      }
    }
    const prev = this.getSpec(cleanProject)
    const version = (prev?.version || 0) + 1
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      `INSERT INTO dev_spec(project_id, version, raw_request, problem, users, jobs, must, must_not,
         acceptance, unknowns, out_of_scope, status, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(project_id) DO UPDATE SET
         version = excluded.version, raw_request = excluded.raw_request, problem = excluded.problem,
         users = excluded.users, jobs = excluded.jobs, must = excluded.must, must_not = excluded.must_not,
         acceptance = excluded.acceptance, unknowns = excluded.unknowns, out_of_scope = excluded.out_of_scope,
         status = excluded.status, updated_at = excluded.updated_at`,
    ).run(cleanProject, version, row.raw_request, row.problem, row.users, row.jobs, row.must,
      row.must_not, row.acceptance, row.unknowns, row.out_of_scope, row.status, now)
    return this.specCheck(cleanProject)
  }

  getSpec(projectId) {
    const r = this.db.prepare('SELECT * FROM dev_spec WHERE project_id = ?').get(String(projectId))
    if (!r) return null
    const arr = (v) => {
      try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : [] } catch { return [] }
    }
    return {
      ...r,
      users: arr(r.users), jobs: arr(r.jobs), must: arr(r.must), must_not: arr(r.must_not),
      acceptance: arr(r.acceptance), unknowns: arr(r.unknowns),
    }
  }

  specCheck(projectId) {
    const spec = this.getSpec(projectId)
    if (!spec) {
      return { ok: false, project_id: String(projectId), exists: false, ready: false, confirmed: false, missing: ['spec'], vague: [], notes: ['还没有规格：先 dev_spec_save 写一份'] }
    }
    const { missing, vague } = evaluateSpec(spec)
    const notes = []
    if (missing.length) notes.push('补齐 missing 里的项；每一条都要能被观察或执行验证')
    if (vague.length) notes.push('vague 里的词无法验收，换成可观察的结果（数字、状态、行为）')
    if (!spec.unknowns.length) notes.push('unknowns 为空：把你替用户做的假设写进去，让他确认')
    return {
      ok: true,
      project_id: spec.project_id,
      version: spec.version,
      status: spec.status,
      exists: true,
      ready: missing.length === 0 && vague.length === 0,
      confirmed: spec.status === 'confirmed',
      missing,
      vague,
      notes,
      spec,
    }
  }


  stats() {
    const one = (sql) => (this.db.prepare(sql).get() || {}).n || 0
    return {
      projects: one('SELECT COUNT(*) AS n FROM dev_project'),
      tasks: one('SELECT COUNT(*) AS n FROM dev_task'),
      tasks_done: one("SELECT COUNT(*) AS n FROM dev_task WHERE status = 'done'"),
      issues: one('SELECT COUNT(*) AS n FROM dev_issue'),
      issues_open: one("SELECT COUNT(*) AS n FROM dev_issue WHERE status = 'open'"),
      reviews: one('SELECT COUNT(*) AS n FROM dev_review'),
      artifacts: one('SELECT COUNT(*) AS n FROM dev_artifact'),
      commits: one('SELECT COUNT(*) AS n FROM dev_commit'),
      specs: one('SELECT COUNT(*) AS n FROM dev_spec'),
      specs_confirmed: one("SELECT COUNT(*) AS n FROM dev_spec WHERE status = 'confirmed'"),
    }
  }
}

const cache = new Map()
export function devStore(root = devDataDir()) {
  if (!cache.has(root)) cache.set(root, new DevStore(root))
  return cache.get(root)
}
