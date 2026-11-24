/**
 * 逆向模式战法库（playbook）
 *
 * 把 skills/rev/*.md 里的"说明书"变成可执行编排：每个战法声明前置条件、
 * 步骤、每步对应的工具与判定、失败回退。台账落在 rev.db（与红队的
 * knowledge.db 分开，互不污染）。
 *
 * 表：rev_playbook / rev_playbook_step / rev_playbook_run
 * 自动推进与红队一致：工具跑完结果正文里命中当前步的 `tool` 或 `expect`
 * 关键词，就自动把这步标 done，推下一步。
 */
import { REV_DDL } from './store-core.js'

/** 战法库 DDL（附加在台账库上，独立于主 DDL，便于只加战法不动主表）。 */
export const REV_PLAYBOOK_DDL = `
CREATE TABLE IF NOT EXISTS rev_playbook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  summary TEXT,
  prerequisites TEXT,
  exit_criteria TEXT,
  source_skills TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rev_playbook_step (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  playbook_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  tool TEXT,
  action TEXT,
  expect TEXT,
  fallback TEXT,
  score TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_step_pb ON rev_playbook_step(playbook_id);
CREATE TABLE IF NOT EXISTS rev_playbook_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engagement TEXT NOT NULL,
  playbook_id TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  current_seq INTEGER NOT NULL DEFAULT 1,
  auto INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_run_eng ON rev_playbook_run(engagement);
`

/** 内置战法：与 skills/rev 对应，步骤引用真实工具名。 */
/** 每条战法对应哪些配方（可执行步骤），面板/工具会把正文一并带出。 */
export const PLAYBOOK_RECIPES = {
  'rev-triage': ['windows.triage-static', 'linux.triage-elf', 'macos.triage-macho', 'patch.backup-verify'],
  'rev-windows': ['windows.triage-static', 'windows.x64dbg-license-bp', 'windows.api-monitor-license', 'windows.upx-unpack', 'windows.dotnet-decompile'],
  'rev-linux': ['linux.triage-elf', 'linux.gdb-license', 'linux.ld-preload-bypass', 'linux.patch-elf-bytes'],
  'rev-macos': ['macos.triage-macho', 'macos.lldb-hook', 'windows.macho-inject'],
  'rev-ios': ['ios.decrypt-ipa', 'ios.frida-objc-hook'],
  'rev-android': ['android.apktool-jadx', 'android.smali-vip-patch', 'android.frida-java-hook', 'android.dex-dump', 'android.root-bypass'],
  'rev-web': ['web.js-sign-reverse', 'web.tls-fingerprint'],
  'rev-patch-verify': ['patch.backup-verify', 'windows.x64dbg-license-bp', 'linux.patch-elf-bytes'],
}

