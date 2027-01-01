import { existsSync, mkdirSync, openSync, readSync, closeSync, fstatSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, sqliteAvailable, SQLITE_MIN_NODE } from '../redteam/sqlite.js'

export const REV_DDL = `
CREATE TABLE IF NOT EXISTS rev_target (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT,
  format TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rev_finding (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  kind TEXT,
  title TEXT NOT NULL,
  evidence TEXT,
  confidence TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_finding_target ON rev_finding(target_id);
CREATE TABLE IF NOT EXISTS rev_patch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  finding_id INTEGER,
  kind TEXT,
  patch_text TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rev_patch_target ON rev_patch(target_id);
CREATE TABLE IF NOT EXISTS rev_step (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  tool TEXT,
  action TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_step_target ON rev_step(target_id);
CREATE TABLE IF NOT EXISTS rev_artifact (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_artifact_target ON rev_artifact(target_id);
CREATE TABLE IF NOT EXISTS rev_env (
  id TEXT PRIMARY KEY,
  platform TEXT,
  name TEXT NOT NULL,
  purpose TEXT,
  installed_path TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  note TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rev_report (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT,
  kind TEXT NOT NULL DEFAULT 'summary',
  content TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE VIRTUAL TABLE IF NOT EXISTS rev_finding_fts USING fts5(
  finding_id UNINDEXED,
  title,
  kind,
  evidence,
  tokenize = 'unicode61'
);
`

export const REV_PLAYBOOK_DDL = `
CREATE TABLE IF NOT EXISTS rev_playbook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  summary TEXT,
  prerequisites TEXT,
  exit_criteria TEXT,
  source_skills TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rev_playbook_step (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  playbook_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  tool TEXT,
  action TEXT,
  expect TEXT,
  fallback TEXT,
  score TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_step_pb ON rev_playbook_step(playbook_id);
CREATE TABLE IF NOT EXISTS rev_playbook_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engagement TEXT NOT NULL,
  playbook_id TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  current_seq INTEGER NOT NULL DEFAULT 1,
  auto INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_run_eng ON rev_playbook_run(engagement);
`

export const TARGET_STATUS = ['open', 'analyzing', 'done', 'blocked']

export function revDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'rev')
}

export function revDbPath() {
  return join(revDataDir(), 'rev.db')
}

