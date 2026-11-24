/**
 * 攻击路径图谱：把资产库里已有的 29 张表当成一张有向图，回答三个问题——
 *   ① 从我现在踩住的点，到「域控 / 核心库 / 运维跳板」最快要几跳？
 *   ② 这条路缺哪一环（没路由 / 没洞 / 有洞没打 / 有凭据没登）？
 *   ③ 下一步最值得做的一件事是什么？
 *
 * 为什么不用新的图数据库：数据本来就都在 assets.db 里，asset / edge / vuln / credential /
 * access_session / tag 六个表 JOIN 出来的信息量已经够算最短路；再引一个图引擎只会让部署变重。
 *
 * 与 store.attackGraph() 的分工：那边只负责「把节点和边吐出来给面板画图」，
 * 这边负责「算路 + 找缺口 + 排序下一步」。面板要画图仍然走 attackGraph()。
 */

function nowIso() {
  const d = new Date()
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const abs = Math.abs(off)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/** 资产按同 C 段互通的假设建边：同段主机在绝大多数内网里是二层可达的。 */
function segmentOf(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim())
  if (!m) return null
  return `${m[1]}.${m[2]}.${m[3]}.0/24`
}

/** 把「目标」判定词集中在一处，改判定只需要改这里。 */
const TARGET_TAG_PATTERNS = [
  [/domain[-_ ]?controller|^dc$|^ad$|域控/i, 'domain-controller', 5],
  [/core[-_ ]?db|核心库|主库|生产库|database|^db$/i, 'core-database', 4],
  [/jump|bastion|跳板|运维|ops/i, 'jump-host', 3],
  [/k8s|kubernetes|master|control-plane/i, 'k8s-control', 3],
]

function classifyTarget(tag, name) {
  const hay = `${tag || ''} ${name || ''}`
  for (const [re, kind, weight] of TARGET_TAG_PATTERNS) {
    if (re.test(hay)) return { kind, weight }
  }
  return null
}

/**
 * 构图。
 * 返回 { nodes:Map, adj:Map, assets:Map, entry:[], targets:[] }，内部用，不直接给模型。
 */