export const BUILTIN_REV_PLAYBOOKS = [
  {
    id: 'rev-triage',
    name: '目标初判',
    category: 'triage',
    summary: '认格式、读字符串、定位入口，为选工具链打底。',
    prerequisites: { needs: ['目标文件或样本路径'] },
    exit_criteria: 'rev_target 已建，格式与关键字符串位置已记录',
    source_skills: ['rev-triage'],
    steps: [
      { seq: 1, title: '认文件格式', tool: 'rev_target_open', action: 'file/strings 认格式后 rev_target_open 建档；按格式选配方（PE→windows.triage-static / ELF→linux.triage-elf / Mach-O→macos.triage-macho / APK→android.apktool-jadx）', expect: 'format', fallback: '格式不明就先解包或查魔数' },
      { seq: 2, title: '读关键字符串', tool: 'rev_finding_add', action: 'strings 抓校验提示与版本号，rev_finding_add 落账', expect: 'string', fallback: '无关键串则跳过，进入平台链路' },
      { seq: 3, title: '记录入口与工具选择', tool: 'rev_kb_search', action: 'rev_kb_search 按格式查 triage.target 选链路，锁定后续战法', expect: 'kb', fallback: '查不到就按平台默认工具链' },
    ],
  },
  {
    id: 'rev-windows',
    name: 'Windows PE 逆向',
    category: 'windows',
    summary: 'PE 静态+动态分析，定位并处理校验点。',
    prerequisites: { tools: ['win.x64dbg', 'win.ida'], formats: ['PE'] },
    exit_criteria: '校验函数已定位，补丁或绕过方案已记录',
    source_skills: ['rev-windows'],
    steps: [
      { seq: 1, title: '看导入表与节', tool: 'rev_finding_add', action: '执行配方 windows.triage-static：dumpbin 看架构/壳/导入，关键 API 记进 finding', expect: 'import', fallback: '导入表被剥则先脱壳' },
      { seq: 2, title: '静态反编译找校验', tool: 'rev_kb_search', action: '静态定位校验点：配方 windows.x64dbg-license-bp / windows.api-monitor-license，rev_kb_search 查 windows.pe 确认路线', expect: 'check', fallback: '用字符串反查函数' },
      { seq: 3, title: '动态验证校验点', tool: 'rev_step_add', action: '按 windows.x64dbg-license-bp 断点观察输入输出，rev_step_add 记流水', expect: 'breakpoint', fallback: '动态定位不到就纯静态推断' },
      { seq: 4, title: '记录补丁或绕过', tool: 'rev_patch_add', action: '产出 patch 或绕过（参考 windows.upx-unpack / windows.dotnet-decompile），rev_patch_add 落账', expect: 'patch', fallback: '先记录再验证' },
    ],
  },
  {
    id: 'rev-linux',
    name: 'Linux ELF 逆向',
    category: 'linux',
    summary: 'ELF 符号与反汇编，动态调试定位校验。',
    prerequisites: { tools: ['linux.gdb', 'linux.objdump'], formats: ['ELF'] },
    exit_criteria: '校验函数与调用链已记录，动态验证通过',
    source_skills: ['rev-linux'],
    steps: [
      { seq: 1, title: '读符号与节', tool: 'rev_finding_add', action: '执行配方 linux.triage-elf：readelf/objdump 看符号与节，记进 finding', expect: 'symbol', fallback: 'strip 过就靠字符串' },
      { seq: 2, title: '反汇编定位校验', tool: 'rev_kb_search', action: '定位校验函数与常量，rev_kb_search 查 linux.elf', expect: 'check', fallback: 'Ghidra 反编译补语义' },
      { seq: 3, title: '动态调试验证', tool: 'rev_step_add', action: '配方 linux.gdb-license 断点看内存，rev_step_add 记流水', expect: 'gdb', fallback: '纯静态推断' },
      { seq: 4, title: '记录结论', tool: 'rev_finding_add', action: '记录调用链与 patch 方案（参考 linux.patch-elf-bytes）', expect: 'chain', fallback: '结论写入 note' },
    ],
  },
  {
    id: 'rev-macos',
    name: 'macOS Mach-O 逆向',
    category: 'macos',
    summary: 'Mach-O 头与依赖分析，LLDB 动态调试。',
    prerequisites: { tools: ['mac.lldb', 'mac.otool'], formats: ['Mach-O'] },
    exit_criteria: '校验点已定位，动态验证记录完整',
    source_skills: ['rev-macos'],
    steps: [
      { seq: 1, title: '看 Mach-O 头与依赖', tool: 'rev_finding_add', action: '执行配方 macos.triage-macho：otool 读头与依赖，记进 finding', expect: 'otool', fallback: '有加密段先解密' },
      { seq: 2, title: '定位校验符号', tool: 'rev_kb_search', action: '查未定义符号与校验函数，rev_kb_search 查 macos.macho', expect: 'symbol', fallback: '字符串反查' },
      { seq: 3, title: 'LLDB 动态验证', tool: 'rev_step_add', action: '配方 macos.lldb-hook 断点观察，rev_step_add 记流水', expect: 'lldb', fallback: '静态推断' },
      { seq: 4, title: '记录补丁', tool: 'rev_patch_add', action: '写补丁或注入（参考 windows.macho-inject），rev_patch_add 落账', expect: 'patch', fallback: '先记录' },
    ],
  },
  {
    id: 'rev-ios',
    name: 'iOS IPA 逆向',
    category: 'ios',
    summary: '解包 IPA，class-dump + LLDB/Frida 分析。',
    prerequisites: { tools: ['ios.classdump', 'ios.lldb'], formats: ['IPA'] },
    exit_criteria: '校验类与调用链已定位，环境结论已记录',
    source_skills: ['rev-ios'],
    steps: [
      { seq: 1, title: '解包 IPA', tool: 'rev_artifact_add', action: '执行配方 ios.decrypt-ipa 解包取主二进制，rev_artifact_add 记产物', expect: 'unzip', fallback: 'zip 损坏就换工具解' },
      { seq: 2, title: 'class-dump 恢复类', tool: 'rev_finding_add', action: 'class-dump 恢复 OC 类与方法，记进 finding', expect: 'class', fallback: 'Swift 用 demangle' },
      { seq: 3, title: 'Frida/LLDB Hook', tool: 'rev_step_add', action: '配方 ios.frida-objc-hook 运行时 Hook 校验，rev_step_add 记流水', expect: 'hook', fallback: '未越狱就静态推断' },
      { seq: 4, title: '记录结论', tool: 'rev_finding_add', action: '写 finding 与调用链（参考 ios.decrypt-ipa 产物与 Hook 证据）', expect: 'chain', fallback: '写入 note' },
    ],
  },
  {
    id: 'rev-android',
    name: 'Android APK 逆向',
    category: 'android',
    summary: 'apktool/jadx 反编译，Frida Hook 校验。',
    prerequisites: { tools: ['android.apktool', 'android.jadx'], formats: ['APK'] },
    exit_criteria: '校验点已定位，smali/hook 方案已记录',
    source_skills: ['rev-android'],
    steps: [
      { seq: 1, title: '反编译 APK', tool: 'rev_artifact_add', action: '执行配方 android.apktool-jadx 反编译，rev_artifact_add 记产物', expect: 'apktool', fallback: '有壳先脱壳' },
      { seq: 2, title: '定位校验点', tool: 'rev_finding_add', action: '找校验/签名/时间校验，记进 finding', expect: 'check', fallback: 'smali 分支反查' },
      { seq: 3, title: 'Frida Hook', tool: 'rev_step_add', action: '配方 android.frida-java-hook Hook 运行时校验，rev_step_add 记流水', expect: 'hook', fallback: '改 smali 重打包' },
      { seq: 4, title: '记录补丁', tool: 'rev_patch_add', action: 'smali 改动或 patch（参考 android.smali-vip-patch），rev_patch_add 落账', expect: 'patch', fallback: '先记录' },
    ],
  },
  {
    id: 'rev-web',
    name: 'Web / 协议逆向',
    category: 'web',
    summary: '抓包还原参数链，定位签名与加密逻辑。',
    prerequisites: { tools: ['web.mitmproxy'], formats: ['HTTP', '协议'] },
    exit_criteria: '参数链与签名逻辑已还原，重放验证记录完整',
    source_skills: ['rev-web'],
    steps: [
      { seq: 1, title: '抓包还原请求', tool: 'rev_finding_add', action: '配方 web.js-sign-reverse 抓包还原请求，记进 finding', expect: 'capture', fallback: 'HTTPS 先装 CA' },
      { seq: 2, title: '定位加密/签名', tool: 'rev_kb_search', action: '前端 JS 找 encrypt/sign，rev_kb_search 查 web.protocol', expect: 'sign', fallback: '搜索关键字反查' },
      { seq: 3, title: '重放验证', tool: 'rev_step_add', action: '改包重放记录差异（web.tls-fingerprint 处理 TLS 指纹坑），rev_step_add 记流水', expect: 'replay', fallback: '带时间戳就重算' },
      { seq: 4, title: '记录结论', tool: 'rev_finding_add', action: '写参数链与证据', expect: 'chain', fallback: '写入 note' },
    ],
  },
  {
    id: 'rev-patch-verify',
    name: '补丁与验证',
    category: 'patch',
    summary: '补丁可复现、可回滚，验证通过才算完成。',
    prerequisites: { needs: ['已定位的补丁点'] },
    exit_criteria: '补丁已应用并验证，回滚路径已记录',
    source_skills: ['rev-patch-verify'],
    steps: [
      { seq: 1, title: '备份原件', tool: 'rev_artifact_add', action: '执行配方 patch.backup-verify 备份原件，rev_artifact_add 记备份路径', expect: 'backup', fallback: '无备份则先做一份' },
      { seq: 2, title: '记录补丁', tool: 'rev_patch_add', action: '写偏移与前后值，rev_patch_add 落账', expect: 'patch', fallback: '先记录内容' },
      { seq: 3, title: '应用并验证', tool: 'rev_step_add', action: '应用补丁后跑目标验证功能，rev_step_add 记流水', expect: 'verify', fallback: '不通过就回滚' },
      { seq: 4, title: '标记完成', tool: 'rev_step_add', action: '验证通过 → rev_patch_apply 标记 applied', expect: 'applied', fallback: '写入 note' },
    ],
  },
]

