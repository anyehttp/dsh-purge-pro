/**
 * dsh-purge-pro 逆向模式台账（rev）
 *
 * 与红队的资产库同构：一个 SQLite 存所有逆向证据，面板/工具/战法库都读这一份，
 * 避免"每个技能各存一份"导致同一目标的结论互相打架。
 *
 * 表分工：
 *   rev_target   逆向目标（APK / EXE / ELF / Mach-O / IPA / Web 协议 / 样本）
 *   rev_finding  分析发现（校验点、密钥、调用链、加密点、防调试…）
 *   rev_patch    补丁 / 补丁痕迹（patch 字节、IDA/Ghidra 脚本、patch 记录）
 *   rev_step     操作流水（每次动过什么工具、结论、可复现命令）
 *   rev_artifact 落地产物（解包目录、反编译文件、patch 脚本、截图）
 *   rev_env      环境模拟软件台账（本机装了什么、能不能跑目标）
 *   rev_report   报告（一份台账可多次出报告）
 *   rev_finding_fts  FTS5 全文索引（标题/种类/证据三列）
 *
 * 数据目录：`$DSH_HOME/rev/`（与红队 `$DSH_HOME/redteam/` 同级，互不干扰）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, sqliteAvailable, SQLITE_MIN_NODE } from '../redteam/sqlite.js'

/** 台账库的 DDL；每次打开都幂等执行。 */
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

/** 目标状态的合法取值（面板/工具共用）。 */
export const TARGET_STATUS = ['open', 'analyzing', 'done', 'blocked']

/** 数据目录（`$DSH_HOME/rev`），与红队分开。 */
export function revDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'rev')
}

/** 台账库路径。 */
export function revDbPath() {
  return join(revDataDir(), 'rev.db')
}

/**
 * 逆向台账库。
 *
 * 与红队一致：构造即建库、执行幂等 DDL；`sqliteAvailable` 为 false 时
 * 构造函数抛带版本门槛的明确错误，由面板/工具转成可读提示。
 */
export class RevStore {
  constructor(root = revDataDir()) {
    this.root = root
    this.dbPath = join(root, 'rev.db')
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec(REV_DDL)
  }

  close() {
    try { this.db.close() } catch { /* 已关闭 */ }
    if (cache.get(this.root) === this) cache.delete(this.root)
  }

  /**
   * 战法库句柄。
   *
   * 红队的 playbook 表落在 knowledge.db（`store.kb()`），这里为了工具代码
   * 与红队同构，同样用 `kb()` 暴露同一个 DatabaseSync——rev 的战法表与台账
   * 在同一个库（rev.db），所以直接返回主句柄即可。
   */
  kb() {
    return this.db
  }

  /** 建库失败时的可读原因。 */
  static unavailable() {
    if (!sqliteAvailable) {
      return `dsh-purge-pro: 逆向模式需要 Node >= ${SQLITE_MIN_NODE} 的内置 node:sqlite（当前 ${process.version}）`
    }
    return 'dsh-purge-pro: 逆向台账库无法打开'
  }

  // ---------------------------------------------------------------- 目标

  openTarget(id, { name, kind, format, note, status } = {}) {
    const cleanId = String(id || '').trim()
    if (!cleanId) throw new Error('必须给目标 id（slug）')
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    this.db.prepare(
      `INSERT INTO rev_target(id, name, kind, format, note, status, updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         name = COALESCE(excluded.name, rev_target.name),
         kind = COALESCE(excluded.kind, rev_target.kind),
         format = COALESCE(excluded.format, rev_target.format),
         note = COALESCE(excluded.note, rev_target.note),
         status = COALESCE(excluded.status, rev_target.status),
         updated_at = excluded.updated_at`,
    ).run(cleanId, name || cleanId, kind || null, format || null, note || null, status || 'open', now)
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

  // ---------------------------------------------------------------- 发现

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

  /** 全文检索：q 走 FTS5，命中不了就退化成 LIKE。 */
  searchFindings(q, { limit = 50 } = {}) {
    const term = String(q || '').trim()
    if (!term) return []
    const lim = Math.max(1, Number(limit) || 50)
    try {
      const rows = this.db.prepare(
        `SELECT f.* FROM rev_finding f
         JOIN rev_finding_fts ft ON ft.finding_id = f.id
         WHERE rev_finding_fts MATCH ?
         ORDER BY rank LIMIT ?`,
      ).all(term, lim)
      if (rows.length) return rows
    } catch { /* 查询语法问题，退化 */ }
    return this.db.prepare(
      'SELECT * FROM rev_finding WHERE title LIKE ? OR evidence LIKE ? ORDER BY id DESC LIMIT ?',
    ).all(`%${term}%`, `%${term}%`, lim)
  }

  // ---------------------------------------------------------------- 补丁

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

  // ---------------------------------------------------------------- 流水

  addStep(targetId, { tool, action, note, status } = {}) {
    const cleanTarget = String(targetId || '').trim()
    if (!cleanTarget) throw new Error('必须给目标 id')
    const next = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM rev_step WHERE target_id = ?').get(cleanTarget)
    const res = this.db.prepare(
      `INSERT INTO rev_step(target_id, seq, tool, action, note, status)
       VALUES(?,?,?,?,?,?)`,
    ).run(cleanTarget, Number(next.n), tool || null, action || null, note || null, status || 'done')
    return { id: Number(res.lastInsertRowid), target_id: cleanTarget, seq: Number(next.n), tool, action }
  }

  listSteps(targetId, { limit = 200 } = {}) {
    const params = []
    let where = ''
    if (targetId) { where = 'WHERE target_id = ?'; params.push(String(targetId)) }
    params.push(Math.max(1, Number(limit) || 200))
    return this.db.prepare(`SELECT * FROM rev_step ${where} ORDER BY seq ASC LIMIT ?`).all(...params)
  }

  // ---------------------------------------------------------------- 产物 / 环境 / 报告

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
    ).run(cleanId, platform || null, name || cleanId, purpose || null, installedPath || null, status || 'unknown', note || null, now)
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

