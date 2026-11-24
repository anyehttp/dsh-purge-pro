/**
 * 舵标统计（2.4.0）
 *
 * 目的不是"再做一个仪表盘"，而是回答模型每轮都要问的三个问题：
 *   1) 这台靶子上哪些工具真的出过东西（用了 30 次 asset_add 但 0 次 access_add，说明卡在打点）；
 *   2) 哪一步反复失败（attack_step.result 里有失败标记，或 playbook notes 里出现 failed）；
 *   3) 时间花在哪（按天的战果密度，判断是不是在原地打转）。
 *
 * 全部从库里算，不新增采集；缺表返回 0 而不是抛错。
 */
import { listActiveRuns } from './playbook.js'

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const safeAll = (db, sql, params = []) => { try { return db.prepare(sql).all(...params) } catch { return [] } }

const FAIL_HINT = /(^|[^a-z])(fail|error|denied|refused|timeout|not found|no such|unreachable)([^a-z]|$)/i

/* 工具名归一：模型有时把整条命令行塞进 tool 字段（"python runs/phase3.py / phase4.py …"），
   原样统计会变成几十条只出现过一次的"工具"，看不出规律。超过 48 字符就只取首个词。 */
const toolName = (raw) => {
  const t = String(raw || '').trim()
  if (!t) return 'unknown'
  if (t.length <= 48) return t
  return t.split(/\s+/)[0].slice(0, 48)
}

