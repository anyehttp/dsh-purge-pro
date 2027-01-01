import { defineTool, withStructuredErrors } from '../host-tools.js'

// 红队工具收口：81 个细分工具按「一个家族 + op 参数」对外注册成 28 个（19 个家族 + 9 个独立工具）。
// 细分工具的定义原样保留在 tools.js 里；这里只做归并、参数合并与分发。
// 设 REDTEAM_TOOLS=full 时旧细分名也一并注册（排查问题、或用户自己改过的角色稿里还写着旧名时用）。

export function fullMode(env = process.env) {
  return String(env.REDTEAM_TOOLS || '').trim().toLowerCase() === 'full'
}

// 操作表：op → 细分工具名。
// { tool, self: true } 表示这个工具自带 op 参数，它的每个取值原样成为家族的一个操作；prefix 给这些操作名加前缀。
export const FAMILIES = [
  {
    name: 'redteam_session',
    title: '靶标与会话绑定：打开或创建靶标、把会话绑到靶标、查看当前会话绑的是谁。',
    ops: { open: 'redteam_engagement_open', bind: 'redteam_session_bind', info: 'redteam_session_info' },
  },
  {
    name: 'redteam_asset',
    title: '资产库（测绘、覆盖度、图谱、评估、继承）。',
    ops: {
      self: { tool: 'redteam_asset', self: true },
      add: 'redteam_asset_add',
      link: 'redteam_asset_link',
      query: 'redteam_asset_query',
      get: 'redteam_asset_get',
      stats: 'redteam_asset_stats',
      graph: 'redteam_asset_graph',
      timeline: 'redteam_asset_timeline',
      assess: 'redteam_asset_assess',
      next: 'redteam_asset_next',
      test: 'redteam_asset_test',
      web: 'redteam_web_list',
      domain: 'redteam_domain_index',
      inherit: 'redteam_asset_inherit',
      rev: 'redteam_asset_rev',
    },
  },
  {
    name: 'redteam_host',
    title: '主机后渗透：单台主机的覆盖度与结构化发现，以及内网下一动作队列。',
    ops: { self: { tool: 'redteam_host', self: true }, next: 'redteam_next_action' },
  },
  {
    name: 'redteam_vuln',
    title: '漏洞库：记录、检索、更新状态。',
    ops: { add: 'redteam_vuln_add', query: 'redteam_vuln_query', update: 'redteam_vuln_update' },
  },
  {
    name: 'redteam_credential',
    title: '凭据库：记录与列出拿到的口令 / 密钥 / Hash。',
    ops: { add: 'redteam_credential_add', list: 'redteam_credential_list' },
  },
  {
    name: 'redteam_access',
    title: '访问会话：记录与列出已拿到的入口（rdp / ssh / web-shell / db …）。',
    ops: { add: 'redteam_access_add', list: 'redteam_access_list' },
  },
  {
    name: 'redteam_webshell',
    title: 'WebShell 登记：上线、列出、更新状态。',
    ops: { add: 'redteam_webshell_add', list: 'redteam_webshell_list', update: 'redteam_webshell_update' },
  },
  {
    name: 'redteam_tunnel',
    title: '内网隧道登记：建立、列出、更新状态与入口归属。',
    ops: { add: 'redteam_tunnel_add', list: 'redteam_tunnel_list', update: 'redteam_tunnel_update' },
  },
  {
    name: 'redteam_sessions',
    // 旧写法 redteam_sessions 不带 op，就是总览；不填时按 overview 处理。
    defaultOp: 'overview',
    title: '可复用入口总览（WebShell / 隧道 / 凭据 / 会话）与连通性实测。',
    ops: { overview: 'redteam_sessions', check: 'redteam_session_check' },
  },
  {
    name: 'redteam_shot',
    title: '证据截图：登记、列出、删除。',
    ops: { add: 'redteam_shot_add', list: 'redteam_shot_list', delete: 'redteam_shot_delete' },
  },
  {
    name: 'redteam_chain',
    // 旧写法 redteam_chain 不带 op，就是读整条链；不填时按 list 处理。
    defaultOp: 'list',
    title: '攻击链步骤：记录「这一步怎么来的」，按顺序读出整条链。',
    ops: { add: 'redteam_chain_add', list: 'redteam_chain' },
  },
  {
    name: 'redteam_evidence',
    title: '证据与攻击文件：HTTP 原始报文、结构化数据证明、实际生效的脚本 / POC / EXP。',
    ops: {
      http: 'redteam_http_evidence_add',
      data: { tool: 'redteam_data_proof', self: true, prefix: 'data_' },
      file_add: 'redteam_attack_file_add',
      file_list: 'redteam_attack_file_list',
    },
  },
  {
    name: 'redteam_score',
    title: '得分：看得分目标面板、记分、维护得分点。',
    ops: { list: 'redteam_score_list', hit: 'redteam_score_hit', point_save: 'redteam_score_point_save' },
  },
  {
    name: 'redteam_poc',
    title: 'POC / EXP 知识库（跨靶标共享）：检索、取全文、收录、列出、更新验证结论、记复用。',
    ops: {
      search: 'redteam_poc_search',
      get: 'redteam_poc_get',
      add: 'redteam_poc_add',
      list: 'redteam_poc_list',
      update: 'redteam_poc_update',
      use: 'redteam_poc_use',
    },
  },
  {
    name: 'redteam_playbook',
    title: '战法：列战法、看步骤、按已知事实匹配、起跑与推进。',
    ops: { list: 'redteam_playbook_list', get: 'redteam_playbook_get', match: 'redteam_playbook_match', run: 'redteam_playbook_run' },
  },
  {
    name: 'redteam_kb',
    // 旧写法 redteam_kb scope=cve 没有 op；不填时按检索处理。
    defaultOp: 'search',
    title: '知识库：统一检索、指纹到 POC 的映射、读扩展库条目全文、把扩展库条目落盘、同步 ARTEXX 条目表。',
    ops: { search: 'redteam_kb', map: 'redteam_kb_map', ext_read: 'redteam_ext_read', ext_dump: 'redteam_ext_dump', ext_sync: 'redteam_ext_sync' },
  },
  {
    name: 'redteam_report',
    // 旧写法 redteam_report 不带 op，就是 Markdown 报告；不填时按 legacy 处理。
    defaultOp: 'legacy',
    title: '成果报告：HTML 单文件、得分链路复现报告、五阶段攻击链、按目标汇总。',
    ops: {
      html: 'redteam_report_html',
      score: 'redteam_score_report',
      chain: 'redteam_attack_chain',
      targets: 'redteam_report_targets',
      legacy: 'redteam_report',
    },
  },
  {
    name: 'redteam_role',
    title: '角色提示词：列出角色、查看某个角色当前生效的提示词、恢复内置默认。',
    ops: { list: 'redteam_roles', prompt: 'redteam_role_prompt', reset: 'redteam_role_prompt_reset' },
  },
  {
    name: 'redteam_path',
    title: '路径：导出攻击图谱；算从已控入口到域控 / 核心库的最短可行路径与缺口。',
    ops: { graph: 'redteam_attack_path', plan: 'redteam_attack_plan' },
  },
]

