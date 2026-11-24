/**
 * 知识库统一入口（KB v2）：把「POC / CVE / nuclei 模板 / exploit / GitHub 仓库 / 战法 / 资产 / 得分」
 * 八个数据源合成一次查询，模型只需要记一个工具名。
 *
 * 为什么要统一：这些数据本来就分散在三个库里——engagement 库（assets.db，poc / playbook / asset / score_hit）、
 * 知识库（kb/cve.db，cve / template / exploit / poc_github）、以及 store 的 nuclei 索引缓存。
 * 让模型自己判断「该查哪个库」是浪费上下文，也容易查漏；这里一次 fan-out 再按 scope 收敛。
 *
 * 离线优先：所有查询都只读本地文件，不发网络请求。内网/断网机器照样能用。
 */

import {
  searchCve,
  searchTemplates,
  searchExploits,
  searchPocRepos,
  cveDbStatus,
  templateCatalogStatus,
} from './cve-db.js'

const SCOPES = ['all', 'poc', 'cve', 'template', 'exploit', 'repo', 'asset', 'playbook', 'score']

function safeCall(fn, fallback) {
  try { return fn() } catch { return fallback }
}

function tableExists(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(String(name)))
  } catch { return false }
}

/** 三个库的规模概览：先告诉模型「手上有什么」，再决定查什么。 */
export function kbStats(store, engagement) {
  const root = store.root
  const poc = safeCall(() => store.pocStats(), { available: false })
  const cve = safeCall(() => cveDbStatus(root), { available: false })
  const templates = safeCall(() => templateCatalogStatus(root), { available: false })
  let playbooks = { total: 0, steps: 0 }
  let assets = 0
  let scores = { points: 0, hits: 0 }
  try {
    /* 得分在舵标库（assets.db），poc/战法在知识库（knowledge.db）——两个句柄别混。 */
    const kb = store.kb()
    const db = store.db(engagement)
    if (tableExists(kb, 'playbook')) {
      playbooks = {
        total: Number(kb.prepare('SELECT COUNT(*) AS n FROM playbook').get()?.n) || 0,
        steps: Number(kb.prepare('SELECT COUNT(*) AS n FROM playbook_step').get()?.n) || 0,
      }
    }
    assets = Number(db.prepare('SELECT COUNT(*) AS n FROM asset').get()?.n) || 0
    scores = {
      points: Number(db.prepare('SELECT COUNT(*) AS n FROM score_point').get()?.n) || 0,
      hits: Number(db.prepare('SELECT COUNT(*) AS n FROM score_hit').get()?.n) || 0,
    }
  } catch { /* 库还没建出来就当空 */ }
  return { ok: true, poc, cve, templates, playbooks, assets, scores }
}

/**
 * 本地表检索。注意两个库不是同一个：
 *   · asset / score_hit 在**舵标库**（`store.db(engagement)` → assets.db）
 *   · playbook 在**知识库**（`store.kb()` → knowledge.db），因为战法目录是全局的，run 才带 engagement 列
 * 一开始我把三者都挂在 kb() 上，asset 查询会静默找不到表——测试时才发现。
 */
