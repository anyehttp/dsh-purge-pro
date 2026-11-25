/**
 * dsh-purge-pro 软件开发模式台账（dev）
 *
 * 一个 SQLite 存所有开发证据：项目、任务、缺陷、审查发现、产物。
 * 工具/预设/面板都读这一份，避免"每个技能各存一份"导致结论互相打架。
 *
 * 数据目录：`$DSH_HOME/dev/`（与红队 `$DSH_HOME/redteam/`、逆向 `$DSH_HOME/rev/` 同级）。
 */
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, sqliteAvailable, SQLITE_MIN_NODE } from '../redteam/sqlite.js'

/** 台账库 DDL；每次打开幂等执行。 */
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
  closed_at TEXT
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
`

/** 项目状态的合法取值。 */
export const PROJECT_STATUS = ['active', 'done', 'blocked', 'archived']
/** 任务状态的合法取值。 */
export const TASK_STATUS = ['todo', 'doing', 'done', 'blocked']
/** 缺陷严重级。 */
export const ISSUE_SEVERITY = ['low', 'medium', 'high', 'critical']
/** 审查发现级别。 */
export const REVIEW_SEVERITY = ['blocker', 'suggestion', 'question']

/** 数据目录（`$DSH_HOME/dev`）。 */
export function devDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dev')
}

/** 台账库路径。 */
export function devDbPath() {
  return join(devDataDir(), 'dev.db')
}

/**
 * 开发台账库：构造即建库、执行幂等 DDL；node:sqlite 不可用时抛带版本门槛的明确错误。
 */
export class DevStore {
  constructor(root = devDataDir()) {
    this.root = root
    this.dbPath = join(root, 'dev.db')
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(DEV_DDL)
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

  // ---------------------------------------------------------------- 项目

  /** 写入前校验 project 存在：DDL 无 FK 约束（兼容已存在库），孤儿行在应用层拦。 */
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
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      `INSERT INTO dev_project(id, name, description, status, updated_at)
       VALUES(?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         name = COALESCE(excluded.name, dev_project.name),
         description = COALESCE(excluded.description, dev_project.description),
         status = COALESCE(excluded.status, dev_project.status),
         updated_at = excluded.updated_at`,
    ).run(cleanId, name || cleanId, description || null, status || 'active', now)
    return this.getProject(cleanId)
  }

  getProject(id) {
    return this.db.prepare('SELECT * FROM dev_project WHERE id = ?').get(String(id)) || null
  }

  listProjects({ limit = 100 } = {}) {
    return this.db.prepare('SELECT * FROM dev_project ORDER BY updated_at DESC LIMIT ?').all(Math.max(1, Number(limit) || 100))
  }

  updateProjectStatus(id, status) {
    if (!PROJECT_STATUS.includes(status)) {
      throw new Error(`项目状态只能是 ${PROJECT_STATUS.join(' / ')}`)
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare('UPDATE dev_project SET status = ?, updated_at = ? WHERE id = ?').run(status, now, String(id))
    return this.getProject(id)
  }

  // ---------------------------------------------------------------- 任务

  addTask(projectId, { title, description, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('task 必须有 title')
    const st = status && TASK_STATUS.includes(status) ? status : 'todo'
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
    params.push(Math.max(1, Number(limit) || 200))
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.db.prepare(`SELECT * FROM dev_task ${w} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 缺陷

  addIssue(projectId, { title, severity, note, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('issue 必须有 title')
    const sev = severity && ISSUE_SEVERITY.includes(severity) ? severity : 'medium'
    const res = this.db.prepare(
      'INSERT INTO dev_issue(project_id, title, severity, note, status) VALUES(?,?,?,?,?)',
    ).run(cleanProject, String(title), sev, note || null, status || 'open')
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, title, severity: sev }
  }

  closeIssue(issueId, note) {
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      'UPDATE dev_issue SET status = ?, closed_at = ?, note = COALESCE(?, note) WHERE id = ?',
    ).run('closed', now, note || null, Number(issueId))
    return this.db.prepare('SELECT * FROM dev_issue WHERE id = ?').get(Number(issueId)) || null
  }

  listIssues(projectId, { limit = 200, status } = {}) {
    const where = []
    const params = []
    if (projectId) { where.push('project_id = ?'); params.push(String(projectId)) }
    if (status) { where.push('status = ?'); params.push(String(status)) }
    params.push(Math.max(1, Number(limit) || 200))
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    return this.db.prepare(`SELECT * FROM dev_issue ${w} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 审查发现

  addReview(projectId, { severity, title, note, status } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!title) throw new Error('review 必须有 title')
    const sev = severity && REVIEW_SEVERITY.includes(severity) ? severity : 'suggestion'
    const res = this.db.prepare(
      'INSERT INTO dev_review(project_id, severity, title, note, status) VALUES(?,?,?,?,?)',
    ).run(cleanProject, sev, String(title), note || null, status || 'open')
    return { id: Number(res.lastInsertRowid), project_id: cleanProject, severity: sev, title }
  }

  listReviews(projectId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (projectId) { where = 'WHERE project_id = ?'; params.push(String(projectId)) }
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM dev_review ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 产物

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
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM dev_artifact ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 提交（Git 版本管理）

  addCommit(projectId, { hash, branch, message, files_changed, author } = {}) {
    const cleanProject = this.#requireProject(projectId)
    if (!hash) throw new Error('commit 必须有 hash')
    const res = this.db.prepare(
      'INSERT INTO dev_commit(project_id, hash, branch, message, files_changed, author) VALUES(?,?,?,?,?,?)',
    ).run(cleanProject, String(hash), branch || null, message || null,
      Number.isFinite(Number(files_changed)) ? Number(files_changed) : null, author || null)
    return this.db.prepare('SELECT * FROM dev_commit WHERE id = ?').get(Number(res.lastInsertRowid))
  }

  listCommits(projectId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (projectId) { where = 'WHERE project_id = ?'; params.push(String(projectId)) }
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM dev_commit ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 汇总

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
    }
  }
}

/** 便捷入口：返回台账库（同一进程内复用同一个句柄）。 */
const cache = new Map()
export function devStore(root = devDataDir()) {
  if (!cache.has(root)) cache.set(root, new DevStore(root))
  return cache.get(root)
}