// 不归并、保持原名的工具。
export const SINGLES = [
  'redteam_preflight',
  'redteam_agent_slot',
  'redteam_attention',
  'redteam_scope_check',
  'redteam_batch',
  'redteam_pivot_probe',
  'redteam_cleanup',
  'redteam_template_refresh',
  'redteam_stats',
]

const MAX_SHORT = 96

export function shortOf(description) {
  let s = String(description || '').replace(/\s+/g, ' ').trim()
  const cut = s.search(/[。；]/)
  if (cut > 0) s = s.slice(0, cut)
  if (s.length > MAX_SHORT) s = s.slice(0, MAX_SHORT - 1) + '…'
  return s
}

const propOf = (def, key) => def && def.parameters && def.parameters.properties && def.parameters.properties[key]

export function requiredOf(def) {
  return (def && def.parameters && Array.isArray(def.parameters.required) ? def.parameters.required : []).filter((k) => k !== 'op')
}

// defineTool 的入参 DSL 只认属性上的 required，嵌套层（items / properties 里面）带 required 会被拒；归并时统一去掉。
function deepStripRequired(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return Array.isArray(value) ? value.map((v) => deepStripRequired(v)) : value
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === 'required') continue
    out[k] = deepStripRequired(v)
  }
  return out
}