function searchLocal(store, engagement, scope, q, limit) {
  const db = scope === 'playbook' ? store.kb() : store.db(engagement)
  const like = `%${q}%`
  if (scope === 'asset') {
    return db.prepare(`SELECT a.id, a.ip, a.primary_name, a.segment_cidr, a.state, a.priority, a.potential
      FROM asset a
      WHERE a.ip LIKE ? OR a.primary_name LIKE ? OR a.segment_cidr LIKE ?
         OR EXISTS (SELECT 1 FROM asset_name n WHERE n.asset_id = a.id AND n.name LIKE ?)
      ORDER BY a.priority DESC, a.ip_int LIMIT ?`).all(like, like, like, like, limit)
      .map((r) => ({ kind: 'asset', id: r.id, title: `${r.ip}${r.primary_name ? ' (' + r.primary_name + ')' : ''}`, sub: `${r.segment_cidr || ''} · ${r.state || ''}${r.priority ? ' · priority=' + r.priority : ''}`, ref: `asset:${r.id}` }))
  }
  if (scope === 'playbook') {
    if (!tableExists(db, 'playbook')) return []
    return db.prepare(`SELECT id, name, stage, summary FROM playbook
      WHERE id LIKE ? OR name LIKE ? OR summary LIKE ? OR category LIKE ? LIMIT ?`).all(like, like, like, like, limit)
      .map((r) => ({ kind: 'playbook', id: r.id, title: `${r.name} (${r.id})`, sub: `${r.stage} · ${String(r.summary || '').slice(0, 80)}`, ref: `playbook:${r.id}` }))
  }
  if (scope === 'score') {
    if (!tableExists(db, 'score_hit')) return []
    return db.prepare(`SELECT h.id, h.point_code, p.name AS point_name, h.asset_id, h.note
      FROM score_hit h LEFT JOIN score_point p ON p.code = h.point_code
      WHERE h.point_code LIKE ? OR p.name LIKE ? OR h.note LIKE ? LIMIT ?`).all(like, like, like, limit)
      .map((r) => ({ kind: 'score', id: r.id, title: r.point_name || r.point_code || `hit#${r.id}`, sub: `asset=${r.asset_id ?? '-'} · ${String(r.note || '').slice(0, 60)}`, ref: `score_hit:${r.id}` }))
  }
  return []
}

/**
 * 统一检索。
 * @param store  RedteamStore 实例
 * @param engagement 舵标 id（资产/战法/得分只在舵标库里有意义）
 * @param options `{ q, scope='all', limit=10 }`
 */
export function kbSearch(store, engagement, options = {}) {
  const q = String(options.q || options.query || '').trim()
  const scope = SCOPES.includes(String(options.scope || 'all')) ? String(options.scope || 'all') : 'all'
  const limit = Math.min(Math.max(Number(options.limit) || 10, 1), 50)
  if (!q) return { ok: false, error: 'q 不能为空：给个组件名 / CVE 编号 / 关键词 / IP' }
  const root = store.root
  const wants = (name) => scope === 'all' || scope === name
  const out = { ok: true, q, scope, groups: [], truncated: false }

  if (wants('poc')) {
    const rows = safeCall(() => store.searchPocs({ q, limit }), [])
    out.groups.push({ scope: 'poc', total: rows.length, items: rows.slice(0, limit).map((r) => ({ kind: 'poc', id: r.id, title: r.title || r.cve || `poc#${r.id}`, sub: [r.cve, r.component, r.category, r.verified ? 'verified' : null].filter(Boolean).join(' · '), ref: `poc:${r.id}` })) })
    if (rows.length > limit) out.truncated = true
  }
  if (wants('cve')) {
    const rows = safeCall(() => searchCve(root, { q, limit }), [])
    out.groups.push({ scope: 'cve', total: rows.length, items: rows.slice(0, limit).map((r) => ({ kind: 'cve', id: r.cve, title: r.cve, sub: [r.severity, r.cvss, r.product, String(r.title || '').slice(0, 70)].filter((x) => x !== undefined && x !== null && x !== '').join(' · '), ref: `cve:${r.cve}` })) })
    if (rows.length > limit) out.truncated = true
  }
  if (wants('template')) {
    /* 本机实扫优先（带真实路径），底库清单兜底。 */
    const local = safeCall(() => store.searchTemplates({ q, limit }), [])
    const rows = local.length > 0 ? local : safeCall(() => searchTemplates(root, { q, limit }), [])
    out.groups.push({ scope: 'template', total: rows.length, source: local.length > 0 ? 'local' : 'catalog', items: rows.slice(0, limit).map((r) => ({ kind: 'template', id: r.path || r.id, title: r.name || r.id || r.path, sub: [r.severity, (r.cves || '').slice(0, 40), r.tags].filter(Boolean).join(' · '), ref: `template:${r.path || r.id}` })) })
  }
  if (wants('exploit')) {
    const rows = safeCall(() => searchExploits(root, { q, limit }), [])
    out.groups.push({ scope: 'exploit', total: rows.length, items: rows.slice(0, limit).map((r) => ({ kind: 'exploit', id: r.id, title: r.title || r.id, sub: [r.type, r.platform, r.cve || (r.cves || '').slice(0, 30), r.msf ? 'metasploit' : null].filter(Boolean).join(' · '), ref: `exploit:${r.id}` })) })
  }
  if (wants('repo')) {
    const rows = safeCall(() => searchPocRepos(root, { q, limit }), [])
    out.groups.push({ scope: 'repo', total: rows.length, items: rows.slice(0, limit).map((r) => ({ kind: 'repo', id: r.repo, title: r.repo, sub: [r.cve, `★${r.stars ?? 0}`, String(r.desc || '').slice(0, 60)].filter(Boolean).join(' · '), ref: `repo:${r.repo}` })) })
  }
  for (const local of ['asset', 'playbook', 'score']) {
    if (!wants(local)) continue
    const rows = safeCall(() => searchLocal(store, engagement, local, q, limit), [])
    out.groups.push({ scope: local, total: rows.length, items: rows.slice(0, limit) })
  }
  /* 四层全 0 时给一句可执行的提示，别让人以为检索坏了。 */
  const countOf = (name) => (out.groups.find((g) => g.scope === name) || {}).total || 0
  if ((countOf('cve') + countOf('template') + countOf('exploit') + countOf('repo')) === 0) {
    out.notes = ['CVE / 模板 / EXP / 仓库 四层为空：本机还没建公开漏洞底库。跑 node scripts/build-cve-db.mjs 生成，或让 redteam_intel_sync 拉一份；poc / 资产 / 战法 / 得分 四条不受影响。']
  }
  out.hits = out.groups.reduce((a, g) => a + g.items.length, 0)
  return out
}