/** 确保战法库表存在。 */
export function ensureRevPlaybookSchema(db) {
  db.exec(REV_PLAYBOOK_DDL)
}

/** 写入内置战法；已存在的只刷新文案字段，不整份覆盖。 */
export function seedRevPlaybooks(db) {
  ensureRevPlaybookSchema(db)
  let seeded = 0
  let steps = 0
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const upsertPb = db.prepare(
    `INSERT INTO rev_playbook(id, name, category, summary, prerequisites, exit_criteria, source_skills, updated_at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       category = excluded.category,
       summary = excluded.summary,
       prerequisites = excluded.prerequisites,
       exit_criteria = excluded.exit_criteria,
       source_skills = excluded.source_skills,
       updated_at = excluded.updated_at`,
  )
  const delSteps = db.prepare('DELETE FROM rev_playbook_step WHERE playbook_id = ?')
  const insStep = db.prepare(
    `INSERT INTO rev_playbook_step(playbook_id, seq, title, tool, action, expect, fallback, score)
     VALUES(?,?,?,?,?,?,?,?)`,
  )
  for (const pb of BUILTIN_REV_PLAYBOOKS) {
    upsertPb.run(
      pb.id, pb.name, pb.category, pb.summary,
      JSON.stringify(pb.prerequisites || {}), pb.exit_criteria,
      (pb.source_skills || []).join(','), now,
    )
    seeded += 1
    delSteps.run(pb.id)
    for (const step of pb.steps) {
      insStep.run(pb.id, step.seq, step.title, step.tool || null, step.action || null, step.expect || null, step.fallback || null, step.score || null)
      steps += 1
    }
  }
  return { seeded, steps }
}