function buildGraph(store, engagement) {
  const db = store.db(engagement)
  const base = store.attackGraph(engagement)
  const assets = new Map()
  for (const row of db.prepare('SELECT id, ip, segment_cidr, state, primary_name, priority, potential, test_status FROM asset').all()) {
    assets.set(Number(row.id), { ...row, id: Number(row.id), ports: [], services: [], fingerprints: [], vulns: {}, creds: [], owned: false, tags: [] })
  }
  for (const row of db.prepare('SELECT asset_id, port, proto, state, banner, title FROM port').all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) a.ports.push({ port: Number(row.port), proto: row.proto, state: row.state, banner: row.banner, title: row.title })
  }
  for (const row of db.prepare(`SELECT p.asset_id AS asset_id, s.name AS name, s.product AS product, s.version AS version
      FROM service s JOIN port p ON p.id = s.port_id`).all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) a.services.push({ name: row.name, product: row.product, version: row.version })
  }
  for (const row of db.prepare('SELECT asset_id, category, vendor, product, version FROM fingerprint').all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) a.fingerprints.push({ category: row.category, vendor: row.vendor, product: row.product, version: row.version })
  }
  for (const row of db.prepare(`SELECT asset_id, severity, status, COUNT(*) AS n FROM vuln
      WHERE asset_id IS NOT NULL GROUP BY asset_id, severity, status`).all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) {
      a.vulns[row.severity || 'unknown'] = (a.vulns[row.severity || 'unknown'] || 0) + Number(row.n)
      if (row.status === 'exploited' || row.status === 'confirmed') a.vulns._confirmed = (a.vulns._confirmed || 0) + Number(row.n)
      if (row.status === 'exploited') a.vulns._exploited = (a.vulns._exploited || 0) + Number(row.n)
    }
  }
  for (const row of db.prepare('SELECT asset_id, host, username, privilege FROM credential').all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) a.creds.push({ host: row.host, username: row.username, privilege: row.privilege })
  }
  for (const row of db.prepare('SELECT DISTINCT asset_id FROM access_session WHERE asset_id IS NOT NULL').all()) {
    const a = assets.get(Number(row.asset_id))
    if (a) a.owned = true
  }
  for (const row of db.prepare('SELECT entity_kind, entity_id, tag FROM tag').all()) {
    if (String(row.entity_kind) !== 'asset') continue
    const a = assets.get(Number(row.entity_id))
    if (a) a.tags.push(String(row.tag))
  }

  /* 邻接：①edge 表里 asset→asset 的显式边；②同 C 段自动互通的隐式边。 */
  const adj = new Map()
  const addEdge = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set())
    if (!adj.has(b)) adj.set(b, new Set())
    adj.get(a).add(b)
    adj.get(b).add(a)
  }
  /* edge 表里的 asset→asset 显式边（can_reach / tunnel / 手工连线）。
     store.graph() 只画 seg/port/domain 三种边，不读这张表——不自己读一次，
     「建了边但路径算不出来」就会变成一个很难查的假 no-route（审计 B10）。 */
  for (const row of db.prepare("SELECT src_id, dst_id FROM edge WHERE src_kind = 'asset' AND dst_kind = 'asset'").all()) {
    const a = Number(row.src_id)
    const b = Number(row.dst_id)
    if (a !== b && assets.has(a) && assets.has(b)) addEdge(a, b)
  }
  for (const e of base.edges || []) {
    const src = String(e.source || '')
    const dst = String(e.target || '')
    if (!src.startsWith('asset:') || !dst.startsWith('asset:')) continue
    const a = Number(src.slice(6))
    const b = Number(dst.slice(6))
    if (a !== b && assets.has(a) && assets.has(b)) addEdge(a, b)
  }
  const bySegment = new Map()
  for (const a of assets.values()) {
    const seg = a.segment_cidr || segmentOf(a.ip)
    if (!seg) continue
    if (!bySegment.has(seg)) bySegment.set(seg, [])
    bySegment.get(seg).push(a.id)
  }
  for (const ids of bySegment.values()) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) addEdge(ids[i], ids[j])
    }
  }

  /* 入口：已控主机；若一台没控住，退化成「有 open 端口的外网资产」。 */
  const entry = []
  for (const a of assets.values()) {
    if (a.owned) entry.push({ id: a.id, reason: 'owned' })
  }
  if (entry.length === 0) {
    for (const a of assets.values()) {
      if (a.ports.some((p) => String(p.state || 'open') === 'open')) entry.push({ id: a.id, reason: 'exposed' })
    }
  }

  /* 目标：显式指定 > 标签/名称命中 > 有 admin 凭据的主机。 */
  const targets = []
  for (const a of assets.values()) {
    const tagHit = classifyTarget(a.tags.join(' '), `${a.primary_name || ''}`)
    if (tagHit) targets.push({ id: a.id, kind: tagHit.kind, weight: tagHit.weight, why: `tag/name → ${tagHit.kind}` })
    else if (a.creds.some((c) => /admin|root|domain|da\b/i.test(String(c.privilege || '')))) {
      targets.push({ id: a.id, kind: 'privileged-host', weight: 2, why: '已有高权凭据' })
    }
    /* 有已确认漏洞的主机也自动算目标：它本身就是「下一步该打谁」的答案。
       少了这一条时，库里明明记着一个 critical 洞，图谱却回「没有目标」，非常反直觉。 */
    else if (Number(a.vulns._confirmed || 0) > 0) {
      targets.push({ id: a.id, kind: 'confirmed-vuln', weight: 2, why: '已确认漏洞待利用' })
    }
  }
  return { assets, adj, entry, targets, base }
}

/** 单源 BFS，返回 parent 链（只走资产节点）。 */
function bfs(adj, starts) {
  const parent = new Map()
  const dist = new Map()
  const queue = []
  for (const s of starts) {
    if (!adj.has(s) && !dist.has(s)) { dist.set(s, 0); parent.set(s, null); queue.push(s); continue }
    dist.set(s, 0)
    parent.set(s, null)
    queue.push(s)
  }
  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head]
    const nexts = adj.get(cur)
    if (!nexts) continue
    for (const nx of nexts) {
      if (dist.has(nx)) continue
      dist.set(nx, dist.get(cur) + 1)
      parent.set(nx, cur)
      queue.push(nx)
    }
  }
  return { dist, parent }
}

function pathTo(parent, node) {
  const out = []
  let cur = node
  while (cur !== null && cur !== undefined) {
    out.push(cur)
    cur = parent.get(cur)
  }
  return out.reverse()
}

/** 某一跳的「能不能过」判定 + 缺什么。 */
function hopAssessment(asset) {
  if (!asset) return { passable: false, blockers: ['missing-asset'] }
  if (asset.owned) return { passable: true, blockers: [] }
  const blockers = []
  const hasConfirmed = Number(asset.vulns._confirmed || 0) > 0
  const hasExploited = Number(asset.vulns._exploited || 0) > 0
  const hasCred = asset.creds.length > 0
  if (hasExploited) return { passable: true, blockers: [] }
  if (hasConfirmed && hasCred) return { passable: true, blockers: [], note: '洞与凭据都在，只差执行' }
  if (hasConfirmed) blockers.push('confirmed-vuln-needs-exploit')
  else if (asset.vulns && Object.keys(asset.vulns).length > 0) blockers.push('only-unconfirmed-vuln')
  if (hasCred) blockers.push('credential-needs-login')
  if (!hasConfirmed && !hasCred) blockers.push('no-known-way-in')
  return { passable: false, blockers }
}