export function engagementStats(store, engagement, options = {}) {
  const eng = String(engagement ?? '').trim()
  if (!eng) return { ok: false, error: '必须给 engagement（舵标 id）' }
  let db
  try { db = store.db(eng) } catch (error) {
    return { ok: false, error: `打不开舵标库：${error instanceof Error ? error.message : String(error)}` }
  }
  const limit = Math.min(num(options.limit) || 40, 500)

  const steps = safeAll(db, 'SELECT * FROM attack_step ORDER BY seq, id')
  const vulns = safeAll(db, 'SELECT * FROM vuln')
  const access = safeAll(db, 'SELECT * FROM access_session')
  const creds = safeAll(db, 'SELECT * FROM credential')
  const assets = safeAll(db, 'SELECT * FROM asset')

  /* 工具维度：次数 / 失败次数 / 首次与最近使用 */
  const tools = new Map()
  const bump = (name) => {
    const k = toolName(name)
    if (!tools.has(k)) tools.set(k, { tool: k, calls: 0, fails: 0, first: '', last: '' })
    return tools.get(k)
  }
  for (const s of steps) {
    const t = bump(s.tool)
    t.calls += 1
    const at = String(s.recorded_at || '')
    if (at) {
      if (!t.first || at < t.first) t.first = at
      if (!t.last || at > t.last) t.last = at
    }
    if (FAIL_HINT.test(String(s.result || ''))) t.fails += 1
  }
  const toolRows = [...tools.values()]
    .map((t) => ({ ...t, success: t.calls - t.fails, rate: t.calls ? Number(((t.calls - t.fails) / t.calls).toFixed(3)) : 0 }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, limit)

  /* 战法维度：完成度（表在知识库 kb，不在舵标库） */
  const kb = (() => { try { return store.kb() } catch { return null } })()
  const runs = kb ? safeAll(kb, `SELECT r.*, p.name AS playbook_name,
      (SELECT COUNT(*) FROM playbook_step s WHERE s.playbook_id = r.playbook_id) AS total_steps
    FROM playbook_run r LEFT JOIN playbook p ON p.id = r.playbook_id
    WHERE r.engagement = ? ORDER BY r.id DESC LIMIT ?`, [eng, limit]) : []
  const runRows = runs.map((r) => {
    const lines = String(r.notes || '').split('\n').map((l) => l.trim()).filter(Boolean)
    const done = lines.filter((l) => /^#\d+\s+(done|skip)/.test(l)).length
    const failed = lines.filter((l) => /^#\d+\s+(failed|blocked)/.test(l)).length
    const total = num(r.total_steps)
    return {
      run_id: r.id,
      playbook_id: r.playbook_id,
      playbook_name: r.playbook_name || r.playbook_id,
      status: r.status,
      current_seq: num(r.current_seq),
      total_steps: total,
      done,
      failed,
      progress: total ? Number((done / total).toFixed(3)) : 0,
    }
  })

  /* 时间维度：按天统计攻击链步数 */
  const byDay = new Map()
  for (const s of steps) {
    const day = String(s.recorded_at || '').slice(0, 10)
    if (!day) continue
    byDay.set(day, (byDay.get(day) || 0) + 1)
  }
  const days = [...byDay.entries()].map(([day, count]) => ({ day, steps: count })).sort((a, b) => a.day.localeCompare(b.day))

  return {
    ok: true,
    engagement: eng,
    totals: {
      assets: assets.length,
      owned: new Set(access.map((a) => num(a.asset_id))).size,
      vulns: vulns.length,
      credentials: creds.length,
      access: access.length,
      attack_steps: steps.length,
      active_runs: kb ? listActiveRuns(kb, eng, limit).length : 0,
    },
    tools: toolRows,
    runs: runRows,
    days,
  }
}

/** skill 级视图：把工具名按 `skills/redteam/*.md` 的名字粗映射，给"该补哪个 skill"用。 */
const SKILL_HINTS = [
  [/asset_|port_|service_|fingerprint_|subdomain|domain_/, 'passive-recon / asset-deep-scan / recon-pipeline'],
  [/nuclei|vuln_|exploit|unauth/, 'nuclei-scan / unauth-exploit'],
  [/credential_|brute|spray|hash/, 'credential-attack'],
  [/webshell|shell_|tunnel|pivot|proxy/, 'webshell-toolkit / tunnel'],
  [/ad_|domain_controller|kerberos|ldap/, 'ad-attack'],
  [/cloud|k8s|container/, 'cloud-k8s'],
  [/report|score|shot|evidence/, 'score-coverage'],
]

export function skillHints(stats) {
  const used = new Set((stats.tools || []).filter((t) => t.calls > 0).map((t) => t.tool))
  const covered = SKILL_HINTS.filter(([re]) => [...used].some((t) => re.test(t))).map(([, name]) => name)
  const missing = SKILL_HINTS.filter(([re]) => ![...used].some((t) => re.test(t))).map(([, name]) => name)
  return { covered, missing }
}

/** 失败率高的工具 → 下一步建议。只基于已记录的 attack_step，不编造。 */
export function toolRecommendations(stats) {
  const rows = (stats.tools || []).filter((t) => t.fails > 0 && t.calls >= 1)
  const recs = rows
    .map((t) => {
      const rate = t.calls ? (t.calls - t.fails) / t.calls : 0
      const skill = (SKILL_HINTS.find(([re]) => re.test(t.tool)) || [null, ''])[1]
      let advice
      if (rate < 0.5 && t.calls >= 2) advice = '换工具或换参数：连续失败，别再用同一招，对照 ' + (skill || 'skills/redteam/') + ' 找替代路线'
      else if (t.fails >= 2) advice = '改参数重试：失败 ' + t.fails + ' 次但整体成功率尚可，检查目标/凭据/路径参数'
      else advice = '偶发失败：先确认失败原因（权限/超时/目标不存在）再重试，别盲目重复'
      return { tool: t.tool, calls: t.calls, fails: t.fails, rate: Number(rate.toFixed(3)), advice, skill }
    })
    .sort((a, b) => b.fails - a.fails || a.rate - b.rate)
  return recs
}

export function formatStats(stats) {
  if (!stats || stats.ok === false) return `统计失败：${stats?.error || '未知原因'}`
  const t = stats.totals || {}
  const lines = [
    `舵标 ${stats.engagement} 统计`,
    `资产 ${t.assets} · 已控 ${t.owned} · 漏洞 ${t.vulns} · 凭据 ${t.credentials} · 会话 ${t.access} · 攻击链步 ${t.attack_steps} · 在跑战法 ${t.active_runs}`,
    '',
    '工具使用（次数 / 失败 / 成功率）：',
  ]
  if (!stats.tools.length) lines.push('  （还没有工具记录 —— attack_step 是空的）')
  for (const row of stats.tools.slice(0, 20)) {
    lines.push(`  ${row.tool.padEnd(30)} ${String(row.calls).padStart(4)} / ${String(row.fails).padStart(3)} / ${(row.rate * 100).toFixed(0)}%`)
  }
  const recs = toolRecommendations(stats)
  if (recs.length) {
    lines.push('', '失败率高的工具（该换招了）：')
    for (const r of recs.slice(0, 8)) {
      lines.push(`  ✗ ${r.tool} ${r.fails}/${r.calls} 次失败 · ${r.advice}`)
    }
  }
  if (stats.runs.length) {
    lines.push('', '战法进度：')
    for (const r of stats.runs.slice(0, 12)) {
      lines.push(`  #${r.run_id} ${r.playbook_name} [${r.status}] ${r.done}/${r.total_steps || '?'} 步  当前第 ${r.current_seq} 步`)
    }
  }
  if (stats.days.length) {
    lines.push('', '按天攻击链步数：')
    for (const d of stats.days.slice(-10)) lines.push(`  ${d.day}  ${'█'.repeat(Math.min(d.steps, 40))} ${d.steps}`)
  }
  const hints = skillHints(stats)
  if (hints.missing.length) lines.push('', '还没动过的方向（对照 skills/redteam/）：', '  ' + hints.missing.join(' · '))
  return lines.join('\n')
}