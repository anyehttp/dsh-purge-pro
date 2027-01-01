import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ARG = process.argv[2] ? path.resolve(process.argv[2]) : ''
const P = ARG && fs.existsSync(path.join(ARG, 'lib')) ? ARG : path.resolve(HERE, '..')
const imp = (rel) => import(pathToFileURL(path.join(P, rel)).href)

const playbook = await imp('lib/redteam/playbook.js')
const graph = await imp('lib/redteam/attack-graph.js')
const kb = await imp('lib/redteam/kb.js')
const core = await imp('lib/core.js')
const storeMod = await imp('lib/redteam/store-core.js')

let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fails.push(name); console.log(`  ✗ ${name}${detail ? '  ::  ' + detail : ''}`) }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'audit230-root-'))
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'audit230-home-'))

console.log('\n[A] playbook')
const dbA = new DatabaseSync(':memory:')
const s1 = playbook.seedPlaybooks(dbA)
const s2 = playbook.seedPlaybooks(dbA)
check('A1 seed 幂等（8 条 / 35 步）', s1.seeded === 8 && s2.seeded === 8 && s1.steps === 35 && s2.steps === 35, JSON.stringify({ s1, s2 }))
check('A2 list 默认 8 条', playbook.listPlaybooks(dbA, {}).length === 8)
check('A3 get 未知战法返回 null', playbook.getPlaybook(dbA, 'nope') === null)

const run1 = playbook.startPlaybookRun(dbA, 'eng-a', 'web-entry', { notes: '开始' })
check('A4 start 成功', run1.ok === true && run1.total === 5, JSON.stringify(run1).slice(0, 120))
const runBad = playbook.startPlaybookRun(dbA, 'eng-a', 'nope')
check('A5 start 未知战法 ok=false', runBad.ok === false)
const runEmpty = playbook.startPlaybookRun(dbA, '', 'web-entry')
check('A6 start 空 engagement 应拒绝', runEmpty.ok === false, `实际 ok=${runEmpty.ok} run_id=${runEmpty.run_id}`)

const advBad = playbook.advancePlaybookRun(dbA, run1.run_id, { status: 'weird' })
check('A7 advance 非法 status ok=false', advBad.ok === false)
const advUnknown = playbook.advancePlaybookRun(dbA, 999999, {})
check('A8 advance 未知 run ok=false', advUnknown.ok === false)

let cur = run1
let guard = 0
while (!cur.finished && guard < 10) { cur = playbook.advancePlaybookRun(dbA, run1.run_id, { status: 'done' }); guard += 1 }
check('A9 5 步后 finished', cur.ok === true && cur.finished === true && cur.remaining === 0, JSON.stringify(cur).slice(0, 160))
const advAgain = playbook.advancePlaybookRun(dbA, run1.run_id, { status: 'done' })
check('A10 已结束的 run 再 advance 应拒绝', advAgain.ok === false, `实际 ok=${advAgain.ok} current=${JSON.stringify(advAgain.current)}`)

const blockedRun = playbook.startPlaybookRun(dbA, 'eng-a', 'external-recon')
const advBlocked = playbook.advancePlaybookRun(dbA, blockedRun.run_id, { status: 'blocked' })
check('A11 blocked 立即结束且 remaining=0', advBlocked.ok === true && advBlocked.finished === true && advBlocked.remaining === 0)

const runB = playbook.startPlaybookRun(dbA, 'eng-b', 'web-entry')
const activeA = playbook.listActiveRuns(dbA, 'eng-a', 20)
const activeB = playbook.listActiveRuns(dbA, 'eng-b', 20)
check('A12 active 按 engagement 隔离', activeA.every((r) => r.engagement === 'eng-a') && activeB.every((r) => r.engagement === 'eng-b'), JSON.stringify({ a: activeA.length, b: activeB.length }))
check('A13 空 facts 匹配不炸且 ratio 全 0', playbook.matchPlaybooks(dbA, {}).every((r) => r.ratio === 0))
const matched = playbook.matchPlaybooks(dbA, { text: 'nginx 80 443' })
check('A14 text 里含服务名能命中文档权重', matched[0].score > 0, JSON.stringify(matched.slice(0, 2)))
check('A15 runState 能读回 done 序列', (() => { const st = playbook.playbookRunState(dbA, run1.run_id); return Boolean(st) && st.run.status === 'finished' && Array.isArray(st.steps) && st.steps.filter((x) => x.done).length >= 4 })(), JSON.stringify(playbook.playbookRunState(dbA, run1.run_id)).slice(0, 220))