// 把一组细分工具定义归并成一个家族定义；返回 null 表示这组定义不齐（不注册，避免半个家族）。
export function buildFamily(family, byName) {
  const ops = []
  const push = (op, tool, extra = {}) => {
    const def = byName.get(tool)
    if (!def) return
    ops.push({ op, tool, def, patch: extra.patch || {} })
  }
  for (const [key, spec] of Object.entries(family.ops)) {
    if (typeof spec === 'string') { push(key, spec); continue }
    if (spec.self) {
      const def = byName.get(spec.tool)
      const opProp = def && propOf(def, 'op')
      const values = opProp && Array.isArray(opProp.enum) ? opProp.enum : []
      for (const v of values) push(`${spec.prefix || ''}${v}`, spec.tool, { patch: { op: v } })
      continue
    }
    push(key, spec.tool)
  }
  if (!ops.length) return null

  const properties = {
    op: {
      type: 'string',
      description: '要做哪一个操作' + (family.defaultOp ? `（不填按 ${family.defaultOp}）` : '') + '：' + ops.map((o) => `${o.op}（${shortOf(o.def.description).slice(0, 46)}）`).join('；'),
      enum: ops.map((o) => o.op),
    },
  }
  // 宿主的 schema DSL：required 只允许 true，没有默认操作时才写这个键
  if (!family.defaultOp) properties.op.required = true
  const conflicts = []
  const typeConflicts = []
  const seen = new Map()
  for (const o of ops) {
    const props = (o.def.parameters && o.def.parameters.properties) || {}
    for (const [k, raw] of Object.entries(props)) {
      if (k === 'op') continue
      const p = deepStripRequired(raw)
      if (!seen.has(k)) { seen.set(k, []); properties[k] = p; continue }
      const before = properties[k]
      if (JSON.stringify(before) === JSON.stringify(p)) continue
      conflicts.push(`${k}（op=${o.op}）`)
      const shapeOf = (x) => JSON.stringify({ type: x.type, items: x.items && x.items.type, enum: x.enum })
      if (shapeOf(before) !== shapeOf(p)) typeConflicts.push(`${k}（op=${o.op}：${before.type || before.items && before.items.type} → ${p.type || p.items && p.items.type}）`)
      seen.get(k).push(o.op)
    }
  }
  for (const [k, extra] of seen) {
    if (!extra.length) continue
    const owners = ops.filter((o) => o.def.parameters && o.def.parameters.properties && o.def.parameters.properties[k])
    // 同名参数在不同 op 下枚举不同：取并集；一边有枚举一边没有就去掉枚举限制。
    const enums = owners.map((o) => o.def.parameters.properties[k].enum).filter(Array.isArray)
    if (enums.length && enums.length === owners.length) properties[k] = { ...properties[k], enum: [...new Set(enums.flat())] }
    else if (enums.length) { const { enum: _drop, ...rest } = properties[k]; properties[k] = rest }
    const parts = owners.map((o) => `op=${o.op}：${shortOf((o.def.parameters.properties[k] || {}).description || '').slice(0, 70)}`)
    properties[k] = { ...properties[k], description: `【按 op 区分】${parts.join(' ｜ ')}` }
  }
  // 非必填参数的说明只留第一句（必填参数保留全文），控制每轮送进模型的工具体积。
  const requiredSomewhere = new Set(ops.flatMap((o) => requiredOf(o.def)))
  for (const [k, p] of Object.entries(properties)) {
    if (k === 'op' || requiredSomewhere.has(k) || seen.get(k) && seen.get(k).length || typeof p.description !== 'string') continue
    const s = shortOf(p.description)
    if (s.length < p.description.length) properties[k] = { ...p, description: s }
  }

  const lines = ops.map((o) => {
    const req = requiredOf(o.def)
    return `- op=${o.op}：${shortOf(o.def.description)}${req.length ? `（必填：${req.join('、')}）` : ''}`
  })
  const description = `${family.title}\n一次调用只做一个操作。以前的细分工具都已并入这里，用 op 选择。\n\n操作：\n${lines.join('\n')}`

  // 描述里引用的细分工具名在紧凑模式下并不注册：一并改成家族写法。
  const aliases = legacyTextAliases()
    .map(([from, to]) => [from, to.replace(/\(op="/g, "(op='").replace(/"\)$/g, "')")])
    .sort((a, b) => b[0].length - a[0].length)
  const fixNames = (s) => {
    if (typeof s !== 'string' || !s.includes('redteam_')) return s
    for (const [from, to] of aliases) s = s.replace(new RegExp('(?<![\\w./\\\\-])' + from + '(?![\\w-])', 'g'), to)
    return s
  }
  const fixedDescription = fixNames(description)
  for (const p of Object.values(properties)) if (p && typeof p.description === 'string') p.description = fixNames(p.description)

  const byOp = new Map(ops.map((o) => [o.op, o]))
  const byTool = new Map(ops.map((o) => [o.tool, o]))
  const execute = async (args, exec) => {
    const op = args && args.op !== undefined && args.op !== null && args.op !== '' ? String(args.op) : (family.defaultOp || '')
    const entry = byOp.get(op) || byTool.get(op)
    if (!entry) {
      return JSON.stringify({ ok: false, error: `未知 op「${op}」。可用：${ops.map((o) => o.op).join('、')}` }, null, 2)
    }
    const rest = { ...args }
    delete rest.op
    Object.assign(rest, entry.patch)
    const missing = requiredOf(entry.def).filter((k) => rest[k] === undefined || rest[k] === null || rest[k] === '')
    if (missing.length) {
      return JSON.stringify({ ok: false, error: `缺少参数：${missing.join('、')}（${family.name} op=${op} 必填）` }, null, 2)
    }
    return rewriteToolNames(await entry.def.execute(rest, exec))
  }

  const def = defineTool({
    name: family.name,
    description: fixedDescription,
    parameters: properties,
    output: ops[0].def.output,
    execute,
  })
  def.__family = { name: family.name, ops: ops.map((o) => ({ op: o.op, tool: o.tool })), conflicts, typeConflicts }
  return withStructuredErrors(def)
}

// 输出里的旧细分工具名（战法步骤、路径建议等数据里存的是原名）改写成家族调用写法。
let displayNames = []
let displayMap = new Map()
export function rewriteToolNames(text) {
  if (typeof text !== 'string' || !displayNames.length || !text.includes('redteam_')) return text
  // 替换值用单引号：工具输出多半是 JSON 字符串，塞双引号会把整段 JSON 弄坏。
  // 前面是路径分隔符、字母数字、`-`、`=`、括号的，以及后面紧跟字母数字、`-`、汉字、`.`、`/` 的都不替换
  // （URL、查询串、文件名、链接、用户起的名字、带后缀的标识、与汉字连写的词）。全角标点不算。
  const out = text.replace(new RegExp('(?<![\\w./\\\\=(\\[])(' + displayNames.join('|') + ')(?![\\w\\-./\\\\])(?![\\u3400-\\u9fff])', 'g'), (m) => String(displayMap.get(m) || m).replace(/\(op="/g, "(op='").replace(/"\)$/g, "')"))
  // 数据里存的旧写法 redteam_kb scope=cve（那时它没有 op）→ 补上 op='search'。
  return out.replace(/(?<![\w./\\=(\[])redteam_kb(?![\w\-./\\(])(?![\u3400-\u9fff])(?!\s+op=)/g, "redteam_kb(op='search')")
}

export function buildFamilies(defs) {
  const byName = new Map(defs.map((d) => [d.name, d]))
  const out = []
  const covered = new Set()
  for (const family of FAMILIES) {
    const def = buildFamily(family, byName)
    if (!def) continue
    for (const o of def.__family.ops) covered.add(o.tool)
    out.push(def)
  }
  for (const name of SINGLES) {
    const d = byName.get(name)
    if (d) { covered.add(name); out.push(d) }
  }
  return { families: out, covered, uncovered: defs.filter((d) => !covered.has(d.name)).map((d) => d.name) }
}

let buffer = null
let full = false

export function beginCompact(env = process.env) {
  full = fullMode(env)
  buffer = []
}

// 注册先攒起来，apply 跑完由 flushCompact 一次性决定怎么挂。
export function compactRegister(ctx, definition) {
  if (buffer) { buffer.push(definition); return () => {} }
  return ctx.tools.register(definition)
}

export function flushCompact(ctx) {
  const defs = buffer
  buffer = null
  if (!defs || !defs.length) return { registered: 0, uncovered: [] }
  const built = buildFamilies(defs)
  // 宿主拒绝其中某一个定义时只影响它自己：记下来，其余照常注册。
  const failed = []
  const reg = (def) => {
    try { ctx.tools.register(def); return true } catch (e) { failed.push(`${def.name}: ${String((e && e.message) || e)}`); return false }
  }
  const report = () => {
    if (failed.length) ctx.logger?.warn?.(`redteam-tools: 有 ${failed.length} 个工具没注册上：${failed.join('；')}`)
    return failed
  }
  if (full) {
    // 兼容模式：旧细分名照旧全部可用；与家族同名的几个换成家族（它们的 op 是旧名的超集，旧的不带 op 的调法由 defaultOp 接住），这样两种写法都能调。
    const familyNames = new Set(built.families.map((d) => d.name))
    let count = 0
    for (const d of defs) if (!familyNames.has(d.name)) count += reg(d) ? 1 : 0
    for (const def of built.families) count += reg(def) ? 1 : 0
    displayMap = new Map()
    displayNames = []
    return { registered: count, uncovered: built.uncovered, failed: report() }
  }
  displayMap = legacyMapFromDefs(defs)
  // 自带 op 的细分工具一个旧名对应多个操作：在数据里出现时都是「记一条」的语境，按此显示。
  displayMap.set('redteam_data_proof', "redteam_evidence(op='data_add')")
  displayNames = [...displayMap.keys()].filter((k) => displayMap.get(k)).sort((a, b) => b.length - a.length)
  // 不归并的独立工具（stats 等）：描述和输出里也会带细分工具名（紧凑模式下并没有注册），一并改写。
  const withRewrite = (def) => {
    if (def.__family) return def
    const props = (def.parameters && def.parameters.properties) || {}
    return {
      ...def,
      description: rewriteToolNames(def.description),
      parameters: def.parameters ? { ...def.parameters, properties: Object.fromEntries(Object.entries(props).map(([k, p]) => [k, p && typeof p.description === 'string' ? { ...p, description: rewriteToolNames(p.description) } : p])) } : def.parameters,
      execute: async (args, exec) => rewriteToolNames(await def.execute(args, exec)),
    }
  }
  let count = 0
  for (const def of built.families) count += reg(withRewrite(def)) ? 1 : 0
  if (built.uncovered.length) ctx.logger?.warn?.(`redteam-tools: 未归并的工具没有注册：${built.uncovered.join('、')}`)
  return { registered: count, uncovered: built.uncovered, failed: report() }
}

// 从真实定义推出「旧工具名 → 家族调用写法」。
// 一个旧名对应多个 op（自带 op 的工具）时值为 null，这类文字要人工改写。
export function legacyMapFromDefs(defs) {
  const byName = new Map(defs.map((d) => [d.name, d]))
  const map = new Map()
  for (const family of FAMILIES) {
    const def = buildFamily(family, byName)
    if (!def) continue
    for (const o of def.__family.ops) {
      if (o.tool === family.name) continue
      const prev = map.get(o.tool)
      const text = `${family.name}(op="${o.op}")`
      map.set(o.tool, prev && prev !== text ? null : text)
    }
  }
  return map
}

// 给模型看的文字（人设、角色稿）里旧工具名的改写表：[[旧名, 家族写法], …]，长名在前。
// 不需要真实定义；一个旧名对应多个 op 时按定义顺序取第一个（多数是「读」操作）。
export function legacyTextAliases() {
  const map = new Map([['redteam_data_proof', 'redteam_evidence(op="data_add")']])
  for (const family of FAMILIES) {
    for (const [op, tool] of Object.entries(family.ops)) {
      const name = typeof tool === 'string' ? tool : tool.tool
      if (name === family.name || map.has(name)) continue
      map.set(name, `${family.name}(op="${op}")`)
    }
  }
  return [...map].sort((a, b) => b[0].length - a[0].length)
}