export class RevStore {
  constructor(root = revDataDir()) {
    this.root = root
    this.dbPath = join(root, 'rev.db')
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA busy_timeout = 5000')
    // 多进程同时首次打开新库时，切 WAL 需要排他锁且不遵守 busy_timeout，重试几次
    for (let attempt = 0; ; attempt++) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL')
        break
      } catch (error) {
        if (attempt >= 40 || !/locked|busy/i.test(String(error?.message || error))) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
      }
    }
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(REV_DDL)
    this.db.exec(REV_PLAYBOOK_DDL)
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
      return `dsh-purge-pro: 逆向模式需要 Node >= ${SQLITE_MIN_NODE} 的内置 node:sqlite（当前 ${process.version}）`
    }
    return 'dsh-purge-pro: 逆向台账库无法打开'
  }


  openTarget(id, { name, kind, format, note, status } = {}) {
    const cleanId = String(id || '').trim()
    if (!cleanId) throw new Error('必须给目标 id（slug）')
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const existing = this.getTarget(cleanId)
    const trimmedName = (typeof name === 'string' && name.trim()) ? name.trim() : ''
    const finalName = trimmedName || existing?.name || cleanId
    if (existing) {
      this.db.prepare(
        `UPDATE rev_target SET
           name = ?,
           kind = COALESCE(?, kind),
           format = COALESCE(?, format),
           note = COALESCE(?, note),
           status = COALESCE(?, status),
           updated_at = ?
         WHERE id = ?`,
      ).run(finalName, kind || null, format || null, note || null, status ?? null, now, cleanId)
    } else {
      this.db.prepare(
        `INSERT INTO rev_target(id, name, kind, format, note, status, updated_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(cleanId, finalName, kind || null, format || null, note || null, status || 'open', now)
    }
    return this.getTarget(cleanId)
  }

  getTarget(id) {
    const row = this.db.prepare('SELECT * FROM rev_target WHERE id = ?').get(String(id))
    return row || null
  }

  listTargets({ limit = 100 } = {}) {
    return this.db.prepare('SELECT * FROM rev_target ORDER BY updated_at DESC LIMIT ?').all(Math.max(1, Number(limit) || 100))
  }

  updateTargetStatus(id, status) {
    if (!TARGET_STATUS.includes(status)) {
      throw new Error(`目标状态只能是 ${TARGET_STATUS.join(' / ')}`)
    }
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare('UPDATE rev_target SET status = ?, updated_at = ? WHERE id = ?').run(status, now, String(id))
    return this.getTarget(id)
  }


  addFinding(targetId, { kind, title, evidence, confidence, status } = {}) {
    const cleanTarget = String(targetId || '').trim()
    if (!cleanTarget) throw new Error('必须给目标 id')
    if (!title) throw new Error('finding 必须有 title')
    const res = this.db.prepare(
      `INSERT INTO rev_finding(target_id, kind, title, evidence, confidence, status)
       VALUES(?,?,?,?,?,?)`,
    ).run(cleanTarget, kind || null, String(title), evidence || null, confidence || null, status || 'open')
    this.indexFinding(Number(res.lastInsertRowid))
    return { id: Number(res.lastInsertRowid), target_id: cleanTarget, title, kind, confidence: confidence || null }
  }

  indexFinding(id) {
    const row = this.db.prepare('SELECT title, kind, evidence FROM rev_finding WHERE id = ?').get(id)
    if (!row) return
    this.db.prepare('INSERT INTO rev_finding_fts(finding_id, title, kind, evidence) VALUES(?,?,?,?)').run(id, row.title, row.kind || '', row.evidence || '')
  }

  listFindings(targetId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM rev_finding ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  searchFindings(q, { limit = 50, targetId } = {}) {
    const term = String(q || '').trim()
    if (!term) return []
    const lim = Math.max(1, Number(limit) || 50)
    const tid = targetId ? String(targetId) : null
    try {
      const rows = tid
        ? this.db.prepare(
          `SELECT f.* FROM rev_finding f
           JOIN rev_finding_fts ft ON ft.finding_id = f.id
           WHERE ft MATCH ? AND f.target_id = ?
           ORDER BY rank LIMIT ?`,
        ).all(term, tid, lim)
        : this.db.prepare(
          `SELECT f.* FROM rev_finding f
           JOIN rev_finding_fts ft ON ft.finding_id = f.id
           WHERE ft MATCH ?
           ORDER BY rank LIMIT ?`,
        ).all(term, lim)
      if (rows.length) return rows
    } catch { /* 查询语法问题，退化 */ }
    if (tid) {
      return this.db.prepare(
        'SELECT * FROM rev_finding WHERE target_id = ? AND (title LIKE ? OR evidence LIKE ?) ORDER BY id DESC LIMIT ?',
      ).all(tid, `%${term}%`, `%${term}%`, lim)
    }
    return this.db.prepare(
      'SELECT * FROM rev_finding WHERE title LIKE ? OR evidence LIKE ? ORDER BY id DESC LIMIT ?',
    ).all(`%${term}%`, `%${term}%`, lim)
  }


  addPatch(targetId, { findingId, kind, patchText, status } = {}) {
    const cleanTarget = String(targetId || '').trim()
    if (!cleanTarget) throw new Error('必须给目标 id')
    if (patchText == null) throw new Error('补丁必须给 patch_text')
    const res = this.db.prepare(
      `INSERT INTO rev_patch(target_id, finding_id, kind, patch_text, status)
       VALUES(?,?,?,?,?)`,
    ).run(cleanTarget, findingId ? Number(findingId) : null, kind || null, String(patchText), status || 'draft')
    return { id: Number(res.lastInsertRowid), target_id: cleanTarget, kind, status: status || 'draft' }
  }

  getPatch(patchId) {
    return this.db.prepare('SELECT * FROM rev_patch WHERE id = ?').get(Number(patchId)) || null
  }

  markPatchApplied(patchId, appliedAt) {
    const at = appliedAt || new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare('UPDATE rev_patch SET status = ?, applied_at = ? WHERE id = ?').run('applied', at, Number(patchId))
    return { id: Number(patchId), status: 'applied', applied_at: at }
  }

  listPatches(targetId, { limit = 100 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 100))
    return this.db.prepare(`SELECT * FROM rev_patch ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  addStep(targetId, { tool, action, note, status } = {}) {
    const cleanTarget = String(targetId || '').trim()
    if (!cleanTarget) throw new Error('必须给目标 id')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const next = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM rev_step WHERE target_id = ?').get(cleanTarget)
      const res = this.db.prepare(
        `INSERT INTO rev_step(target_id, seq, tool, action, note, status)
         VALUES(?,?,?,?,?,?)`,
      ).run(cleanTarget, Number(next.n), tool || null, action || null, note || null, status || 'done')
      this.db.exec('COMMIT')
      return { id: Number(res.lastInsertRowid), target_id: cleanTarget, seq: Number(next.n), tool, action }
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* 事务已结束 */ }
      throw error
    }
  }

  listSteps(targetId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM rev_step ${where} ORDER BY seq ASC LIMIT ?`).all(...params)
  }


  addArtifact(targetId, { path, kind, note } = {}) {
    const cleanTarget = String(targetId || '').trim()
    if (!cleanTarget) throw new Error('必须给目标 id')
    if (!path) throw new Error('artifact 必须有 path')
    const res = this.db.prepare(
      'INSERT INTO rev_artifact(target_id, path, kind, note) VALUES(?,?,?,?)',
    ).run(cleanTarget, String(path), kind || null, note || null)
    return { id: Number(res.lastInsertRowid), target_id: cleanTarget, path, kind }
  }

  listArtifacts(targetId, { limit = 100 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 100))
    return this.db.prepare(`SELECT * FROM rev_artifact ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }

  upsertEnv(id, { platform, name, purpose, installedPath, status, note } = {}) {
    const cleanId = String(id || '').trim()
    if (!cleanId) throw new Error('环境项必须有 id')
    const existing = this.getEnv(cleanId)
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      `INSERT INTO rev_env(id, platform, name, purpose, installed_path, status, note, checked_at)
       VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         platform = COALESCE(excluded.platform, rev_env.platform),
         name = COALESCE(excluded.name, rev_env.name),
         purpose = COALESCE(excluded.purpose, rev_env.purpose),
         installed_path = COALESCE(excluded.installed_path, rev_env.installed_path),
         status = COALESCE(excluded.status, rev_env.status),
         note = COALESCE(excluded.note, rev_env.note),
         checked_at = excluded.checked_at`,
    ).run(
      cleanId, platform || null, name || existing?.name || cleanId, purpose || null,
      installedPath || null, status || existing?.status || 'unknown', note || null, now,
    )
    return this.getEnv(cleanId)
  }

  getEnv(id) {
    return this.db.prepare('SELECT * FROM rev_env WHERE id = ?').get(String(id)) || null
  }

  listEnv({ platform } = {}) {
    if (platform) return this.db.prepare('SELECT * FROM rev_env WHERE platform = ? ORDER BY name').all(String(platform))
    return this.db.prepare('SELECT * FROM rev_env ORDER BY platform, name').all()
  }

  addReport(targetId, { kind, content } = {}) {
    const res = this.db.prepare(
      'INSERT INTO rev_report(target_id, kind, content) VALUES(?,?,?)',
    ).run(targetId ? String(targetId) : null, kind || 'summary', content || null)
    return { id: Number(res.lastInsertRowid), target_id: targetId || null, kind }
  }

  listReports(targetId, { limit = 20 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 20))
    return this.db.prepare(`SELECT * FROM rev_report ${where} ORDER BY id DESC LIMIT ?`).all(...params)
  }


  targetOverview(id) {
    const target = this.getTarget(id)
    if (!target) return null
    return {
      target,
      findings: this.listFindings(id),
      patches: this.listPatches(id),
      steps: this.listSteps(id),
      artifacts: this.listArtifacts(id),
      reports: this.listReports(id),
    }
  }

  stats() {
    const one = (sql) => (this.db.prepare(sql).get() || {}).n || 0
    return {
      targets: one('SELECT COUNT(*) AS n FROM rev_target'),
      findings: one('SELECT COUNT(*) AS n FROM rev_finding'),
      patches: one('SELECT COUNT(*) AS n FROM rev_patch'),
      steps: one('SELECT COUNT(*) AS n FROM rev_step'),
      artifacts: one('SELECT COUNT(*) AS n FROM rev_artifact'),
      env: one('SELECT COUNT(*) AS n FROM rev_env'),
      reports: one('SELECT COUNT(*) AS n FROM rev_report'),
    }
  }
}

