/**
 * 跨舵标资产复用（2.4.0）
 *
 * 场景：一个内网靶标打了两周，攒了 400 个资产；下一个舵标是同一网段的另一条线。
 * 现在只能重新扫一遍 —— 明明库里已经有这些 IP、端口、指纹。
 *
 * 做法：按 (segment_cidr, ip) 去重地把源舵标的资产/端口/服务/指纹/名称抄到目标舵标。
 * 只抄"客观事实"（资产存在、开了什么端口、指纹是什么），**不抄战果**：
 *   · vuln / credential / access_session / webshell / tunnel 一律不带 —— 那是另一个舵标的结论，
 *     带过去会让得分与攻击路径凭空多出来，等于造数据。
 *   · tag 默认不抄，需要时 --with-tags 显式带上。
 *
 * 幂等：同一个 (segment_cidr, ip) 已存在就复用它的 id，不重复插；端口按 (asset_id, proto, port) 去重。
 */
const safeAll = (db, sql, params = []) => { try { return db.prepare(sql).all(...params) } catch { return [] } }

function colsOf(db, table) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name) } catch { return [] }
}

function insertRow(db, table, row) {
  const cols = colsOf(db, table)
  const use = Object.keys(row).filter((k) => k !== 'id' && cols.includes(k))
  if (!use.length) return null
  const sql = `INSERT INTO ${table}(${use.join(',')}) VALUES(${use.map(() => '?').join(',')})`
  const info = db.prepare(sql).run(...use.map((k) => row[k]))
  return Number(info.lastInsertRowid)
}

export function inheritAssets(store, fromEngagement, toEngagement, options = {}) {
  const from = String(fromEngagement ?? '').trim()
  const to = String(toEngagement ?? '').trim()
  if (!from || !to) return { ok: false, error: '必须给 from 和 to 两个舵标 id' }
  if (from === to) return { ok: false, error: 'from 与 to 是同一个舵标，没有可复用的东西' }
  let sdb
  let tdb
  try {
    sdb = store.db(from)
    tdb = store.db(to)
  } catch (error) {
    return { ok: false, error: `打不开舵标库：${error instanceof Error ? error.message : String(error)}` }
  }
  const dryRun = options.dryRun === true
  const withTags = options.withTags === true

  const assets = safeAll(sdb, 'SELECT * FROM asset ORDER BY id')
  if (!assets.length) return { ok: true, from, to, dry_run: dryRun, assets: 0, created: 0, reused: 0, ports: 0, services: 0, fingerprints: 0, names: 0, tags: 0, note: '源舵标没有资产' }

  const idMap = new Map()
  let created = 0
  let reused = 0

  for (const a of assets) {
    const existing = tdb.prepare('SELECT id FROM asset WHERE segment_cidr = ? AND ip = ?').get(a.segment_cidr, a.ip)
    if (existing) {
      idMap.set(Number(a.id), Number(existing.id))
      reused += 1
      continue
    }
    if (dryRun) { created += 1; idMap.set(Number(a.id), -1); continue }
    const newId = insertRow(tdb, 'asset', { ...a, id: undefined })
    if (newId) { idMap.set(Number(a.id), newId); created += 1 }
  }

  const mapOf = (oldId) => idMap.get(Number(oldId)) ?? null

  let portCount = 0
  let serviceCount = 0
  let fpCount = 0
  let nameCount = 0
  let tagCount = 0

  if (!dryRun) {
    /* 端口：按 (asset_id, proto, port) 去重；新插的端口继续带 service */
    const portMap = new Map()
    for (const p of safeAll(sdb, 'SELECT * FROM port ORDER BY asset_id, port')) {
      const aid = mapOf(p.asset_id)
      if (!aid || aid < 0) continue
      const hit = tdb.prepare('SELECT id FROM port WHERE asset_id = ? AND proto = ? AND port = ?').get(aid, p.proto, p.port)
      let pid = hit ? Number(hit.id) : null
      if (!pid) {
        pid = insertRow(tdb, 'port', { ...p, id: undefined, asset_id: aid })
        if (pid) { portCount += 1; portMap.set(Number(p.id), pid) }
      } else {
        portMap.set(Number(p.id), pid)
      }
    }

    for (const s of safeAll(sdb, 'SELECT * FROM service ORDER BY id')) {
      const pid = portMap.get(Number(s.port_id))
      if (!pid) continue
      const dup = tdb.prepare('SELECT id FROM service WHERE port_id = ? AND name = ?').get(pid, s.name)
      if (dup) continue
      if (insertRow(tdb, 'service', { ...s, id: undefined, port_id: pid })) serviceCount += 1
    }

    for (const f of safeAll(sdb, 'SELECT * FROM fingerprint ORDER BY id')) {
      const aid = mapOf(f.asset_id)
      if (!aid || aid < 0) continue
      const pid = f.port_id ? portMap.get(Number(f.port_id)) ?? null : null
      const dup = tdb.prepare(`SELECT id FROM fingerprint WHERE asset_id = ? AND category = ? AND COALESCE(product,'') = COALESCE(?,'') AND COALESCE(version,'') = COALESCE(?,'')`)
        .get(aid, f.category, f.product, f.version)
      if (dup) continue
      if (insertRow(tdb, 'fingerprint', { ...f, id: undefined, asset_id: aid, port_id: pid })) fpCount += 1
    }

    for (const n of safeAll(sdb, 'SELECT * FROM asset_name ORDER BY id')) {
      const aid = mapOf(n.asset_id)
      if (!aid || aid < 0) continue
      const dup = tdb.prepare('SELECT id FROM asset_name WHERE asset_id = ? AND name = ?').get(aid, n.name)
      if (dup) continue
      if (insertRow(tdb, 'asset_name', { ...n, id: undefined, asset_id: aid })) nameCount += 1
    }

    if (withTags) {
      for (const t of safeAll(sdb, `SELECT * FROM tag WHERE entity_kind = 'asset'`)) {
        const aid = mapOf(t.entity_id)
        if (!aid || aid < 0) continue
        try {
          const info = tdb.prepare(`INSERT INTO tag(entity_kind, entity_id, tag, note, created_by, created_at)
            VALUES('asset', ?, ?, ?, ?, ?) ON CONFLICT(entity_kind, entity_id, tag) DO NOTHING`)
            .run(aid, t.tag, t.note ?? null, t.created_by ?? null, t.created_at ?? null)
          if (Number(info.changes) > 0) tagCount += 1
        } catch { /* 老库没有 tag 表就跳过 */ }
      }
    }
  }

  return {
    ok: true,
    from,
    to,
    dry_run: dryRun,
    assets: assets.length,
    created,
    reused,
    ports: portCount,
    services: serviceCount,
    fingerprints: fpCount,
    names: nameCount,
    tags: tagCount,
    note: dryRun ? '演练模式：只统计不写入' : '只复用客观事实（资产/端口/服务/指纹/名称）；漏洞、凭据、会话、webshell、隧道一律不带',
  }
}

export function formatInherit(res) {
  if (!res || res.ok === false) return `复用失败：${res?.error || '未知原因'}`
  const lines = [
    `${res.dry_run ? '（演练）' : ''}把 ${res.from} 的资产复用进 ${res.to}`,
    `资产 ${res.assets} 条 → 新建 ${res.created} · 已存在 ${res.reused}`,
    `端口 +${res.ports} · 服务 +${res.services} · 指纹 +${res.fingerprints} · 名称 +${res.names}${res.tags ? ` · 标签 +${res.tags}` : ''}`,
    res.note,
  ]
  return lines.join('\n')
}