console.log('\n[B] attack-graph')
const store = new storeMod.RedteamStore(tmpRoot)
const eng = store.openEngagement('audit', [])
const dbB = store.db(eng.id)
const insAsset = dbB.prepare('INSERT INTO asset(segment_cidr, ip, ip_int, state, primary_name) VALUES(?,?,?,?,?)')
const mk = (cidr, ip, name, state = 'open') => {
  const ipInt = ip.split('.').reduce((a, x) => a * 256 + Number(x), 0)
  return Number(insAsset.run(cidr, ip, ipInt, state, name).lastInsertRowid)
}
const empty = graph.planAttack(store, eng.id, {})
check('B1 空库 planAttack 不炸且 summary 全 0', empty.ok !== false && empty.summary.assets === 0 && Array.isArray(empty.paths), JSON.stringify(empty.summary))
check('B2 空库 paths 为空 / next 为空', empty.paths.length === 0 && Array.isArray(empty.next))

const a1 = mk('10.0.0.0/24', '10.0.0.5', 'entry-a')
const a2 = mk('10.0.0.0/24', '10.0.0.9', 'dc01', 'open')
const a3 = mk('10.9.9.0/24', '10.9.9.7', 'core-db')
dbB.prepare('INSERT INTO access_session(asset_id, host, username, method, privilege) VALUES(?,?,?,?,?)').run(a1, '10.0.0.5', 'www', 'webshell', 'user')
dbB.prepare('INSERT INTO tag(entity_kind, entity_id, tag) VALUES(?,?,?)').run('asset', a2, 'domain-controller')
dbB.prepare('INSERT INTO tag(entity_kind, entity_id, tag) VALUES(?,?,?)').run('asset', a3, 'core-database')

const p1 = graph.planAttack(store, eng.id, {})
check('B3 入口=已控资产，同段目标 1 跳可达', p1.summary.entries === 1 && p1.paths.some((p) => p.target_asset_id === a2 && p.reachable === true && p.hops === 1), JSON.stringify(p1.paths.map((p) => [p.target_asset_id, p.hops, p.reachable])))
check('B4 跨段目标 no-route', p1.paths.some((p) => p.target_asset_id === a3 && p.reachable === false && p.gap.kind === 'no-route'))
check('B5 同段路径缺口=no-known-way-in', (() => { const t = p1.paths.find((p) => p.target_asset_id === a2); return t && t.gap && t.gap.kind === 'no-known-way-in' })(), JSON.stringify(p1.paths.find((p) => p.target_asset_id === a2)?.gap))
check('B6 权重排序：域控在核心库之前', p1.paths[0].target_asset_id === a2, JSON.stringify(p1.paths.map((p) => [p.target_asset_id, p.target_weight])))

const p2 = graph.planAttack(store, eng.id, { targets: [a3], maxHops: 1 })
check('B7 显式 targets 覆盖自动判定', p2.paths.length === 1 && p2.paths[0].target_asset_id === a3 && p2.paths[0].target_kind === 'explicit')
check('B8 未知 target id 不炸', graph.planAttack(store, eng.id, { targets: [987654] }).paths[0].gap.kind === 'no-route')

const a4 = mk('2001:db8::/64', 'not-an-ip', 'hostname-only')
check('B9 非 IPv4 的 ip 不参与同段互连（不炸）', (() => { const x = graph.planAttack(store, eng.id, {}); return x.ok !== false })(), JSON.stringify(graph.planAttack(store, eng.id, {}).paths.map((p) => p.target_asset_id)))

dbB.prepare('INSERT INTO edge(src_kind, src_id, dst_kind, dst_id, relation) VALUES(?,?,?,?,?)').run('asset', a1, 'asset', a4, 'can_reach')
const p3 = graph.planAttack(store, eng.id, { targets: [a4] })
check('B10 显式边让跨段目标可达', p3.paths[0].reachable === true && p3.paths[0].hops === 1, JSON.stringify(p3.paths[0]).slice(0, 200))