/**
 * 指纹 → CVE → 模板 → POC 的四段映射。
 * 这是「拿到一个 whatweb 指纹之后最想知道的事」：这个组件有什么洞、有没有现成模板、有没有现成 POC。
 * 版本号参与过滤：给了 version 就只留「版本区间包含它」或「没写区间」的 CVE（宁可多给，不静默丢）。
 */
/** 版本号比较：只按数字段比，缺位补 0（9.0 == 9.0.0）。 */
function cmpVersion(a, b) {
  const x = String(a).split('.').map((n) => Number(n) || 0)
  const y = String(b).split('.').map((n) => Number(n) || 0)
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

/* 只认明确的区间词（to / through / – / ~ / 至）。不认裸连字符：
   「1.2.3-2.4」在 CVE 描述里既可能是区间也可能是版本后缀，误判会把对的 CVE 过滤掉。 */
const VERSION_RANGE_RE = /(\d+(?:\.\d+){1,3})\s*(?:to|through|–|—|~|至)\s*(\d+(?:\.\d+){1,3})/gi

/**
 * 这条 CVE 是否可能影响 version。
 * 判定原则是「宁可多留」：没有版本、没有 affected 文本、文本里没写区间，一律算可能受影响；
 * 只有在写明区间且版本明确落在所有区间之外时才排除。
 */
export function cveAffectsVersion(hay, version) {
  const v = String(version || '').trim()
  if (!v) return true
  const text = String(hay || '').trim()
  if (!text) return true
  if (text.includes(v)) return true
  const ranges = [...text.matchAll(VERSION_RANGE_RE)].map((m) => [m[1], m[2]])
  if (ranges.length === 0) return true
  return ranges.some(([lo, hi]) => cmpVersion(v, lo) >= 0 && cmpVersion(v, hi) <= 0)
}

export function kbMap(store, engagement, options = {}) {
  const vendor = String(options.vendor || '').trim()
  const product = String(options.product || '').trim()
  const version = String(options.version || '').trim()
  const keywords = [vendor, product].filter(Boolean).join(' ').trim()
  if (!keywords) return { ok: false, error: '至少给 product（组件名），例如 product=apache:struts2' }
  const root = store.root
  const limit = Math.min(Math.max(Number(options.limit) || 15, 1), 60)
  const cves = safeCall(() => searchCve(root, { q: keywords, limit: 200 }), [])

  const versionOk = (row) => cveAffectsVersion(`${row.affected || ''} ${row.versions || ''} ${row.title || ''}`, version)
  const picked = cves.filter(versionOk).slice(0, limit)
  const cveIds = picked.map((r) => r.cve).filter(Boolean)
  const templates = []
  const pocs = []
  for (const cve of cveIds.slice(0, 12)) {
    const localTpl = safeCall(() => store.searchTemplates({ q: cve, limit: 5 }), [])
    const tpl = localTpl.length > 0 ? localTpl : safeCall(() => searchTemplates(root, { q: cve, limit: 5 }), [])
    for (const t of tpl.slice(0, 3)) templates.push({ cve, name: t.name || t.id, path: t.path, severity: t.severity })
    const p = safeCall(() => store.searchPocs({ cve, limit: 3 }), [])
    for (const row of p.slice(0, 3)) pocs.push({ cve, id: row.id, title: row.title, verified: Boolean(row.verified) })
  }
  return {
    ok: true,
    query: { vendor, product, version, keywords },
    cves: picked.map((r) => ({ cve: r.cve, severity: r.severity, cvss: r.cvss, product: r.product, title: String(r.title || '').slice(0, 120) })),
    templates,
    pocs,
    advice: templates.length > 0
      ? `有 ${templates.length} 个现成 nuclei 模板，先跑覆盖最高的那个，再决定要不要手搓`
      : (cves.length > 0 ? '有 CVE 但没有对应模板：按 CVE 描述手搓验证请求，注意用 OAST 确认' : '库里没有这个组件的记录：走行为指纹 + 默认路径，别停在版本号上'),
  }
}

/** 人读渲染。 */
export function formatKb(result) {
  if (!result || result.ok !== true) return result?.error || '知识库查询失败。'
  if (result.groups === undefined) {
    /* kbMap 的结果 */
    const lines = [`KB 映射 · ${result.query.keywords}${result.query.version ? ' @ ' + result.query.version : ''}`, '']
    lines.push(`CVE ${result.cves.length} 条：`)
    for (const c of result.cves.slice(0, 12)) lines.push(`  · ${c.cve}  [${c.severity || '?'}]  ${String(c.title || '').slice(0, 90)}`)
    if (result.templates.length) {
      lines.push('', `模板 ${result.templates.length} 个：`)
      for (const t of result.templates.slice(0, 10)) lines.push(`  · ${t.cve} → ${t.name}  (${t.path || '-'})`)
    }
    if (result.pocs.length) {
      lines.push('', `POC ${result.pocs.length} 条：`)
      for (const p of result.pocs.slice(0, 10)) lines.push(`  · ${p.cve} → ${p.title}${p.verified ? ' ✓' : ''}`)
    }
    lines.push('', result.advice)
    return lines.join('\n')
  }
  const lines = [`KB 查询「${result.q}」(scope=${result.scope}) · 命中 ${result.hits}${result.truncated ? '（已截断）' : ''}`]
  for (const g of result.groups) {
    lines.push('', `[${g.scope}] ${g.total}${g.source ? ' (' + g.source + ')' : ''}`)
    if (g.items.length === 0) { lines.push('  （无）'); continue }
    for (const it of g.items) lines.push(`  · ${it.title}${it.sub ? '  —  ' + it.sub : ''}`)
  }
  if (Array.isArray(result.notes) && result.notes.length) {
    lines.push('');
    for (const n of result.notes) lines.push('提示：' + n);
  }
  return lines.join('\n')
}
