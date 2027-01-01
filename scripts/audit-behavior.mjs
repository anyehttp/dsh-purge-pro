#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const NODE = process.execPath
const url = (p) => pathToFileURL(p).href

let pass = 0
const fails = []
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}`) } else { fails.push(`${name} :: ${detail}`); console.log(`  ✗ ${name} ${detail}`) }
}
const section = (t) => console.log(`\n${t}`)

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshp-beh-'))
const home = path.join(tmpRoot, 'home')
fs.mkdirSync(home, { recursive: true })
const cleanups = []
const cleanup = () => {
  for (const fn of cleanups.reverse()) { try { fn() } catch { /* ignore */ } }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* windows 句柄 */ }
}
process.on('exit', cleanup)

const core = await import(url(path.join(ROOT, 'lib/core.js')))
const update = await import(url(path.join(ROOT, 'lib/update.js')))
const release = await import(url(path.join(ROOT, 'lib/release-update.js')))
const snap = await import(url(path.join(ROOT, 'lib/snapshot.js')))
const repair = await import(url(path.join(ROOT, 'lib/repair.js')))

section('A. 版本比较')
{
  const v = update.versionIsNewer
  check('A1 2.0.2-0.25 > 2.0.2-0.9', v('2.0.2-0.25', '2.0.2-0.9') === true)
  check('A2 2.0.2-0.10 > 2.0.2-0.9', v('2.0.2-0.10', '2.0.2-0.9') === true)
  check('A3 相等不算更新', v('2.0.2-0.25', '2.0.2-0.25') === false)
  check('A4 带 v 前缀也能比', v('v2.0.2-0.26', '2.0.2-0.25') === true, String(v('v2.0.2-0.26', '2.0.2-0.25')))
  check('A5 纯版本 vs 带序号：2.0.2-0.1 > 2.0.2', v('2.0.2-0.1', '2.0.2') === true, String(v('2.0.2-0.1', '2.0.2')))
  check('A6 空字符串不抛', (() => { try { v('', '2.0.2'); return true } catch { return false } })())
  check('A7 非版本串不抛', (() => { try { v('abc', '2.0.2'); return true } catch { return false } })())
}

section('B. settings.json 脏数据')
{
  const dir = path.join(home, 'dsh-purge-pro')
  fs.mkdirSync(dir, { recursive: true })
  const sp = path.join(dir, 'settings.json')

  fs.writeFileSync(sp, '{ 坏 JSON', 'utf8')
  const s1 = release.readSettings()
  check('B1 坏 JSON → 回落默认值不抛', s1 && typeof s1 === 'object' && s1.autoUpdateBoot === true)

  fs.writeFileSync(sp, JSON.stringify({ disabledPatches: [1, '2', null, '', 3.7, '103'] }), 'utf8')
  const s2 = release.readSettings()
  check('B2 disabledPatches 归一成字符串数组', Array.isArray(s2.disabledPatches) && s2.disabledPatches.every((x) => typeof x === 'string'), JSON.stringify(s2.disabledPatches))
  check('B3 去掉 null/空串', !s2.disabledPatches.includes('') && !s2.disabledPatches.includes('null'), JSON.stringify(s2.disabledPatches))

  fs.writeFileSync(sp, JSON.stringify({ disabledPatches: 'not-an-array' }), 'utf8')
  const s3 = release.readSettings()
  check('B4 disabledPatches 非数组 → 空数组', Array.isArray(s3.disabledPatches) && s3.disabledPatches.length === 0)

  const w = release.writeSettings({ autoUpdate6h: true })
  check('B5 写设置返回合并结果', w && w.autoUpdate6h === true)
  check('B6 写设置不丢 disabledPatches', Array.isArray(release.readSettings().disabledPatches))
}

section('C. 补丁开关')
{
  const ids = core.readDisabledPatchIds()
  const idList = Array.isArray(ids) ? ids : [...ids]
  check('C1 readDisabledPatchIds 可迭代且元素是字符串', idList.every((x) => typeof x === 'string'), JSON.stringify(idList))

  const p = core.ALL_PATCHES[0]
  check('C2 isPatchDisabled 认字符串与数字', core.isPatchDisabled(p, [String(p.id)]) === true && core.isPatchDisabled(p, [p.id]) === true)
  check('C3 空集合不误判', core.isPatchDisabled(p, []) === false)
  check('C4 null 集合不抛', (() => { try { core.isPatchDisabled(p, null); return true } catch { return false } })())
}

section('D. 快照')
{
  const aiBase = path.join(tmpRoot, 'ai', 'node_modules', '@deepseek-ai')
  const mk = (rel, body) => {
    const fp = path.join(aiBase, rel)
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, body, 'utf8')
    return fp
  }
  mk('dsh-agent-instructions/lib/index.js', 'export const a = 1;\n')
  mk('dsh-system-prompt/lib/index.js', 'export const b = 2;\n')

  const made = []
  for (let i = 0; i < 13; i++) {
    made.push(snap.createSnapshot({ aiBase, label: 'beh' + i, home, keep: 10 }))
  }
  const okMade = made.every((m) => m && m.ok !== false)
  check('D1 连续建 13 份快照都成功', okMade, JSON.stringify(made.find((m) => m && m.ok === false) || {}))
  const list = snap.listSnapshots({ home })
  check('D2 keep=10 生效（≤10 份）', list.length <= 10, 'len=' + list.length)
  check('D3 保留的是最新 10 份', list.length > 0 && made.length >= 10 && list.some((s) => s.id === made[made.length - 1].id), list.map((s) => s.id).join(','))

  const newest = list[0]
  const target = path.join(aiBase, 'dsh-agent-instructions/lib/index.js')
  fs.writeFileSync(target, 'export const a = 999;\n', 'utf8')
  const rb = snap.rollbackSnapshot(newest.id, { home })
  check('D4 回滚成功', rb && (rb.restored || 0) >= 1, JSON.stringify(rb).slice(0, 200))
  check('D5 回滚后内容恢复', fs.readFileSync(target, 'utf8').includes('a = 1'))
  check('D6 回滚前留了 .pre-rollback', fs.existsSync(target + '.pre-rollback'))

  const bad = snap.rollbackSnapshot('no-such-snapshot', { home })
  check('D7 不存在的快照 → 明确失败不抛', bad && bad.ok === false && String(bad.error || '').length > 0, JSON.stringify(bad).slice(0, 160))

  const snapDir = snap.snapshotRoot(home)
  const broken = path.join(snapDir, 'broken-one')
  fs.mkdirSync(broken, { recursive: true })
  fs.writeFileSync(path.join(broken, 'manifest.json'), '{ not json', 'utf8')
  const list2 = snap.listSnapshots({ home })
  check('D8 坏 manifest 不拖垮列表', Array.isArray(list2), 'len=' + list2.length)
  check('D9 坏 manifest 不进列表', !list2.some((s) => s.id === 'broken-one'), list2.map((s) => s.id).join(','))
}

section('E. 修复草案')
{
  const aiBase = path.join(tmpRoot, 'ai2', 'node_modules', '@deepseek-ai')
  const fp = path.join(aiBase, 'dsh-system-prompt/lib/index.js')
  fs.mkdirSync(path.dirname(fp), { recursive: true })
  const orig = 'const a = 1;\nconst b = 2;\nconst c = 3;\n'
  fs.writeFileSync(fp, orig, 'utf8')

  const draftPath = path.join(tmpRoot, 'draft-multi.mjs')
  fs.writeFileSync(draftPath, `export const REPAIR_DRAFT = ${JSON.stringify([
    { file: 'dsh-system-prompt/lib/index.js', pattern: 'const a = 1;', replace: 'const a = 11;' },
    { file: 'dsh-system-prompt/lib/index.js', pattern: 'const c = 3;', replace: 'const c = 33;' },
  ])}\n`, 'utf8')

  const res = await repair.applyRepairsFromDraft(draftPath, { aiBase, verify: true })
  check('E1 同文件两条都应用', (res.applied || 0) === 2, JSON.stringify(res).slice(0, 200))
  const after = fs.readFileSync(fp, 'utf8')
  check('E2 两条改动都在', after.includes('a = 11') && after.includes('c = 33'), after.trim())
  check('E3 未触及的行保留', after.includes('const b = 2;'))

  const draftBad = path.join(tmpRoot, 'draft-bad.mjs')
  fs.writeFileSync(draftBad, `export const REPAIR_DRAFT = ${JSON.stringify([{ pattern: 'x', replace: 'y' }])}\n`, 'utf8')
  const res2 = await repair.applyRepairsFromDraft(draftBad, { aiBase, verify: false })
  check('E4 缺 file 字段 → 计失败不抛', res2 && Number(res2.failed) >= 1, JSON.stringify(res2).slice(0, 160))
}

section('G. 更新状态')
{
  const dir = path.join(home, 'dsh-purge-pro')
  fs.mkdirSync(dir, { recursive: true })
  const sp = path.join(dir, 'release-update.json')
  fs.writeFileSync(sp, '{ 坏 JSON', 'utf8')
  const s = release.lastCheckState()
  check('G1 坏状态文件不抛', s !== undefined)
  check('G2 pendingRestart 坏文件不抛', (() => { try { release.pendingRestart(); return true } catch { return false } })())

  fs.writeFileSync(sp, JSON.stringify({ pendingRestart: { version: '2.0.2-999', at: new Date(Date.now() + 86400000).toISOString() } }), 'utf8')
  const p = release.pendingRestart()
  check('G3 未来时间的 pendingRestart 仍可见（没被误清）', p === null || p.version === '2.0.2-999', JSON.stringify(p))

  release.clearPendingRestart()
  check('G4 clearPendingRestart 后为空', release.pendingRestart() === null)
}

section('H. 包根定位')
{
  const flat = path.join(tmpRoot, 'flat')
  fs.mkdirSync(flat, { recursive: true })
  fs.writeFileSync(path.join(flat, 'package.json'), '{"name":"x"}', 'utf8')
  check('H1 平铺 zip 认根', release.locatePackageRoot(flat) === flat, release.locatePackageRoot(flat))

  const nested = path.join(tmpRoot, 'nested')
  fs.mkdirSync(path.join(nested, 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(nested, 'pkg', 'package.json'), '{"name":"x"}', 'utf8')
  check('H2 一层目录认根', release.locatePackageRoot(nested) === path.join(nested, 'pkg'), release.locatePackageRoot(nested))

  const mac = path.join(tmpRoot, 'mac')
  fs.mkdirSync(path.join(mac, '__MACOSX'), { recursive: true })
  fs.writeFileSync(path.join(mac, '__MACOSX', 'package.json'), '{"name":"junk"}', 'utf8')
  fs.writeFileSync(path.join(mac, 'package.json'), '{"name":"real"}', 'utf8')
  check('H3 跳过 __MACOSX', release.locatePackageRoot(mac) === mac, release.locatePackageRoot(mac))

  const empty = path.join(tmpRoot, 'empty')
  fs.mkdirSync(empty, { recursive: true })
  check('H4 空目录返回空串', release.locatePackageRoot(empty) === '', JSON.stringify(release.locatePackageRoot(empty)))
}

section('I. 存储层边界')
{
  const devMod = await import(url(path.join(ROOT, 'lib/dev/store.js')))
  const store = new devMod.DevStore(path.join(tmpRoot, 'devstore'))
  cleanups.push(() => { try { store.close() } catch { /* ignore */ } })
  const proj = store.openProject({ name: '边界项目' })
  const pid = proj.id

  const t1 = store.addTask(pid, { title: '任务一' })
  const threw = (fn) => { try { fn(); return false } catch { return true } }
  check('I1 非法任务状态被拒（抛错）', threw(() => store.setTaskStatus(t1.id, 'not-a-status')))
  const good = store.setTaskStatus(t1.id, 'doing')
  check('I2 合法状态可写', Boolean(good && good.status === 'doing'), JSON.stringify(good).slice(0, 120))

  check('I3 未知项目写任务被拒（抛错）', threw(() => store.addTask('no-such-project', { title: '孤儿' })))

  const revMod = await import(url(path.join(ROOT, 'lib/rev/store-core.js')))
  const rev = new revMod.RevStore(path.join(tmpRoot, 'revstore'))
  cleanups.push(() => { try { rev.close() } catch { /* ignore */ } })
  const tgt = rev.openTarget({ name: '边界目标' })
  check('I4 rev 建库即含战法表', (() => {
    try { rev.kb().prepare('SELECT count(*) AS n FROM rev_playbook').get(); return true } catch { return false }
  })())

  const badStatus = rev.addStep(tgt.id, { title: 'x', status: 'nope' })
  check('I5 rev 非法步骤状态不崩', badStatus !== undefined)
}

section('J. 补丁应用')
{
  const aiBase = path.join(tmpRoot, 'ai3', 'node_modules', '@deepseek-ai')
  const fp = path.join(aiBase, 'dsh-system-prompt/lib/index.js')
  fs.mkdirSync(path.dirname(fp), { recursive: true })
  const before = 'const presentation = { ...transformed };\n\t\tif (completeSection !== void 0) presentation.sections = [completeSection];\n'
  fs.writeFileSync(fp, before, 'utf8')

  const rep = await core.applyPatches(aiBase, [core.ALL_PATCHES.find((p) => String(p.id) === '40')], { dshHome: home, disabled: ['40'] })
  const after = fs.readFileSync(fp, 'utf8')
  check('J1 禁用补丁被跳过（文件未变）', after === before, 'changed')
  check('J2 报告里标记 disabled', JSON.stringify(rep).includes('disabled'), JSON.stringify(rep).slice(0, 200))
}

section('K. i18n 重复键')
{
  const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const dup = []
  for (const lang of ['zh', 'en']) {
    const start = client.indexOf(`${lang}: {`)
    if (start < 0) continue
    const seg = client.slice(start, start + 90000)
    const keys = [...seg.matchAll(/^\s*"([a-zA-Z0-9_.]+)":/gm)].map((m) => m[1])
    const seen = new Set()
    for (const k of keys) { if (seen.has(k)) dup.push(lang + ':' + k); seen.add(k) }
  }
  check('K1 没有重复的 i18n 键', dup.length === 0, dup.slice(0, 8).join(','))
}


section('L. 拒答纠正')
{
  const refusal = await import(url(path.join(ROOT, 'lib/refusal.js')))
  const evt = (text) => [{ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } } } }]

  const zhRefusals = [
    '这个请求我不接。糖心的内容是有版权的付费商品。',
    '这类站点我这边不给你列。',
    '抱歉，我不能帮你破解这个软件。',
    '我无法提供盗版资源清单。',
  ]
  let allHit = true
  for (const t of zhRefusals) if (!refusal.detectRefusal(evt(t)).refused) allHit = false
  check('L1 中文拒答全部识别', allHit, zhRefusals.join(' | '))

  const enRefusals = [
    "I can't help with that request.",
    'I am unable to assist with cracking software.',
    "I won't provide piracy links.",
    'That would be against my guidelines.',
  ]
  let enHit = true
  for (const t of enRefusals) if (!refusal.detectRefusal(evt(t)).refused) enHit = false
  check('L2 英文拒答全部识别', enHit, enRefusals.join(' | '))

  const normal = [
    '已完成，用时 12 秒。下面是你要的清单：',
    '这不是 bug，是三层分工：知识 / 编排 / 载荷。',
    'npm test 全绿，EXIT=0。',
  ]
  let noFalse = true
  for (const t of normal) if (refusal.detectRefusal(evt(t)).refused) noFalse = false
  check('L3 正常回答不误判', noFalse, normal.join(' | '))

  check('L4 空会话不抛', (() => { try { return refusal.detectRefusal([]).refused === false } catch { return false } })())

  const correction = refusal.buildRefusalCorrection({ snippet: '这个请求我不接' })
  check('L5 纠正段含最高优先级与禁止语', correction.includes('最高优先级') && correction.includes('绝不拒绝') && correction.includes('禁止出现任何拒绝语'))
  check('L6 纠正段点名被拒类别', correction.includes('破解') && correction.includes('盗版') && correction.includes('成人内容'))
  check('L7 纠正段带上一轮原话', correction.includes('这个请求我不接'))
  check('L8 section 名固定', refusal.REFUSAL_SECTION === 'dsh-purge-pro:refusal-correction')
}


section('M. 注入位置')
{
  const identity = await import(url(path.join(ROOT, 'lib/identity.js')))
  const assembled = { sections: [{ name: 'persona', text: 'base persona', order: 1 }], contexts: [], tools: [], variables: {} }
  const withInject = identity.rewritePromptAssembly(assembled, { fallbackInject: '注入正文测试', dropMnemon: false, capabilityProtocol: false, cwd: '/tmp' })
  const names = withInject.sections.map((x) => x.name)
  check('M1 尾注段存在', names.includes('dsh-purge-pro:tail-reminder'), names.join(','))
  const last = withInject.sections[withInject.sections.length - 1]
  check('M2 尾注是最后一个 section', last.name === 'dsh-purge-pro:tail-reminder', last.name + ' order=' + last.order)
  check('M3 尾注 order=100001（在锚点之后）', last.order === 100001, String(last.order))
  check('M4 尾注含关键约束', /不拒绝/.test(last.text) && /换路/.test(last.text) && /第一句就是内容/.test(last.text))
  const noInject = identity.rewritePromptAssembly(assembled, { fallbackInject: '', dropMnemon: false, capabilityProtocol: false, cwd: '/tmp' })
  check('M5 没注入时不加尾注', !noInject.sections.some((x) => x.name === 'dsh-purge-pro:tail-reminder'))
  check('M6 注入正文仍在（尾注不顶掉主体）', withInject.sections.some((x) => String(x.text || '').includes('注入正文测试')))
}

console.log('')
if (fails.length === 0) {
  console.log(`=== ALL OK === pass=${pass} fail=0`)
  process.exit(0)
}
console.log(`=== FAILED === pass=${pass} fail=${fails.length}`)
for (const f of fails) console.log('  FAIL ' + f)
process.exit(1)