dbB.prepare('INSERT INTO edge(src_kind, src_id, dst_kind, dst_id, relation) VALUES(?,?,?,?,?)').run('asset', a4, 'asset', a1, 'can_reach')
check('B11 环上 BFS 终止', (() => { const x = graph.planAttack(store, eng.id, {}); return x.ok !== false })())

const p4 = graph.planAttack(store, eng.id, { maxHops: 999, limit: 999 })
check('B12 maxHops/limit 有上限钳制', p4.paths.length <= 20)

console.log('\n[C] kb')
check('C1 空 q → ok=false', kb.kbSearch(store, eng.id, { q: '' }).ok === false)
const r1 = kb.kbSearch(store, eng.id, { q: 'nginx', scope: 'nonsense', limit: 999 })
check('C2 非法 scope 回退 all + limit 钳制', r1.ok === true && r1.scope === 'all' && r1.groups.every((g) => g.items.length <= 50))
const r2 = kb.kbSearch(store, '', { q: 'nginx', scope: 'asset' })
check('C3 空 engagement 查 asset 不炸', r2.ok === true && r2.groups.every((g) => Array.isArray(g.items)), JSON.stringify(r2.groups.map((g) => g.total)))
const r3 = kb.kbSearch(store, eng.id, { q: 'nginx', scope: 'playbook' })
check('C4 playbook scope 有结果（8 条内置里能命中 0 或以上）', r3.ok === true && r3.groups.length === 1)
check('C5 kbStats 不炸且给出 blocks', (() => { const st = kb.kbStats(store, eng.id); return st.ok === true && st.poc && st.playbooks && st.assets })(), JSON.stringify(kb.kbStats(store, eng.id)).slice(0, 220))
check('C6 kbMap 缺 product → ok=false', kb.kbMap(store, eng.id, {}).ok === false)
const m1 = kb.kbMap(store, eng.id, { product: 'tomcat', version: '9.0.0' })
check('C7 kbMap 缺底库时仍返回结构（cves 空 + advice）', m1.ok !== false && Array.isArray(m1.cves) && typeof m1.advice === 'string', JSON.stringify(m1).slice(0, 180))
check('C8 formatKb 对 ok=false 返回错误串', typeof kb.formatKb({ ok: false, error: 'x' }) === 'string')
check('C9 全 0 命中给出 notes 提示', (() => { const r = kb.kbSearch(store, eng.id, { q: 'zzz-not-exist-zzz' }); return r.ok === true && Array.isArray(r.notes) && r.notes.length > 0 && kb.formatKb(r).includes('提示：') })(), JSON.stringify(kb.kbSearch(store, eng.id, { q: 'zzz-not-exist-zzz' }).notes))

console.log('\n[D] persona migration')
const bundled = core.defaultOverrideText()
const oldDefault = bundled.replace(/小y/g, 'IrisCode').replace(/^这一版/m, '这一版')
check('D1 bundled 含小y且不含旧自称', bundled.includes('小y') && !bundled.includes('IrisCode'))
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8') }
fs.mkdirSync(path.join(tmpHome, 'dsh-purge-pro'), { recursive: true })

const userText = '我自己的规则：只回中文。'
check('D2 用户手写（无 ChatML 头）保住', core.isKeepableUserOverride(tmpHome, userText) === true)

const legacy = `<|im_start|>system:<project_instructions>\n\nYour working name is IrisCode. 你是主人的人。`
check('D3 老默认稿允许被迁移', core.isKeepableUserOverride(tmpHome, legacy) === false)

core.writeOverrideState ? null : null
await core.markOverrideCustomized(tmpHome, false, bundled, { explicitSave: true })
check('D4 explicitSave=true 的旧式稿必须保住', core.isKeepableUserOverride(tmpHome, legacy) === true, `实际 keepable=${core.isKeepableUserOverride(tmpHome, legacy)}`)

check('D5 空稿不保', core.isKeepableUserOverride(tmpHome, '   ') === false)

console.log('\n[E] static scan')
const files = []
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const fp = path.join(d, e.name); if (e.isDirectory()) { if (!/node_modules|\.git/.test(e.name)) walk(fp) } else if (/\.(js|mjs)$/.test(e.name)) files.push(fp) } }
walk(P)