/**
 * 主入口：算路 + 缺口 + 下一步。
 * options: { targets:[assetId], maxHops=6, limit=5 }
 */
export function planAttack(store, engagement, options = {}) {
  const g = buildGraph(store, engagement)
  const maxHops = Math.max(1, Math.min(Number(options.maxHops) || 6, 12))
  const limit = Math.max(1, Math.min(Number(options.limit) || 5, 20))

  const explicit = Array.isArray(options.targets) ? options.targets.map((x) => Number(x)).filter((n) => Number.isFinite(n)) : []
  let targets = g.targets
  if (explicit.length > 0) {
    targets = explicit.map((id) => ({ id, kind: 'explicit', weight: 9, why: '调用方指定' }))
  }
  const startIds = g.entry.map((e) => e.id)
  const { dist, parent } = bfs(g.adj, startIds)

  const paths = []
  for (const t of targets) {
    const reachable = dist.has(t.id)
    const hops = reachable ? pathTo(parent, t.id) : null
    const length = reachable ? hops.length - 1 : null
    const steps = (hops || []).map((id, i) => {
      const a = g.assets.get(id)
      const assess = hopAssessment(a)
      return {
        index: i,
        asset_id: id,
        ip: a?.ip ?? null,
        name: a?.primary_name ?? null,
        owned: Boolean(a?.owned),
        ports: (a?.ports || []).map((p) => p.port),
        services: [...new Set((a?.services || []).map((s) => s.name).filter(Boolean))],
        vulns: a?.vulns || {},
        credential_count: a?.creds?.length ?? 0,
        passable: assess.passable,
        blockers: assess.blockers,
        note: assess.note ?? null,
      }
    })
    /* 缺口：整条路上第一个过不去的跳，就是「当前该补的环」。 */
    const firstBlocker = steps.find((s) => !s.passable) || null
    const gap = reachable
      ? (firstBlocker ? {
        kind: firstBlocker.blockers[0],
        at_asset_id: firstBlocker.asset_id,
        at_ip: firstBlocker.ip,
        reason: describeBlocker(firstBlocker.blockers[0]),
        action: actionFor(firstBlocker),
      } : null)
      : {
        kind: 'no-route',
        at_asset_id: t.id,
        at_ip: g.assets.get(t.id)?.ip ?? null,
        reason: '当前入口与该目标之间没有已知可达路径（既无显式边，也不同段）',
        action: `建隧道或补扫描：先 redteam_tunnel_list 看有没有可用通道，没有就 redteam_asset_add 把这台补进库并做 redteam_pivot_probe`,
      }
    paths.push({
      target_asset_id: t.id,
      target_ip: g.assets.get(t.id)?.ip ?? null,
      target_kind: t.kind,
      target_weight: t.weight,
      target_why: t.why,
      reachable,
      hops: length,
      too_long: length !== null && length > maxHops,
      steps,
      gap,
    })
  }

  paths.sort((a, b) => {
    if (a.reachable !== b.reachable) return a.reachable ? -1 : 1
    const ah = a.hops ?? 99
    const bh = b.hops ?? 99
    if (ah !== bh) return ah - bh
    return b.target_weight - a.target_weight
  })

  /* 下一步：优先「能立刻推进的跳」，其次「补缺口」，最后「扩测绘」。 */
  const next = []
  for (const p of paths.slice(0, limit)) {
    if (p.reachable && p.gap === null) {
      next.push({
        priority: 'P0',
        target: p.target_ip,
        action: `路径已通（${p.hops} 跳）：按跳序打过去，第一跳先 redteam_access_add 确认会话，再逐跳 redteam_vuln_add / redteam_credential_add 记账`,
        tool: 'redteam_chain_add',
      })
      continue
    }
    if (p.gap) {
      next.push({
        priority: p.reachable ? 'P0' : 'P1',
        target: p.target_ip,
        action: p.gap.action,
        tool: toolForGap(p.gap.kind),
        reason: p.gap.reason,
      })
    }
  }
  if (next.length === 0) {
    next.push({
      priority: 'P2',
      target: null,
      action: g.entry.length === 0
        ? '库里还没有任何入口资产：先跑 external-recon 战法把外网测绘做起来'
        : '没有识别出目标：给资产打 tag（domain-controller / core-database / jump-host）后再算一次',
      tool: g.entry.length === 0 ? 'redteam_playbook_run' : 'redteam_asset_query',
    })
  }

  return {
    ok: true,
    generated_at: nowIso(),
    engagement: String(engagement),
    summary: {
      assets: g.assets.size,
      entries: g.entry.length,
      targets: targets.length,
      reachable_targets: paths.filter((p) => p.reachable).length,
      blocked_targets: paths.filter((p) => p.reachable && p.gap).length,
      unreachable_targets: paths.filter((p) => !p.reachable).length,
    },
    paths: paths.slice(0, limit),
    next: next.slice(0, limit),
  }
}