/** 列战法（带步数）。 */
export function listRevPlaybooks(db, { category, q, limit = 50 } = {}) {
  const params = []
  let where = ''
  if (category) { where = 'WHERE category = ?'; params.push(category) }
  if (q) { where = (where ? `${where} AND` : 'WHERE') + ' (id LIKE ? OR name LIKE ? OR summary LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`) }
  params.push(Math.max(1, Number(limit) || 50))
  const rows = db.prepare(`SELECT * FROM rev_playbook ${where} ORDER BY category, id LIMIT ?`).all(...params)
  const countSteps = db.prepare('SELECT COUNT(*) AS n FROM rev_playbook_step WHERE playbook_id = ?')
  return rows.map((r) => ({ ...r, step_count: (countSteps.get(r.id) || {}).n || 0 }))
}

/** 取单条战法（含步骤）。 */
import { recipesOf } from './recipes.js'

export function getRevPlaybook(db, id) {
  const pb = db.prepare('SELECT * FROM rev_playbook WHERE id = ?').get(String(id))
  if (!pb) return null
  const steps = db.prepare('SELECT * FROM rev_playbook_step WHERE playbook_id = ? ORDER BY seq').all(String(id))
  return { ...pb, steps }
}

/**
 * 按事实匹配战法（按目标格式/平台推荐）。
 *
 * @param {object} db
 * @param {{format?: string, platform?: string, tools?: string[]}} facts
 */
export function matchRevPlaybooks(db, facts = {}) {
  const list = listRevPlaybooks(db)
  const format = String(facts.format || '').toLowerCase()
  const platform = String(facts.platform || '').toLowerCase()
  const tools = (facts.tools || []).map((t) => String(t).toLowerCase())
  const scored = list.map((pb) => {
    const prereq = JSON.parse(pb.prerequisites || '{}')
    const formats = (prereq.formats || []).map((f) => String(f).toLowerCase())
    const wantTools = (prereq.tools || []).map((t) => String(t).toLowerCase())
    let score = 0
    let max = 0
    if (format && formats.includes(format)) { score += 2; max += 2 }
    if (platform && pb.category === platform) { score += 2; max += 2 }
    if (tools.length && wantTools.length) {
      const hit = wantTools.filter((t) => tools.includes(t)).length
      score += hit; max += wantTools.length
    }
    return { ...pb, score, max, ratio: max ? score / max : 0 }
  })
  scored.sort((a, b) => b.ratio - a.ratio || b.score - a.score)
  return scored
}

/** 开始一次战法运行。 */
export function startRevPlaybookRun(db, engagement, playbookId, { targetId, notes, auto } = {}) {
  ensureRevPlaybookSchema(db)
  const eng = String(engagement || '').trim()
  if (!eng) throw new Error('必须给 engagement（目标 id 或台账分组）：战法进度按它隔离，空 id 会让 run 查不到')
  const pb = getRevPlaybook(db, playbookId)
  if (!pb) throw new Error(`战法不存在：${playbookId}`)
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const res = db.prepare(
    `INSERT INTO rev_playbook_run(engagement, playbook_id, target_id, status, current_seq, auto, notes, updated_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(eng, playbookId, targetId || null, 'running', 1, auto === false ? 0 : 1, notes || null, now)
  const id = Number(res.lastInsertRowid)
  // run_id 与 id 同时给出：CLI/HTTP 桥用 run_id，SQL 习惯用 id。
  return { id, run_id: id, engagement: eng, playbook_id: playbookId, target_id: targetId || null, status: 'running', current_seq: 1, auto: auto === false ? 0 : 1 }
}

/**
 * 推进战法运行。
 *
 * status ∈ done | failed | skip | blocked；非法状态返回 ok:false。
 */
export function advanceRevPlaybookRun(db, runId, { status, note } = {}) {
  const run = db.prepare('SELECT * FROM rev_playbook_run WHERE id = ?').get(Number(runId))
  if (!run) throw new Error(`战法运行不存在：${runId}`)
  if (run.status !== 'running') {
    return { ok: false, error: `战法运行 #${run.id} 已经 ${run.status}，不能再推进；要重跑请新开一个 run` }
  }
  const pb = getRevPlaybook(db, run.playbook_id)
  const steps = pb?.steps || []
  const idx = steps.findIndex((s) => s.seq === run.current_seq)
  const valid = ['done', 'failed', 'skip', 'blocked']
  if (!valid.includes(status)) return { ok: false, error: `推进状态只能是 ${valid.join(' / ')}` }
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const finished = status === 'done' ? (idx + 1 >= steps.length) : false
  const nextSeq = status === 'done' ? (finished ? steps.length : run.current_seq + 1) : run.current_seq
  const nextStatus = finished ? 'finished' : 'running'
  db.prepare('UPDATE rev_playbook_run SET status = ?, current_seq = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = ?')
    .run(nextStatus, nextSeq, note || null, now, run.id)
  return {
    ok: true,
    run_id: run.id,
    status: nextStatus,
    current_seq: nextSeq,
    finished,
    remaining: finished ? 0 : steps.length - (idx + 2),
  }
}

/** 取战法运行状态。 */
export function revPlaybookRunState(db, runId) {
  const run = db.prepare('SELECT * FROM rev_playbook_run WHERE id = ?').get(Number(runId))
  if (!run) return null
  const pb = getRevPlaybook(db, run.playbook_id)
  const steps = (pb?.steps || []).map((s) => ({
    seq: s.seq,
    title: s.title,
    tool: s.tool,
    expect: s.expect,
    status: s.seq < run.current_seq ? 'done' : s.seq === run.current_seq ? 'running' : 'pending',
  }))
  return { run: { ...run, auto: run.auto === 0 ? 0 : 1 }, steps, notes: run.notes }
}

/** 列某个目标的活跃战法运行。 */
export function listActiveRevRuns(db, engagement, limit = 20) {
  const eng = String(engagement || '').trim()
  if (!eng) return []
  return db.prepare(
    `SELECT * FROM rev_playbook_run WHERE engagement = ? AND status IN ('running','finished') ORDER BY id DESC LIMIT ?`,
  ).all(eng, Math.max(1, Number(limit) || 20))
}

/**
 * 工具结果自动推进（与红队同构）。
 *
 * 只对 status='running' 且 auto=1 的运行、只对当前步生效；
 * 命中判定：step.tool === tool，或 step.expect 的英文 token 出现在结果正文。
 */
export function autoAdvanceRevFromTool(db, engagement, { tool, text } = {}) {
  const eng = String(engagement || '').trim()
  if (!eng) return { advanced: [] }
  // 注意：SQLite 里双引号是标识符，`= "running"` 会报 no such column；字符串字面量必须单引号。
  const runs = db.prepare(`SELECT * FROM rev_playbook_run WHERE engagement = ? AND status = 'running' AND COALESCE(auto,1) = 1`).all(eng)
  const advanced = []
  for (const run of runs) {
    const pb = getRevPlaybook(db, run.playbook_id)
    const step = (pb?.steps || []).find((s) => s.seq === run.current_seq)
    if (!step) continue
    let why = null
    if (step.tool && step.tool === tool) why = 'tool'
    else if (step.expect) {
      const tokens = String(step.expect).match(/[a-z0-9_./:-]{4,}/g) || []
      if (tokens.some((t) => String(text || '').toLowerCase().includes(t))) why = `expect:${tokens.find((t) => String(text || '').toLowerCase().includes(t))}`
    }
    if (!why) continue
    const res = advanceRevPlaybookRun(db, run.id, { status: 'done', note: `自动：${tool}${why.startsWith('expect:') ? ' · ' + why : ''}` })
    if (res.ok) {
      advanced.push({ run_id: run.id, playbook_id: run.playbook_id, seq: step.seq, title: step.title, why, finished: res.finished, current: res.current_seq })
    }
  }
  return { advanced }
}

/** 开关自动推进。 */
export function setRevRunAuto(db, runId, on) {
  db.prepare('UPDATE rev_playbook_run SET auto = ? WHERE id = ?').run(on ? 1 : 0, Number(runId))
  const run = db.prepare('SELECT auto FROM rev_playbook_run WHERE id = ?').get(Number(runId))
  return { run_id: Number(runId), auto: run ? (run.auto === 0 ? 0 : 1) : null }
}

/** 格式化战法列表。 */
export function formatRevPlaybookList(rows) {
  if (!rows.length) return '（没有战法）'
  return rows.map((r) => `${r.id} · ${r.name} [${r.category}] · ${r.step_count} 步 — ${r.summary}`).join('\n')
}

/** 格式化战法详情。 */
export function formatRevPlaybook(pb) {
  if (!pb) return '（战法不存在）'
  const lines = [`${pb.id} · ${pb.name} [${pb.category}]`]
  if (pb.summary) lines.push(`  说明：${pb.summary}`)
  if (pb.exit_criteria) lines.push(`  完成条件：${pb.exit_criteria}`)
  for (const step of pb.steps || []) {
    lines.push(`  ${step.seq}. ${step.title}（tool: ${step.tool || '-'}）`)
    if (step.action) lines.push(`      动作：${step.action}`)
    if (step.expect) lines.push(`      判定：${step.expect}`)
    if (step.fallback) lines.push(`      回退：${step.fallback}`)
  }
  return lines.join('\n')
}

/** 格式化运行状态。 */
export function formatRevRunState(state) {
  if (!state) return '（运行不存在）'
  const lines = [`战法运行 #${state.run.id} · ${state.run.playbook_id} · ${state.run.status}（当前第 ${state.run.current_seq} 步，auto=${state.run.auto}）`]
  for (const step of state.steps) {
    lines.push(`  ${step.seq}. [${step.status}] ${step.title}（tool: ${step.tool || '-'}）`)
  }
  return lines.join('\n')
}

/** 供自检：确认战法 DDL 已包含在台账 DDL 之外（避免重复定义）。 */
export function hasPlaybookDdl() {
  return REV_DDL.includes('rev_target') && REV_PLAYBOOK_DDL.includes('rev_playbook')
}

import { ANTI_PLAYBOOK, ANTI_PLAYBOOK_RECIPES } from './anti.js'
BUILTIN_REV_PLAYBOOKS.push(ANTI_PLAYBOOK)
Object.assign(PLAYBOOK_RECIPES, ANTI_PLAYBOOK_RECIPES)
import { REA_PLAYBOOK, REA_PLAYBOOK_RECIPES } from './rea.js'
BUILTIN_REV_PLAYBOOKS.push(REA_PLAYBOOK)
Object.assign(PLAYBOOK_RECIPES, REA_PLAYBOOK_RECIPES)