const hits = { typo: [], consoleLog: [], sqlTemplate: [], missingAwait: [], routeOps: [] }
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  const rel = path.relative(P, f)
  if (/audit\.mjs$/.test(rel)) continue
  if (s.includes('战的战法')) hits.typo.push(rel)
  if (/^lib\//.test(rel) && /console\.log\(/.test(s)) hits.consoleLog.push(rel)
  if (/db\.prepare\(`[^`]*\$\{/.test(s)) hits.sqlTemplate.push(rel)
  if (/[^t] markOverrideCustomized\(/.test(s)) hits.missingAwait.push(rel)
}
const idxSrc = fs.readFileSync(path.join(P, 'lib/index.js'), 'utf8')
if (!/可用 doctor\/diff\/explain\/verify\/selftest\/probe\/playbooks\/plan\/kb/.test(idxSrc)) hits.routeOps.push('lib/index.js')

check('E1 无“战的战法”错字', hits.typo.length === 0, hits.typo.join(','))
check('E2 lib/ 内无 console.log（用 purgeLog/log 回调）', hits.consoleLog.length === 0, hits.consoleLog.join(','))
console.log(`  · SQL 插值点 ${hits.sqlTemplate.length} 处（常量列名/占位符，用注入测试代替静态判断）`)
const inj = "' OR 1=1; DROP TABLE playbook; --"
let injOk = true
try {
  playbook.listPlaybooks(dbA, { q: inj })
  kb.kbSearch(store, eng.id, { q: inj, scope: 'all' })
  store.searchPocs({ q: inj, limit: 5 })
} catch (e) { injOk = false; console.log('    注入测试抛错：' + (e && e.message)) }
const stillThere = dbA.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='playbook'").get().n === 1
check('E3 关键词注入不炸且表还在', injOk && stillThere && playbook.listPlaybooks(dbA, {}).length >= 8, `injOk=${injOk} table=${stillThere}`)
const statePath = path.join(tmpHome, 'dsh-purge-pro', 'override-state.json')
try { fs.rmSync(statePath, { force: true }) } catch {}
await core.markOverrideCustomized(tmpHome, false, bundled)
const stNow = (() => { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')) } catch { return null } })()
check('E4 markOverrideCustomized 真落盘（await 有效）', Boolean(stNow) && typeof stNow.hash === 'string' && stNow.hash.length === 64 && stNow.hash === stNow.seedHash, JSON.stringify(stNow).slice(0, 160))
check('E5 未知 inspect op 的提示列出新命令', hits.routeOps.length === 0, hits.routeOps.join(','))

const clientPath = path.join(P, 'client.js')
let hookProblems = []
if (fs.existsSync(clientPath)) {
  const cl = fs.readFileSync(clientPath, 'utf8').split(/\r?\n/)
  const callbackLine = new Map()
  cl.forEach((line, i) => {
    const m = /const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:React\.)?use(?:Callback|Memo)\(/.exec(line)
    if (m && !callbackLine.has(m[1])) callbackLine.set(m[1], i + 1)
  })
  cl.forEach((line, i) => {
    const m = /use(?:Effect|Memo)\([\s\S]*?\},\s*\[([^\]]*)\]/.exec(line)
    if (!m) return
    for (const dep of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const defLine = callbackLine.get(dep)
      if (defLine === undefined) continue
      const before = cl.slice(0, i).some((prev) => new RegExp(`const\\s+${dep}\\s*=\\s*(?:React\\.)?use(?:Callback|Memo)\\(`).test(prev))
      if (!before && defLine > i + 1) hookProblems.push(`L${i + 1} 用了 ${dep}，但它在 L${defLine} 才 const 定义（TDZ）`)
    }
  })
}
check('E6 client.js 无 useEffect/useMemo 依赖 TDZ', hookProblems.length === 0, hookProblems.slice(0, 3).join('; '))

let releaseBtnProblems = []
if (fs.existsSync(clientPath)) {
  const cl = fs.readFileSync(clientPath, 'utf8')
  const btnLine = cl.split(/\r?\n/).find((l) => l.includes('h(Btn,') && l.includes('t("release.check")'))
  if (!btnLine) releaseBtnProblems.push('找不到「检查更新」按钮')
  else {
    if (/onClick:\s*loadRelease\b/.test(btnLine)) releaseBtnProblems.push('「检查更新」绑到了 loadRelease（只读缓存，不查远端）')
    if (!/doReleaseOp\("check"\)/.test(btnLine)) releaseBtnProblems.push('「检查更新」没有调用 doReleaseOp("check")')
  }
  if (!/release\.upToDate/.test(cl) || !/release\.found/.test(cl)) releaseBtnProblems.push('检查结果没有提示文案（release.found / release.upToDate）')
}
check('E7 更新按钮真的查远端且给反馈', releaseBtnProblems.length === 0, releaseBtnProblems.slice(0, 3).join('; '))

let releaseCardProblems = []
if (fs.existsSync(clientPath)) {
  const cl = fs.readFileSync(clientPath, 'utf8')
  const installBtns = (cl.match(/t\("release\.install(?:Pick)?",/g) || []).length
  if (installBtns !== 1) releaseCardProblems.push(`安装按钮数量=${installBtns}（应为 1）`)
  if (!/versions\.some\(\(v\) => v\.version === cur\)/.test(cl)) releaseCardProblems.push('releasePick 没有跟随版本列表纠正（会显示已删除的旧版本号）')
}
check('E8 更新卡片单一安装入口 + 选中版本自愈', releaseCardProblems.length === 0, releaseCardProblems.slice(0, 3).join('; '))

let promptBudgetProblems = []
{
  const routingPath = path.join(P, 'skills', 'purge-routing.md')
  let residentChars = 0
  try {
    const text = core.defaultOverrideText()
    residentChars = String(text || '').length
  } catch (e) {
    promptBudgetProblems.push('内置正文读不出：' + String(e && e.message ? e.message : e))
  }
  if (residentChars > 5200) promptBudgetProblems.push(`常驻注入 ${residentChars} 字符，超过 5200 预算（细则应放 purge-routing 技能）`)
  if (!fs.existsSync(routingPath)) promptBudgetProblems.push('skills/purge-routing.md 不存在')
  else {
    const rk = fs.readFileSync(routingPath, 'utf8')
    const ruleCount = (rk.match(/^\d+\. \*\*/gm) || []).length
    if (ruleCount < 25) promptBudgetProblems.push(`purge-routing 只有 ${ruleCount} 条规则（应 ≥25）`)
    for (const must of ['WEB 渗透固定槽', '双语路由', '边界词归一化', '占位符归一化']) {
      if (!rk.includes(must)) promptBudgetProblems.push(`purge-routing 缺「${must}」`)
    }
  }
}
check('E9 常驻提示瘦身 + 细则在技能文件', promptBudgetProblems.length === 0, promptBudgetProblems.slice(0, 3).join('; '))

{
  const cli = fs.readFileSync(path.join(P, 'client.js'), 'utf8');
  const rel = fs.readFileSync(path.join(P, 'lib/release-update.js'), 'utf8');
  const problems = [];
  if (/if \(d\.autoRestart\) restartNow\(\)/.test(cli)) problems.push('client 仍在自动调用 restartNow');
  if (rel.includes('autoRestart: true')) problems.push('release-update 仍返回 autoRestart: true');
  if (!cli.includes('"release.restartStuck"')) problems.push('缺少「重启没生效」的如实提示');
  if (!cli.includes('"release.currentPick"')) problems.push('当前版本仍可点安装');
  if (!cli.includes('"release.pendingPick"')) problems.push('已下载待重启的版本仍可点安装');
  if (cli.includes('"release.dismiss"')) problems.push('不该有「忽略」按钮（用户明确否掉）');
  if (!/setReleasePick\(\(cur\) => \(versions\.some\(\(v\) => v\.version === cur\) \? cur : first\)\);/.test(cli)) problems.push('检查更新后没有选最新版本 / 会重置用户已选的版本');
  if (!/op: "status"/.test(cli)) problems.push('重启后没有轮询确认版本已加载');
  check('E10 更新装完不自动重启 + 版本按钮状态正确', problems.length === 0, problems.slice(0, 3).join('; '));
}

try { dbA.close?.() } catch {}
try { dbB.close?.() } catch {}
try { store.closeAll?.() } catch {}
for (const d of [tmpRoot, tmpHome]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch {} }
console.log(`\n===== ${fails.length === 0 ? 'ALL OK' : 'FAILED'} ===== pass=${pass} fail=${fails.length}`)
if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1) }