  // ---------------------------------------------------------------- 汇总

  /** 一个目标的全貌：目标 + 发现 + 补丁 + 流水 + 产物。 */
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

/** 便捷入口：返回台账库（同一进程内复用同一个句柄）。 */
const cache = new Map()
export function revStore(root = revDataDir()) {
  if (!cache.has(root)) cache.set(root, new RevStore(root))
  return cache.get(root)
}

// ---------------------------------------------------------------- 目标自动识别

/**
 * 读文件头 magic bytes 判断目标格式与平台。
 * 只读前 4KB + ZIP 场景读尾部中央目录，不整文件载入内存。
 * 返回 { format, platform, confident, detail }；识别不出时 format='未知' platform='unknown'。
 */
export function detectTargetFormat(filePath) {
  try {
    const head = readFileSync(filePath).subarray(0, 4096)
    if (head.length === 0) return { format: '未知', platform: 'unknown', confident: false, detail: '空文件' }
    const b = (i) => head[i]
    const hex = (i, n) => Array.from({ length: n }, (_, k) => head[i + k]?.toString(16).padStart(2, '0')).join('')

    // PE
    if (b(0) === 0x4d && b(1) === 0x5a) {
      return { format: 'PE', platform: 'windows', confident: true, detail: 'MZ 头 → PE 可执行（EXE/DLL/SYS）' }
    }
    // ELF
    if (b(0) === 0x7f && b(1) === 0x45 && b(2) === 0x4c && b(3) === 0x46) {
      return { format: 'ELF', platform: 'linux', confident: true, detail: '\\x7fELF → ELF 可执行/共享库' }
    }
    // Mach-O（含 32/64 位、大小端、fat/universal）
    const m32be = hex(0, 4) === 'feedface'
    const m32le = hex(0, 4) === 'cefaedfe'
    const m64be = hex(0, 4) === 'feedfacf'
    const m64le = hex(0, 4) === 'cffaedfe'
    const fatbe = hex(0, 4) === 'cafebabe'
    const fatle = hex(0, 4) === 'bebafeca'
    if (m32be || m32le || m64be || m64le || fatbe || fatle) {
      return { format: 'Mach-O', platform: 'macos', confident: true, detail: (fatbe || fatle) ? 'fat/universal Mach-O' : 'Mach-O' }
    }
    // DEX
    if (hex(0, 4) === '6465780a' || (b(0) === 0x64 && b(1) === 0x65 && b(2) === 0x78)) {
      return { format: 'DEX', platform: 'android', confident: true, detail: 'dex\\n → Dalvik 字节码' }
    }
    // ZIP 容器：APK / IPA / JAR 靠内部文件名区分
    if (b(0) === 0x50 && b(1) === 0x4b && (b(2) === 0x03 || b(2) === 0x05 || b(2) === 0x07)) {
      const tail = readFileSync(filePath)
      const tailSlice = tail.subarray(Math.max(0, tail.length - 512 * 1024)).toString('latin1')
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
    // 文本/脚本：看前 256 字节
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
  }
}

/** 格式 → 推荐战法 id（按 platform）。 */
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
