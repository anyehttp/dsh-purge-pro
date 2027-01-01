import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'

const KEV_URLS = [
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json?download=1',
]

const KEV_TTL_HOURS = 24

function kevEnabled(env = process.env) {
  return String(env.REDTEAM_KEV ?? '') !== '0'
}

function kevPath(root) {
  return join(root, 'kb', 'cve-kev.json')
}

const memo = new Map()

function normalizeCve(text) {
  const m = String(text ?? '').match(/CVE-\d{4}-\d{4,7}/i)
  return m ? m[0].toUpperCase() : ''
}

function fetchJson(url, timeoutMs, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) { reject(new Error('redirect')); return }
    const lib = url.startsWith('http:') ? http : https
    const req = lib.get(url, { headers: { 'User-Agent': 'dsh-purge-pro-redteam' } }, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume()
        resolve(fetchJson(new URL(res.headers.location, url).href, timeoutMs, hops + 1))
        return
      }
      if (code !== 200) { res.resume(); reject(new Error('HTTP ' + code)); return }
      const chunks = []
      let bytes = 0
      res.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > 64 * 1024 * 1024) { req.destroy(); reject(new Error('too large')); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
      })
      res.on('error', reject)
    })
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error('timeout')) })
    req.on('error', reject)
  })
}

function slim(body) {
  const list = Array.isArray(body?.vulnerabilities) ? body.vulnerabilities : []
  const items = []
  for (const row of list) {
    const cve = normalizeCve(row?.cveID)
    if (!cve) continue
    items.push({
      cve,
      vendor: String(row.vendorProject ?? ''),
      product: String(row.product ?? ''),
      name: String(row.vulnerabilityName ?? ''),
      added: String(row.dateAdded ?? ''),
      ransomware: String(row.knownRansomwareCampaignUse ?? '') === 'Known',
    })
  }
  return { fetched_at: Date.now(), count: items.length, items }
}

export function kevStatus(root) {
  if (!kevEnabled()) return { available: false, enabled: false, note: '公告层已关闭（REDTEAM_KEV=0）' }
  const path = kevPath(root)
  if (!existsSync(path)) return { available: false, enabled: true, count: 0, note: '还没有公告数据（跑一次 redteam_template_refresh action=refresh 或等自动刷新）' }
  try {
    const stat = statSync(path)
    const cached = memo.get(root)
    const data = cached && cached.mtimeMs === stat.mtimeMs ? cached.data : JSON.parse(readFileSync(path, 'utf8'))
    if (!cached || cached.mtimeMs !== stat.mtimeMs) memo.set(root, { mtimeMs: stat.mtimeMs, data })
    const ageHours = Math.max(0, (Date.now() - Number(data.fetched_at || 0)) / 3600000)
    return {
      available: true,
      enabled: true,
      count: Number(data.count || (data.items || []).length),
      fetched_at: Number(data.fetched_at || 0),
      age_hours: Math.round(ageHours * 10) / 10,
      stale: ageHours > KEV_TTL_HOURS,
      note: ageHours > KEV_TTL_HOURS ? '公告数据已过期，命中仅供参考' : undefined,
    }
  } catch (error) {
    return { available: false, enabled: true, count: 0, note: '公告数据读不出来：' + String(error?.message ?? error) }
  }
}

export function lookupKev(root, cves) {
  if (!kevEnabled() || !root) return []
  const wanted = new Set()
  for (const raw of Array.isArray(cves) ? cves : [cves]) {
    for (const hit of String(raw ?? '').match(/CVE-\d{4}-\d{4,7}/gi) || []) wanted.add(hit.toUpperCase())
  }
  if (wanted.size === 0) return []
  const path = kevPath(root)
  if (!existsSync(path)) return []
  try {
    const stat = statSync(path)
    const cached = memo.get(root)
    const data = cached && cached.mtimeMs === stat.mtimeMs ? cached.data : JSON.parse(readFileSync(path, 'utf8'))
    if (!cached || cached.mtimeMs !== stat.mtimeMs) memo.set(root, { mtimeMs: stat.mtimeMs, data })
    return (data.items || []).filter((item) => wanted.has(item.cve)).slice(0, 50)
  } catch { return [] }
}

export async function refreshKevIfStale(options = {}) {
  if (!kevEnabled()) return { action: 'skipped', reason: 'disabled' }
  const root = options.root
  if (!root) return { action: 'skipped', reason: 'no-root' }
  if (options.force !== true) {
    const status = kevStatus(root)
    if (status.available && status.stale !== true) {
      return { action: 'skipped', reason: 'fresh', age_hours: status.age_hours }
    }
  }
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 60000
  let lastError = ''
  for (const url of KEV_URLS) {
    try {
      const body = await fetchJson(url, timeoutMs)
      const payload = slim(body)
      if (payload.count === 0) throw new Error('返回里没有漏洞条目')
      mkdirSync(join(root, 'kb'), { recursive: true })
      writeFileSync(kevPath(root), JSON.stringify(payload), 'utf8')
      memo.delete(root)
      return { action: 'refreshed', count: payload.count }
    } catch (error) {
      lastError = String(error?.message ?? error)
    }
  }
  return { action: 'failed', error: lastError || '公告拉取失败' }
}

export function resetKevMemo() {
  memo.clear()
}
