import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { cveDbStatus, resetCveDbCache, validateCveDbFile, withCveDbWrite } from './cve-db.js'

const DEFAULT_BASE = ''

const MAX_BYTES = 400 * 1024 * 1024

const AUTO_CHECK_HOURS = 24

export function intelBaseUrl(env = process.env) {
  const raw = String(env.REDTEAM_INTEL_BASE || '').trim()
  return (raw || DEFAULT_BASE).replace(/\/+$/, '')
}

export function intelSyncEnabled(env = process.env) {
  if (String(env.REDTEAM_INTEL_SYNC ?? '') === '0') return false
  return String(env.REDTEAM_INTEL_BASE || '').trim() !== ''
}

function statePath(root) { return join(root, 'kb', 'intel-sync.json') }
function dbPath(root) { return join(root, 'kb', 'cve.db') }

function readState(root) {
  try { return JSON.parse(readFileSync(statePath(root), 'utf8')) } catch { return {} }
}

function writeState(root, patch) {
  try {
    mkdirSync(join(root, 'kb'), { recursive: true })
    writeFileSync(statePath(root), JSON.stringify({ ...readState(root), ...patch }, null, 2))
  } catch { /* 写不进去不影响数据本身 */ }
}

function fetchBuffer(url, timeoutMs, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 6) { reject(new Error('redirect')); return }
    const lib = url.startsWith('http:') ? http : https
    const req = lib.get(url, {
      headers: {
        'User-Agent': 'dsh-purge-pro-redteam',
        Accept: 'application/octet-stream, application/json, */*',
      },
    }, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume()
        resolve(fetchBuffer(new URL(res.headers.location, url).href, timeoutMs, hops + 1))
        return
      }
      if (code !== 200) { res.resume(); reject(new Error('HTTP ' + code)); return }
      const chunks = []
      let bytes = 0
      res.on('data', (c) => {
        bytes += c.length
        if (bytes > MAX_BYTES) { req.destroy(); reject(new Error('too large')); return }
        chunks.push(c)
      })
      res.on('end', () => resolve(Buffer.concat(chunks)))
      res.on('error', reject)
    })
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error('timeout')) })
    req.on('error', reject)
  })
}

async function fetchJson(url, timeoutMs) {
  const buf = await fetchBuffer(url, timeoutMs)
  return JSON.parse(buf.toString('utf8'))
}

export async function fetchIntelManifest(options = {}) {
  const base = options.base || intelBaseUrl()
  if (!base) return { ok: false, url: '', error: 'no-base', note: '没有配数据源（REDTEAM_INTEL_BASE）' }
  const url = base + '/intel/manifest.json'
  try {
    const raw = await fetchJson(url, options.timeoutMs || 20000)
    const sha = String(raw?.sha256 || '').toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, url, error: 'invalid-manifest-sha256' }
    const size = Number(raw?.size)
    if (!Number.isSafeInteger(size) || size <= 0) return { ok: false, url, error: 'invalid-manifest-size' }
    const file = String(raw?.file || 'cve.db.gz')
    if (!/^[A-Za-z0-9._-]+$/.test(file)) return { ok: false, url, error: 'invalid-manifest-file' }
    return {
      ok: true,
      url,
      version: Number(raw?.version) || 0,
      built_at: Number(raw?.built_at) || 0,
      sha256: sha,
      size,
      file,
      sources: raw?.sources ?? null,
    }
  } catch (error) {
    return { ok: false, url, error: String(error?.message ?? error) }
  }
}

export function localIntelInfo(root) {
  const st = cveDbStatus(root)
  const state = readState(root)
  return {
    available: st.available === true,
    path: dbPath(root),
    version: Number(st.version) || 0,
    built_at: Number(st.built_at) || 0,
    count: Number(st.count) || 0,
    sha256: String(state.sha256 || ''),
    synced_at: Number(state.synced_at) || 0,
    source: String(state.source || ''),
  }
}

export function intelCompare(local, remote) {
  if (!remote || remote.ok !== true) {
    return { state: 'unknown', reason: remote?.error || '拿不到云端清单' }
  }
  if (!local || local.available !== true) {
    return { state: 'remote_newer', reason: '本机没有可用底库，需要首次安装' }
  }
  if (remote.sha256 && local.sha256 && remote.sha256 === local.sha256) {
    return { state: 'same', reason: '本机与云端是同一份（sha256 相同）' }
  }
  if (remote.built_at > 0 && local.built_at > 0) {
    if (remote.built_at > local.built_at) {
      return { state: 'remote_newer', reason: '云端更新（' + ageText(remote.built_at, local.built_at) + '）' }
    }
    if (remote.built_at < local.built_at) {
      return { state: 'local_newer', reason: '本机比云端新（本机是本地构建或云端还没同步）' }
    }
    return { state: 'same', reason: '构建时间相同' }
  }
  return { state: 'unknown', reason: '缺少构建时间，无法比较' }
}

function ageText(a, b) {
  const days = Math.abs(a - b) / 86400000
  if (days < 1) return '不到一天'
  if (days < 30) return Math.round(days) + ' 天'
  return Math.round(days / 30) + ' 个月'
}

