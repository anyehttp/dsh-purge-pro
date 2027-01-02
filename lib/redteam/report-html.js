import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { planAttack } from './attack-graph.js'

const MAX_SHOTS = 24
const MAX_SHOT_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_SHOT_BYTES = 12 * 1024 * 1024

const esc = (v) => String(v === null || v === undefined ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const clip = (v, n = 400) => {
  const s = String(v === null || v === undefined ? '' : v)
  return s.length > n ? s.slice(0, n) + ' …' : s
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

function safeAll(db, sql, params = []) {
  try { return db.prepare(sql).all(...params) } catch { return [] }
}

function mimeOf(file, declared) {
  if (declared) return String(declared)
  const ext = path.extname(String(file || '')).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.svg') return 'image/svg+xml'
  return 'image/png'
}

function embedShot(row, budget) {
  const file = String(row.file || '')
  if (!file) return null
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > MAX_SHOT_BYTES || budget.left - st.size < 0) return null
    const buf = fs.readFileSync(file)
    budget.left -= buf.length
    return `data:${mimeOf(file, row.mime)};base64,${buf.toString('base64')}`
  } catch { return null }
}

const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
const sevClass = (s) => {
  const k = String(s || 'info').toLowerCase()
  return ['critical', 'high', 'medium', 'low', 'info'].includes(k) ? k : 'info'
}

function section(title, body, note = '') {
  if (!body) return ''
  return `<section><h2>${esc(title)}${note ? `<span class="note">${esc(note)}</span>` : ''}</h2>${body}</section>`
}