const cache = new Map()
export function revStore(root = revDataDir()) {
  if (!cache.has(root)) cache.set(root, new RevStore(root))
  return cache.get(root)
}


function readSliceAt(fd, position, length) {
  const buf = Buffer.alloc(length)
  const n = readSync(fd, buf, 0, length, position)
  return buf.subarray(0, n)
}

export function detectTargetFormat(filePath) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    const head = readSliceAt(fd, 0, 4096)
    if (head.length === 0) return { format: '未知', platform: 'unknown', confident: false, detail: '空文件' }
    const b = (i) => head[i]
    const hex = (i, n) => Array.from({ length: n }, (_, k) => head[i + k]?.toString(16).padStart(2, '0')).join('')

    if (b(0) === 0x4d && b(1) === 0x5a) {
      return { format: 'PE', platform: 'windows', confident: true, detail: 'MZ 头 → PE 可执行（EXE/DLL/SYS）' }
    }
    if (b(0) === 0x7f && b(1) === 0x45 && b(2) === 0x4c && b(3) === 0x46) {
      return { format: 'ELF', platform: 'linux', confident: true, detail: '\\x7fELF → ELF 可执行/共享库' }
    }
    const m32be = hex(0, 4) === 'feedface'
    const m32le = hex(0, 4) === 'cefaedfe'
    const m64be = hex(0, 4) === 'feedfacf'
    const m64le = hex(0, 4) === 'cffaedfe'
    const fatbe = hex(0, 4) === 'cafebabe'
    const fatle = hex(0, 4) === 'bebafeca'
    if (m32be || m32le || m64be || m64le || fatbe || fatle) {
      return { format: 'Mach-O', platform: 'macos', confident: true, detail: (fatbe || fatle) ? 'fat/universal Mach-O' : 'Mach-O' }
    }
    if (hex(0, 4) === '6465780a' || (b(0) === 0x64 && b(1) === 0x65 && b(2) === 0x78)) {
      return { format: 'DEX', platform: 'android', confident: true, detail: 'dex\\n → Dalvik 字节码' }
    }
    if (b(0) === 0x50 && b(1) === 0x4b && (b(2) === 0x03 || b(2) === 0x05 || b(2) === 0x07)) {
      const size = fstatSync(fd).size
      const tailLen = Math.min(size, 512 * 1024)
      const tailSlice = readSliceAt(fd, size - tailLen, tailLen).toString('latin1')
      if (tailSlice.includes('classes.dex')) {
        return { format: 'APK', platform: 'android', confident: true, detail: 'zip 内含 classes.dex → Android APK' }
      }
      if (/Payload\/[A-Za-z0-9 ._-]+\.app\//.test(tailSlice)) {
        return { format: 'IPA', platform: 'iphone', confident: true, detail: 'zip 内含 Payload/*.app → iOS IPA' }
      }
      if (tailSlice.includes('META-INF/MANIFEST.MF')) {
        return { format: 'JAR', platform: 'android', confident: false, detail: 'zip 含 MANIFEST → JAR（可能 Android 库或 Java 程序）' }
      }
      return { format: 'ZIP', platform: 'unknown', confident: false, detail: 'zip 容器，内部无 classes.dex / Payload 特征' }
    }
    const headText = head.subarray(0, 256).toString('utf8').trimStart()
    if (/^<\?php/i.test(headText)) return { format: 'PHP', platform: 'web', confident: true, detail: '<?php → PHP 脚本' }
    if (/^<html|^<!doctype html|^<script/i.test(headText)) return { format: 'HTML/JS', platform: 'web', confident: true, detail: 'HTML/JS 文本' }
    if (/^#!\/|\/\/|^\s*(import |export |const |let |function |def |use )/.test(headText)) {
      return { format: '脚本', platform: 'web', confident: false, detail: '文本脚本（JS/TS/Python/Shell 等）' }
    }
    if (/^[A-Za-z0-9_-]+\s+(GET|POST|PUT|DELETE|PATCH)\s+HTTP\//.test(headText)) {
      return { format: 'HTTP', platform: 'web', confident: true, detail: 'HTTP 请求/响应文本' }
    }
    return { format: '未知', platform: 'unknown', confident: false, detail: '未见已知 magic，先按样本处理' }
  } catch (error) {
    return { format: '未知', platform: 'unknown', confident: false, detail: `读取失败：${error instanceof Error ? error.message : String(error)}` }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* 已关闭 */ }
    }
  }
}

export function recommendPlaybookFor(formatOrPlatform) {
  const p = String(formatOrPlatform || '').toLowerCase()
  const table = {
    windows: 'rev-windows', pe: 'rev-windows', exe: 'rev-windows', dll: 'rev-windows',
    linux: 'rev-linux', elf: 'rev-linux', so: 'rev-linux', ko: 'rev-linux',
    macos: 'rev-macos', 'mach-o': 'rev-macos', macho: 'rev-macos', ipa: 'rev-ios',
    iphone: 'rev-ios', ios: 'rev-ios',
    android: 'rev-android', apk: 'rev-android', dex: 'rev-android',
    web: 'rev-web', php: 'rev-web', js: 'rev-web', http: 'rev-web', 'html/js': 'rev-web',
    cheat: 'rev-cheat', unknown: 'rev-triage', '未知': 'rev-triage',
  }
  return table[p] || 'rev-triage'
}