export async function syncIntel(root, options = {}) {
  if (!root) return { action: 'skipped', reason: 'no-root' }
  if (!options.base && !intelSyncEnabled() && options.force !== true) return { action: 'skipped', reason: 'disabled' }
  return withCveDbWrite(root, () => syncIntelUnlocked(root, options))
}

async function syncIntelUnlocked(root, options = {}) {
  const remote = await fetchIntelManifest(options)
  const local = localIntelInfo(root)
  const cmp = intelCompare(local, remote)

  if (options.dryRun === true) {
    return { action: 'skipped', reason: 'dry-run', remote, local, compare: cmp }
  }
  if (remote.ok !== true) {
    return { action: 'skipped', reason: 'no-manifest', remote, local, compare: cmp, error: remote.error }
  }
  if (options.force !== true) {
    if (cmp.state === 'same') return { action: 'skipped', reason: 'up-to-date', remote, local, compare: cmp }
    if (cmp.state === 'local_newer' && options.allowDowngrade !== true) {
      return { action: 'skipped', reason: 'local-newer', remote, local, compare: cmp }
    }
  }

  const base = options.base || intelBaseUrl()
  const url = base + '/intel/' + (remote.file || 'cve.db.gz')
  const dst = dbPath(root)
  const tempToken = `${process.pid}-${randomUUID()}`
  const tmp = `${dst}.sync-${tempToken}.tmp`
  const tmpDb = `${dst}.sync-probe-${tempToken}.db`
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180000

  try {
    try { rmSync(tmp, { force: true }); rmSync(tmpDb, { force: true }) } catch { /* stale temp is disposable */ }
    const buf = await fetchBuffer(url, timeoutMs)
    const sha = createHash('sha256').update(buf).digest('hex')
    if (sha !== remote.sha256) {
      throw new Error('sha256 不符（云端 ' + remote.sha256.slice(0, 12) + '，下载 ' + sha.slice(0, 12) + '）')
    }
    if (buf.length !== remote.size) {
      throw new Error('体积不符（清单 ' + remote.size + '，下载 ' + buf.length + '）')
    }
    mkdirSync(join(root, 'kb'), { recursive: true })
    writeFileSync(tmp, buf)
    const { createReadStream, createWriteStream } = await import('node:fs')
    const { createGunzip } = await import('node:zlib')
    const { pipeline } = await import('node:stream/promises')
    await pipeline(createReadStream(tmp), createGunzip(), createWriteStream(tmpDb))
    const checked = validateCveDbFile(tmpDb)
    if (!checked.ok) throw new Error('SQLite 校验失败：' + checked.error)
    resetCveDbCache()
    try {
      renameSync(tmpDb, dst)
    } catch (error) {
      return {
        action: 'deferred', reason: 'locked', remote, local, compare: cmp,
        error: String(error?.message ?? error),
        hint: '本机底库正被别的进程占用，重启后再同步',
      }
    }
    writeState(root, {
      sha256: sha, synced_at: Date.now(), source: url,
      version: remote.version, built_at: remote.built_at,
    })
    resetCveDbCache()
    const after = localIntelInfo(root)
    return { action: 'updated', remote, local: after, compare: cmp, bytes: buf.length, sha256: sha }
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    return {
      action: 'failed',
      error: String(error?.message ?? error),
      remote, local, compare: cmp,
      note: '同步失败，继续用本机这份；不影响任何查询',
    }
  } finally {
    try { rmSync(tmp, { force: true }); rmSync(tmpDb, { force: true }) } catch { /* 清理失败不覆盖旧库 */ }
  }
}

function rotateHours() {
  const raw = Number(process.env.REDTEAM_INTEL_CHECK_HOURS)
  return Number.isFinite(raw) && raw >= 0 ? raw : AUTO_CHECK_HOURS
}

export async function syncIntelIfStale(options = {}) {
  if (!options.base && !intelSyncEnabled()) return { action: 'skipped', reason: 'disabled' }
  const root = options.root
  if (!root) return { action: 'skipped', reason: 'no-root' }
  const hours = rotateHours()
  if (hours === 0 && options.force !== true) return { action: 'skipped', reason: 'auto-off' }
  if (options.force !== true) {
    const state = readState(root)
    const last = Number(state.checked_at) || 0
    if (last > 0 && Date.now() - last < hours * 3600000) {
      return { action: 'skipped', reason: 'fresh', age_hours: Math.round(((Date.now() - last) / 3600000) * 10) / 10 }
    }
  }
  const remote = await fetchIntelManifest(options)
  const local = localIntelInfo(root)
  const cmp = intelCompare(local, remote)
  if (remote.ok !== true) return { action: 'skipped', reason: 'no-manifest', compare: cmp, error: remote.error }
  writeState(root, { checked_at: Date.now() })
  if (cmp.state !== 'remote_newer' && options.force !== true) {
    return { action: 'skipped', reason: cmp.state, compare: cmp }
  }
  return syncIntel(root, { ...options, force: options.force === true })
}

export function intelSyncStatus(root) {
  const local = localIntelInfo(root)
  const state = readState(root)
  return {
    enabled: intelSyncEnabled(),
    base: intelBaseUrl(),
    auto_check_hours: rotateHours(),
    last_checked_at: Number(state.checked_at) || 0,
    last_synced_at: Number(state.synced_at) || 0,
    local,
  }
}