function table(headers, rows, empty = '（无）') {
  if (!rows.length) return `<p class="empty">${esc(empty)}</p>`
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join('')
  const body = rows.map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('\n')
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

function timelineOf(items) {
  return items
    .filter((x) => x.at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((x) => {
      const time = String(x.at).replace('T', ' ').slice(0, 19)
      const body = x.html !== undefined ? x.html : esc(x.text)
      return `<li><time>${esc(time)}</time><span class="tag">${esc(x.kind)}</span>${body}</li>`
    })
    .join('\n')
}

const CSS = `
:root{--fg:#1c2024;--muted:#616a75;--line:#d8dee6;--bg:#fff;--soft:#f5f7fa;--accent:#1a5fb4;--bad:#b42318;--warn:#b54708;--ok:#067647}
*{box-sizing:border-box}
body{margin:0;padding:32px 40px 64px;color:var(--fg);background:var(--bg);font:14px/1.65 -apple-system,"Segoe UI",system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
h1{font-size:24px;margin:0 0 4px}
h2{font-size:17px;margin:32px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h2 .note{font-size:12px;font-weight:400;color:var(--muted);margin-left:8px}
h3{font-size:14px;margin:18px 0 6px;color:var(--muted)}
.meta{color:var(--muted);font-size:12px}
.kpis{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 0}
.kpi{min-width:132px;padding:10px 14px;border:1px solid var(--line);border-radius:8px;background:var(--soft)}
.kpi b{display:block;font-size:22px;line-height:1.2}
.kpi span{font-size:12px;color:var(--muted)}
.kpi.bad b{color:var(--bad)}.kpi.warn b{color:var(--warn)}.kpi.ok b{color:var(--ok)}
table{width:100%;border-collapse:collapse;margin:8px 0 4px;font-size:13px}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
th{background:var(--soft);font-weight:600;white-space:nowrap}
td code,pre{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
pre{margin:6px 0;padding:8px 10px;background:var(--soft);border:1px solid var(--line);border-radius:6px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;max-height:260px}
.empty{color:var(--muted)}
.sev{display:inline-block;min-width:62px;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:600;color:#fff;text-align:center}
.sev.critical{background:#7a1f1a}.sev.high{background:#b42318}.sev.medium{background:#b54708}.sev.low{background:#1a5fb4}.sev.info{background:#616a75}
ol.timeline{list-style:none;margin:8px 0;padding:0}
ol.timeline li{padding:6px 0;border-bottom:1px dashed var(--line)}
ol.timeline time{color:var(--muted);font-size:12px;margin-right:10px}
details.replay{margin:2px 0}
details.replay summary{cursor:pointer}
details.replay summary:hover{color:var(--accent)}
details.replay pre{margin-top:4px;max-height:300px}
.tag{display:inline-block;margin-right:8px;padding:0 6px;border:1px solid var(--line);border-radius:4px;font-size:11px;color:var(--muted)}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.shot{border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--soft)}
.shot img{width:100%;height:auto;display:block;border-radius:4px;background:#fff}
.shot .cap{font-size:12px;color:var(--muted);margin-top:6px;word-break:break-all}
.path{border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:8px 0}
.path .hop{font-family:ui-monospace,Consolas,monospace;font-size:12px}
.path .gap{color:var(--bad);font-size:12px}
details summary{cursor:pointer;color:var(--accent);font-size:12px}
footer{margin-top:40px;color:var(--muted);font-size:11px;border-top:1px solid var(--line);padding-top:10px}
@media print{body{padding:12mm}section{break-inside:avoid}h2{break-after:avoid}.shots{grid-template-columns:repeat(2,1fr)}}
`

export function buildHtmlReport(store, engagement, options = {}) {
  const eng = String(engagement ?? '').trim()
  if (!eng) return { ok: false, error: '必须给 engagement（舵标 id）' }
  if (eng === '.' || eng === '..' || eng.includes('/') || eng.includes('\\')) {
    return { ok: false, error: `靶标 id 非法：${eng}` }
  }
  let listed = false
  let meta = null
  try {
    const list = store.listEngagements()
    listed = true
    meta = list.find((e) => String(e.id) === eng) || null
  } catch { listed = false; meta = null }
  if (listed && meta === null) return { ok: false, error: `靶标不存在：${eng}` }
  let db
  try { db = store.db(eng) } catch (error) {
    return { ok: false, error: `打不开舵标库：${error instanceof Error ? error.message : String(error)}` }
  }

  const assets = safeAll(db, 'SELECT * FROM asset ORDER BY COALESCE(ip_int, 0), ip')
  const ports = safeAll(db, 'SELECT * FROM port ORDER BY asset_id, port')
  const vulns = safeAll(db, 'SELECT * FROM vuln ORDER BY id DESC')
  const creds = safeAll(db, 'SELECT * FROM credential ORDER BY id DESC')
  const access = safeAll(db, 'SELECT * FROM access_session ORDER BY id DESC')
  const shells = safeAll(db, 'SELECT * FROM webshell ORDER BY id DESC')
  const tunnels = safeAll(db, 'SELECT * FROM tunnel ORDER BY id DESC')
  const steps = safeAll(db, 'SELECT * FROM attack_step ORDER BY seq, id')
  const evid = safeAll(db, 'SELECT * FROM http_evidence ORDER BY id')
  const shots = safeAll(db, 'SELECT * FROM shot ORDER BY id')
  const hits = safeAll(db, `SELECT h.*, p.code AS point_code, p.name AS point_name,
      COALESCE(h.points, p.points, 0) AS effective_points, COALESCE(h.multiplier, 1) AS effective_mult
    FROM score_hit h LEFT JOIN score_point p ON p.id = h.point_id ORDER BY h.id`)

  const portsByAsset = new Map()
  for (const p of ports) {
    const k = num(p.asset_id)
    if (!portsByAsset.has(k)) portsByAsset.set(k, [])
    portsByAsset.get(k).push(p)
  }
  const vulnCountByAsset = new Map()
  for (const v of vulns) {
    const k = num(v.asset_id)
    vulnCountByAsset.set(k, (vulnCountByAsset.get(k) || 0) + 1)
  }
  const ownedAssets = new Set(access.map((a) => num(a.asset_id)))
  // 总分与 redteam_score_list 同口径：只算 enabled 得分点、已计入（非 self_created / 未被上限裁掉）的命中。
  let score = 0
  try {
    if (typeof store.listScorePoints === 'function') {
      const board = store.listScorePoints(eng, {})
      score = num(board && board.summary ? board.summary.achievedPoints : 0)
    }
  } catch { score = 0 }
  const severityCount = vulns.reduce((m, v) => {
    const k = sevClass(v.severity)
    m[k] = (m[k] || 0) + 1
    return m
  }, {})

  let plan = null
  try { plan = planAttack(store, eng, { limit: 5 }) } catch { plan = null }

  const runs = safeAll(db, `SELECT r.*, p.name AS playbook_name FROM playbook_run r
    LEFT JOIN playbook p ON p.id = r.playbook_id ORDER BY r.id DESC LIMIT 20`)

  const wantShots = options.screenshots !== false
  const budget = {
    left: Math.max(0, Math.min(num(options.maxBytes) || MAX_TOTAL_SHOT_BYTES, MAX_TOTAL_SHOT_BYTES)),
  }
  const rawShots = Number(options.shots)
  const shotCount = options.shots === undefined || options.shots === null || !Number.isFinite(rawShots)
    ? MAX_SHOTS
    : Math.min(Math.max(Math.floor(rawShots), 0), MAX_SHOTS)
  const shotRows = wantShots ? shots.slice(0, shotCount) : []
  const shotUri = new Map()
  const shotBlocks = shotRows.map((s) => {
    const uri = embedShot(s, budget)
    shotUri.set(num(s.id), uri)
    const cap = `${s.label || s.kind || '截图'}${s.target ? ' · ' + s.target : ''}${s.note ? ' · ' + s.note : ''}`
    return uri
      ? `<figure class="shot"><img src="${uri}" alt="${esc(cap)}"><div class="cap">${esc(cap)}</div></figure>`
      : `<figure class="shot"><div class="cap">${esc(cap)}<br>（图片未内嵌：文件缺失或超出体积上限，原件：${esc(s.file)}）</div></figure>`
  })
  const shotHtml = shotBlocks.join('\n')

  const replayOf = (step) => {
    const t = String(step.tool || '').trim()
    const title = `#${step.seq ?? ''} ${step.title || '攻击步骤'}${t ? ' · ' + t : ''}`
    const pre = [step.detail, step.result].filter(Boolean).map((v) => esc(clip(v, 1200))).join('\n\n')
    return `<details class="replay"><summary>${esc(title)}${step.agent ? ` <span class="meta">${esc(step.agent)}</span>` : ''}</summary>${pre ? `<pre>${pre}</pre>` : '<div class="meta">（无详情）</div>'}</details>`
  }
  const httpOf = (e) => {
    const summary = `${esc(e.method || 'GET')} ${esc(e.url || '')}${e.status ? ` → <b>${esc(e.status)}</b>` : ''}`
    const req = e.request ? esc(clip(e.request, 600)) : ''
    const res = e.response ? esc(clip(e.response, 800)) : ''
    return `<details class="replay"><summary>${summary}</summary>${req ? `<pre>${req}</pre>` : ''}${res ? `<pre>${res}</pre>` : ''}${!req && !res ? '<div class="meta">（无报文正文）</div>' : ''}</details>`
  }
  const shotOf = (s) => {
    const uri = shotUri.get(num(s.id))
    const cap = `${s.label || s.kind || '截图'}${s.target ? ' · ' + s.target : ''}`
    return `<details class="replay"><summary>截图 ${esc(cap)}</summary>${uri ? `<img src="${uri}" alt="${esc(cap)}" style="max-width:100%">` : `<div class="meta">原件：${esc(s.file)}</div>`}</details>`
  }

  const timeline = timelineOf([
    ...steps.map((s) => ({ at: s.recorded_at, kind: s.stage || 'attack', html: replayOf(s) })),
    ...evid.map((e) => ({ at: e.captured_at, kind: 'http', html: httpOf(e) })),
    ...shots.map((s) => ({ at: s.captured_at || s.created_at, kind: 'shot', html: shotOf(s) })),
    ...vulns.map((v) => ({ at: v.found_at, kind: 'vuln', text: `${v.title || v.cve || '漏洞'}${v.severity ? ` [${v.severity}]` : ''}${v.target ? ' @ ' + v.target : ''}` })),
    ...access.map((a) => ({ at: a.obtained_at, kind: 'access', text: `${a.host || ''}${a.username ? ' ' + a.username : ''}${a.method ? ' via ' + a.method : ''}` })),
    ...creds.map((c) => ({ at: c.found_at || c.created_at, kind: 'cred', text: `${c.host || ''}${c.username ? ' ' + c.username : ''}${c.secret_type ? ' (' + c.secret_type + ')' : ''}` })),
  ])

  const assetRows = assets.map((a) => {
    const ps = (portsByAsset.get(num(a.id)) || [])
      .map((p) => `${esc(p.proto || 'tcp')}/${esc(p.port)}${p.state === 'open' ? '' : esc(' ' + (p.state || ''))}`)
      .join('<br>')
    const owned = ownedAssets.has(num(a.id))
    return [
      `<code>${esc(a.ip)}</code>${owned ? ' <span class="sev high">已控</span>' : ''}`,
      esc(a.primary_name || ''),
      ps || '—',
      String(vulnCountByAsset.get(num(a.id)) || 0),
      esc(clip(a.test_notes || a.assess_reason || '', 80)),
    ]
  })

  const vulnRows = vulns.map((v) => {
    const ev = evid.filter((e) => num(e.vuln_id) === num(v.id))
    const evHtml = ev.length
      ? `<details><summary>${ev.length} 条 HTTP 证据</summary>${ev.map((e) => `<pre>${esc(e.method || '')} ${esc(e.url || '')} → ${esc(e.status ?? '')}\n${esc(clip(e.request || '', 300))}\n---\n${esc(clip(e.response || '', 400))}</pre>`).join('\n')}</details>`
      : ''
    return [
      `<span class="sev ${sevClass(v.severity)}">${esc(v.severity || 'info')}</span>`,
      esc(v.title || ''),
      esc(v.cve || ''),
      esc(v.target || ''),
      esc(v.status || ''),
      `<code>${esc(clip(v.evidence || '', 120))}</code>${evHtml}`,
    ]
  })

  const credRows = creds.map((c) => [
    esc(c.host || ''), esc(c.username || ''), esc(c.secret_type || ''),
    `<code>${esc(clip(c.secret_value || c.secret_ref || '', 60))}</code>`, esc(c.privilege || ''),
  ])
  const accessRows = access.map((a) => [
    esc(a.host || ''), esc(a.username || ''), esc(a.method || ''), esc(a.privilege || ''), esc(clip(a.note || '', 80)),
  ])
  const shellRows = shells.map((s) => [esc(s.url || ''), esc(s.shell_type || ''), esc(s.pass_key ? '已设' : ''), esc(s.status || '')])
  const tunnelRows = tunnels.map((t) => [esc(t.kind || ''), esc(t.listen || ''), esc(t.entry || ''), esc(t.reach || ''), esc(t.status || '')])

  const pathBlocks = (plan?.paths || []).map((p) => {
    const hops = (p.steps || []).map((s, i) => `<div class="hop">${i + 1}. ${esc(s.ip || s.asset_id)}${s.via ? ' ← ' + esc(s.via) : ''}</div>`).join('')
    return `<div class="path"><b>${esc(p.target_ip || p.target_asset_id)}</b> <span class="tag">${esc(p.target_kind || '')}</span>
      ${p.reachable ? `<span class="tag">${esc(String(p.hops))} 跳</span>` : ''}
      ${hops || '<div class="hop">（没有可用入口）</div>'}
      ${p.gap ? `<div class="gap">卡在：${esc(p.gap)}</div>` : ''}</div>`
  }).join('\n')

  const runRows = runs.map((r) => {
    const done = String(r.notes || '').split('\n').filter((l) => /^#\d+\s+(done|skip)/.test(l.trim())).length
    return [String(r.id), esc(r.playbook_name || r.playbook_id), esc(r.status), `${esc(r.current_seq)}`, `${done}`, esc(clip(String(r.notes || '').split('\n').slice(-3).join(' / '), 160))]
  })

  const hitRows = hits.slice(0, 200).map((h) => [
    `<code>${esc(h.point_code || '')}</code>`, esc(h.point_name || ''), esc(h.asset_ip || h.target || ''),
    String(num(h.effective_points)), String(num(h.effective_mult)), esc(clip(h.note || h.evidence || '', 80)),
  ])

  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const generated = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const title = String(options.title || `${meta?.name || eng} · 红队成果报告`)

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style></head>
<body>
<h1>${esc(title)}</h1>
<div class="meta">舵标 <code>${esc(eng)}</code>${meta?.scope ? ` · 范围 ${esc(meta.scope)}` : ''} · 生成于 ${esc(generated)}</div>
<div class="kpis">
  <div class="kpi"><b>${assets.length}</b><span>资产</span></div>
  <div class="kpi ${ownedAssets.size ? 'ok' : ''}"><b>${ownedAssets.size}</b><span>已控主机</span></div>
  <div class="kpi ${(severityCount.critical || 0) + (severityCount.high || 0) ? 'bad' : ''}"><b>${vulns.length}</b><span>漏洞（严重 ${severityCount.critical || 0} / 高 ${severityCount.high || 0}）</span></div>
  <div class="kpi"><b>${creds.length}</b><span>凭据</span></div>
  <div class="kpi"><b>${access.length}</b><span>会话</span></div>
  <div class="kpi ${score > 0 ? 'ok' : ''}"><b>${score}</b><span>得分</span></div>
</div>

${section('攻击路径', pathBlocks, plan ? `入口 ${plan.summary?.entries ?? 0} · 目标 ${plan.summary?.targets ?? 0}` : '')}
${section('资产', table(['IP', '名称', '端口', '漏洞数', '备注'], assetRows))}
${section('漏洞', table(['等级', '标题', 'CVE', '目标', '状态', '证据'], vulnRows))}
${section('凭据', table(['主机', '账号', '类型', '口令/引用', '权限'], credRows))}
${section('会话', table(['主机', '账号', '方式', '权限', '备注'], accessRows))}
${section('Webshell / 隧道', [shellRows.length ? table(['URL', '类型', '口令', '状态'], shellRows) : '', tunnelRows.length ? table(['类型', '监听', '入口', '可达', '状态'], tunnelRows) : ''].filter(Boolean).join('\n<h3>隧道</h3>\n'))}
${section('战法进度', table(['run', '战法', '状态', '当前步', '已完成', '最近记录'], runRows))}
${section('时间线', timeline ? `<ol class="timeline">${timeline}</ol>` : '')}
${section('得分明细', table(['代码', '得分点', '目标', '分值', '倍率', '备注'], hitRows), `共 ${hits.length} 条`)}
${section('证据截图', shotHtml ? `<div class="shots">${shotHtml}</div>` : '', wantShots ? `${shotRows.length} 张` : '已关闭')}
<footer>dsh-purge-pro 红队成果报告 · 单文件离线版 · 数据来自 ${esc(eng)} 舵标库</footer>
</body></html>`

  return {
    ok: true,
    engagement: eng,
    title,
    generated_at: generated,
    html,
    stats: {
      assets: assets.length,
      owned: ownedAssets.size,
      vulns: vulns.length,
      severity: severityCount,
      credentials: creds.length,
      access: access.length,
      webshells: shells.length,
      tunnels: tunnels.length,
      shots: shotRows.length,
      shots_embedded: shotBlocks.filter((b) => b.includes('data:image')).length,
      score,
      bytes: Buffer.byteLength(html, 'utf8'),
    },
  }
}

/** 报告固定落盘目录：options.reportDir > DSH_PURGE_REPORT_DIR > $DSH_HOME/dsh-purge-pro/reports > ~/.dsh/dsh-purge-pro/reports。 */
const REPORT_DIR_ENV = 'DSH_PURGE_REPORT_DIR'
export function reportRootDir(options = {}) {
  const explicit = typeof options.reportDir === 'string' && options.reportDir.trim() ? options.reportDir.trim() : ''
  const envDir = String(process.env[REPORT_DIR_ENV] || '').trim()
  const dshHome = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh')
  return path.resolve(explicit || envDir || path.join(dshHome, 'dsh-purge-pro', 'reports'))
}

function safeReportFileName(raw) {
  const cleaned = String(raw === undefined || raw === null ? '' : raw)
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+/, '_')
    .trim()
    .slice(0, 100)
  return (cleaned || 'report') + '.html'
}

/** outPath 只接受「报告目录内的文件名」；任何路径分隔符、盘符、.. 段落直接拒绝。 */
export function resolveReportTarget(rootDir, outPath, engagement) {
  const root = path.resolve(rootDir)
  let name = ''
  if (outPath === undefined || outPath === null || String(outPath).trim() === '') {
    name = safeReportFileName(engagement)
  } else {
    const raw = String(outPath).trim()
    if (raw.length > 160) return { ok: false, error: 'out 文件名过长（最多 160 字符）' }
    if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, error: 'out 含控制字符' }
    if (/[\\/]/.test(raw) || path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || raw.startsWith('~')) {
      return { ok: false, error: 'out 只能是报告目录内的文件名：不接受路径分隔符、盘符、绝对路径或 ~' }
    }
    if (raw === '.' || raw === '..' || raw.startsWith('..') || raw.includes('..')) {
      return { ok: false, error: 'out 不能包含 .. 路径片段' }
    }
    name = /\.html$/i.test(raw) ? raw : raw + '.html'
  }
  const target = path.resolve(root, name)
  const rel = path.relative(root, target)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep) || rel.includes('/')) {
    return { ok: false, error: '报告路径越界' }
  }
  return { ok: true, root, name: rel, target }
}

export function writeHtmlReport(store, engagement, outPath, options = {}) {
  const res = buildHtmlReport(store, engagement, options)
  if (!res.ok) return res
  const root = reportRootDir(options)
  const picked = resolveReportTarget(root, outPath, res.engagement)
  if (!picked.ok) return { ...res, ok: false, html: undefined, error: picked.error }
  let tmp = ''
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    const realRoot = fs.realpathSync(root)
    const target = path.join(realRoot, picked.name)
    const rel = path.relative(realRoot, target)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
      return { ...res, ok: false, html: undefined, error: '报告路径越界' }
    }
    try {
      const st = fs.lstatSync(target)
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ...res, ok: false, html: undefined, error: '报告目标不是普通文件（拒绝写入符号链接/目录）' }
      }
    } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e
    }
    // 先写同目录临时文件再原子改名：不跟随目标位置可能被替换成的符号链接，也避免半截文件。
    tmp = path.join(realRoot, `.${picked.name}.${process.pid}.${Date.now().toString(36)}.tmp`)
    fs.writeFileSync(tmp, res.html, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, target)
    tmp = ''
    return { ...res, html: undefined, path: target, dir: realRoot }
  } catch (e) {
    if (tmp) { try { fs.unlinkSync(tmp) } catch { /* 临时文件已不在 */ } }
    return { ...res, ok: false, html: undefined, error: `报告写入失败：${e && e.message ? e.message : String(e)}` }
  }
}