function describeBlocker(kind) {
  switch (kind) {
    case 'confirmed-vuln-needs-exploit': return '这一跳有已确认漏洞但没打'
    case 'only-unconfirmed-vuln': return '这一跳只有未验证的漏洞记录'
    case 'credential-needs-login': return '这一跳有凭据但没做过登录验证（凭据不算账号）'
    case 'no-known-way-in': return '这一跳没有已知漏洞也没有凭据'
    case 'no-route': return '没有可达路径'
    default: return '未知缺口'
  }
}

function actionFor(step) {
  switch (step.blockers[0]) {
    case 'confirmed-vuln-needs-exploit':
      return `对 ${step.ip} 的已确认漏洞做利用，成功后 redteam_webshell_add 或 redteam_access_add 记账`
    case 'only-unconfirmed-vuln':
      return `先验证 ${step.ip} 上未确认的漏洞（redteam_vuln_update status=confirmed），再谈利用`
    case 'credential-needs-login':
      return `用已有凭据真的登一次 ${step.ip}（ssh/smb/db），redteam_access_add 记下 method 与 privilege`
    case 'no-known-way-in':
      return `${step.ip} 没有已知突破口：跑一次定向扫描（前 2000 端口 + Web 指纹 + nuclei 高危模板），结果 redteam_vuln_add`
    default:
      return `补一条到 ${step.ip} 的可达性证据`
  }
}

function toolForGap(kind) {
  switch (kind) {
    case 'confirmed-vuln-needs-exploit': return 'redteam_vuln_add'
    case 'only-unconfirmed-vuln': return 'redteam_vuln_update'
    case 'credential-needs-login': return 'redteam_access_add'
    case 'no-known-way-in': return 'redteam_asset_test'
    case 'no-route': return 'redteam_pivot_probe'
    default: return 'redteam_asset_query'
  }
}

/** 人读渲染。 */
export function formatPlan(plan) {
  if (!plan || plan.ok !== true) return '攻击路径规划失败。'
  const s = plan.summary
  const lines = [
    `攻击路径图谱 · ${plan.generated_at}`,
    `资产 ${s.assets} · 入口 ${s.entries} · 目标 ${s.targets} · 可达 ${s.reachable_targets} · 卡住 ${s.blocked_targets} · 不通 ${s.unreachable_targets}`,
    '',
  ]
  if (!plan.paths.length) lines.push('没有识别出目标。给资产打 tag（domain-controller / core-database / jump-host）或显式传 targets。', '')
  for (const p of plan.paths) {
    const head = p.reachable ? `${p.hops} 跳${p.gap ? '（有缺口）' : '（已通）'}` : '不可达'
    lines.push(`${p.target_ip ?? '(空)'}  ${p.target_kind} · ${head} · ${p.target_why}`)
    for (const st of p.steps) {
      const mark = st.passable ? '✓' : '✗'
      const bits = []
      if (st.ports.length) bits.push(`端口 ${st.ports.slice(0, 8).join('/')}`)
      if (st.services.length) bits.push(st.services.slice(0, 4).join('/'))
      if (st.credential_count) bits.push(`凭据 ${st.credential_count}`)
      if (st.vulns._confirmed) bits.push(`确认洞 ${st.vulns._confirmed}`)
      lines.push(`  ${mark} [${st.index}] ${st.ip}${st.name ? ' (' + st.name + ')' : ''}${bits.length ? '  ' + bits.join(' · ') : ''}`)
      if (!st.passable) lines.push(`      卡在：${st.blockers.join(', ')}`)
    }
    if (p.gap) lines.push(`  缺口：${p.gap.reason}`)
    lines.push('')
  }
  if (plan.next.length) {
    lines.push('下一步：')
    for (const n of plan.next) lines.push(`  [${n.priority}] ${n.target || '(全局)'}  ${n.action}`)
  }
  return lines.join('\n')
}
