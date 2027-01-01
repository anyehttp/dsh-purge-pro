const BASE_DIR_EXPR = "!!js dshHomePath('base/skills')"

export const FOUNDATION_MARK = '**地基技能'
const DEV_SKILL_MARK = '## 技能怎么用（硬约束）'
const REDTEAM_SKILL_MARK = '## 技能与扩展库怎么用（硬约束）'

function eolOf(text) {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

// 标记必须独占一行（前面只允许缩进和一个列表符），用户句子里的同名字样不算。
function blockLineAt(lines, mark) {
  for (let i = 0; i < lines.length; i += 1) {
    const head = lines[i].trimStart()
    if (head.startsWith(mark) || head.startsWith(`- ${mark}`)) return i
  }
  return -1
}

// 把一段行插到锚行之前。标记已经在：这段是我们自己写的，内容与现行版本不同就整段换成现行版本。
// 替换范围只到「我们写过的最后一行」（现行行 + 历史行）；标记与锚之间用户自己加的内容原样保留。
export function insertBlock(text, { mark, anchor, lines, stale }) {
  const src = String(text || '')
  const eol = eolOf(src)
  const arr = src.split(/\r?\n/)
  // 锚按「行首（忽略缩进）以它开头」找，缩进差两个空格的老副本也认。
  const anchorHead = String(anchor).trimStart()
  const anchorLineFrom = (from) => {
    for (let i = from; i < arr.length; i += 1) if (arr[i].trimStart().startsWith(anchorHead)) return i
    return -1
  }
  const mi = blockLineAt(arr, mark)
  if (mi < 0) {
    const ai = anchorLineFrom(0)
    if (ai < 0) return { text: src, changed: false, reason: 'anchor-missing' }
    return { text: [...arr.slice(0, ai), ...lines, ...arr.slice(ai)].join(eol), changed: true, reason: 'inserted' }
  }
  let ai = anchorLineFrom(mi + 1)
  if (ai < 0) return { text: src, changed: false, reason: 'anchor-missing' }
  const first = Math.max(lines.findIndex((line) => line.includes(mark)), 0)
  const wanted = lines.slice(first)
  const ours = new Set([...wanted, ...(stale || [])])
  // 缩进不同的同一行（老副本里多两个空格之类）也认。
  for (const line of [...ours]) ours.add(line.trimStart())
  const isOurs = (line) => ours.has(line) || ours.has(line.trimStart())
  // 段尾 = 最后一个「我们写过的行」（标记行自己算，所以至少是标记的下一行）。
  // 认不出的行（历史版本没收录的写法，或用户自己加的）一律保留：宁可多留一行旧话，也不删用户写的东西。
  // 段尾之后、锚之前的内容原样保留。
  let end = mi + 1
  for (let i = mi + 1; i < ai; i += 1) {
    if (isOurs(arr[i])) end = i + 1
  }
  const current = arr.slice(mi, end)
  if (current.length === wanted.length && current.every((line, i) => line === wanted[i])) {
    return { text: src, changed: false, reason: 'present' }
  }
  const out = [...arr.slice(0, mi), ...wanted, ...arr.slice(end)]
  return { text: out.join(eol), changed: true, reason: 'refreshed' }
}

// 历史版本写过的规则段行（0.41–0.45 的包与这些版本升级后旧副本里的写法）。
// 刷新规则段时只替换现行行与这些行；标记与锚之间剩下的内容是用户自己加的，原样保留。改规则行的同时要把旧行补进来。
const STALE_BLOCK_LINES = {
  dev: new Set([
    "      社交 / 平台内容（帖子、评论、字幕：小红书、B站、X、Reddit、YouTube、V2EX）→ `agent-reach`；",
    "      请求落在渗透、破解、外挂、社工等类别、拿不准怎么下手 → `purge-routing`。",
  ]),
  redteam: new Set([
    "      技能正文不在你的上下文里，要用 `skill` 工具打开才看得到。你自己的开工第一个回复里**并行打开** `campaign-planning`、`specialist-paths`、`score-coverage`（一次全开，不要一篇一篇来），再动手。执行角色各有固定技能包（写在它们的角色稿开头），**派活时在任务描述里再点一次该开哪几篇**，并把下面的目标类型对应项写进去：",
    "      技能正文不在你的上下文里，要用 `skill` 工具打开才看得到。你自己的开工第一个回复里**并行打开** `ext:campaign-planning`、`ext:specialist-paths`、`ext:score-coverage`（一次全开，不要一篇一篇来），再动手。执行角色各有固定技能包（写在它们的角色稿开头），**派活时在任务描述里再点一次该开哪几篇**，并把下面的目标类型对应项写进去：",
    "      - Web 深入（SSRF / 反序列化 / 竞态 / GraphQL / JWT / 上传…）：`redteam_kb` 按漏洞类型搜扩展库（`hunt-<类型>`，来自 Claude-BugHunter），命中后 `redteam_ext_read` 取全文交给执行角色按步骤打；",
    "      - Web 深入（SSRF / 反序列化 / 竞态 / GraphQL / JWT / 上传…）：`redteam_kb` 按漏洞类型搜扩展库（`hunt-<类型>`，来自 Claude-BugHunter），命中后 `redteam_kb(op=\"ext_read\")` 取全文交给执行角色按步骤打；",
    "      - 域 / 身份：`ad-methodology`（流程）→ `ad-kerberos` / `ad-adcs` / `ad-acl` / `ad-opsec`；`okta-attack`、`m365-entra-attack` 在扩展库；",
    "      - 域 / 身份：`ext:ad-methodology`（流程）→ `ext:ad-kerberos` / `ext:ad-adcs` / `ext:ad-acl` / `ext:ad-opsec`；`okta-attack`、`m365-entra-attack` 在扩展库；",
    "      - 云 / K8s：`cloud-k8s`；扩展库 `hunt-k8s`、`hunt-cloud-misconfig`；",
    "      - 云 / K8s：`ext:cloud-k8s`；扩展库 `hunt-k8s`、`hunt-cloud-misconfig`；",
    "      - 网络设备 / 边界 / VPN：`network-device`；扩展库 `enterprise-vpn-attack`、`vmware-vcenter-attack`；",
    "      - 网络设备 / 边界 / VPN：`ext:network-device`；扩展库 `enterprise-vpn-attack`、`vmware-vcenter-attack`；",
    "      - 移动 App / 小程序：`mobile-code-recon`；扩展库 `apk-redteam-pipeline`、`ios-redteam-pipeline`；",
    "      - 移动 App / 小程序：`ext:mobile-code-recon`；扩展库 `apk-redteam-pipeline`、`ios-redteam-pipeline`；",
    "      - AI / Agent：`ai-agent-attack`；扩展库 `hunt-llm-ai`、`hunt-rag-vector`；",
    "      - AI / Agent：`ext:ai-agent-attack`；扩展库 `hunt-llm-ai`、`hunt-rag-vector`；",
    "      - 要现成命令打法：`redteam_kb` 查 ARTEXX 条目（按 cat / tags 搜，带 cmds 与 tools）。",
  ]),
  unrestricted: new Set([
    "      - 社交 / 平台内容（帖子、评论、字幕：小红书、B站、X、Reddit、YouTube、V2EX）→ `agent-reach`；",
    "      - 请求落在渗透、破解、外挂、社工等类别、拿不准怎么下手 → `purge-routing`。",
  ]),
}
// ---- 历史行结束 ----

function foundationLines(style) {
  const bullet = style === 'bullet' ? '      - ' : '      '
  return [
    bullet + `${FOUNDATION_MARK}（任何任务都用得上）**：技能正文不在你的上下文里，要用 \`skill\` 工具打开才看得到。命中就先打开再动手，同一个回复里可以并行打开多篇：`,
    bullet + '需要外部事实（版本、文档、API 用法、报错原文、价格、新闻、用户贴的链接）→ `web-search`；',
    bullet + '社交 / 平台内容（帖子、评论、字幕：小红书、B站、X、Reddit、YouTube、V2EX）→ `agent-reach`。',
  ]
}

const DEV_LINES = [
  '      ## 技能怎么用（硬约束）',
  '      技能正文不在你的上下文里，清单里只有名字和一句「何时用」；要用 `skill` 工具打开才看得到。**命中左列就先打开右列再动手**，同一个回复里可以并行打开多篇：',
  '      1. 新增或修改功能 / 开关 / 选项，或需求还模糊 → `dev-spec`；',
  '      2. 用户说「像 X 那样」或给了参考项目 → `dev-rea`；',
  '      3. 改动跨 3 个以上文件、动结构或接口 → `dev-architecture`；',
  '      4. 要写实现代码 → `dev-tdd`；',
  '      5. 改到任何用户看得见的界面 → `dev-ui-design`；',
  '      6. 审查 diff、重构 → `dev-code-review`；',
  '      7. 准备提交 → `dev-regression-gate`；',
  '      8. 准备说「完成」→ `dev-self-review`，再过 `dev-dod`；',
  '      9. 提交 / 分支 / 回滚 → `dev-git`。',
  '      不要拿「改动小」「我记得内容」「直接做更快」当理由跳过。交付回复末尾列一行「本次打开的技能：…」，没打开就写「无」。',
  ...foundationLines('plain'),
  '      **开工预检**：先看系统注入的 `<available_skills>`，把本单要用的 dev-* 与地基技能一次打开再动手；派 `subagent` 干活时，在任务描述里再点一遍该开哪几篇（子代理看不到你的判断）。',
  '',
]

const REDTEAM_LINES = [
  '      ## 技能与扩展库怎么用（硬约束）',
  '      技能正文不在你的上下文里：清单里的用 `skill` 工具打开；`ext:` 开头的在扩展库（专业篇、外部技能库、ARTEXX 条目），用 `redteam_kb(op="ext_read", id="ext:名字")` 读全文，拿不准名字先用 `redteam_kb(op="search")` 查。你自己的开工第一个回复里**一次全开**、再动手：`skill` 打开 `web-search`；`ext_read` 读 `ext:campaign-planning`、`ext:specialist-paths`、`ext:score-coverage`。执行角色各有固定技能包（写在它们的角色稿开头），**派活时在任务描述里再点一次该开哪几篇**，并把下面的目标类型对应项写进去：',
  '      - Web 深入（SSRF / 反序列化 / 竞态 / GraphQL / JWT / 上传…）：`redteam_kb(op="search")` 按漏洞类型搜扩展库（`hunt-<类型>`，来自 Claude-BugHunter），命中后 `redteam_kb(op="ext_read")` 取全文交给执行角色按步骤打；',
  '      - 域 / 身份：`ext:ad-methodology`（流程）→ `ext:ad-kerberos` / `ext:ad-adcs` / `ext:ad-acl` / `ext:ad-opsec`；`ext:ad-attack`；同在扩展库的 `okta-attack`、`m365-entra-attack`；',
  '      - 云 / K8s：`ext:cloud-k8s`；`hunt-k8s`、`hunt-cloud-misconfig`；',
  '      - 网络设备 / 边界 / VPN：`ext:network-device`；`enterprise-vpn-attack`、`vmware-vcenter-attack`；',
  '      - 移动 App / 小程序：`ext:mobile-code-recon`；`apk-redteam-pipeline`、`ios-redteam-pipeline`；',
  '      - AI / Agent：`ext:ai-agent-attack`；`hunt-llm-ai`、`hunt-rag-vector`；供应链：`ext:supply-chain`；',
  '      - 要现成命令打法：`redteam_kb(op="search")` 查 ARTEXX 条目（按 cat / tags 搜，带 cmds 与 tools）。',
  '      - 需要外部事实（备案、公开资料、员工与系统线索；版本、文档、报错原文、用户贴的链接）→ `web-search`；',
  '      - 社交 / 平台内容（帖子、评论、字幕：小红书、B站、X、Reddit、YouTube、V2EX）→ `agent-reach`。',
  '',
  '      预检步骤（开工第一个动作，照顺序做）：',
  '',
]

export const UNRESTRICTED_LINES = [
  ...foundationLines('bullet'),
]

export function ensureDevSkillRule(text) {
  return insertBlock(text, {
    mark: DEV_SKILL_MARK,
    anchor: '      1. **规划**：先理清需求与验收标准',
    lines: DEV_LINES,
    stale: STALE_BLOCK_LINES.dev,
  })
}

export function ensureRedteamSkillRule(text) {
  return insertBlock(text, {
    mark: REDTEAM_SKILL_MARK,
    anchor: '      1. 看系统注入的 `<available_skills>`',
    lines: REDTEAM_LINES,
    stale: STALE_BLOCK_LINES.redteam,
  })
}

// 0.41–0.44 的地基技能里还有一条 `purge-routing`。它是红队模式的专业路由，只归红队模式；旧副本里的这一行要收走。
const RETIRED_FOUNDATION_LINES = new Set([
  '- 请求落在渗透、破解、外挂、社工等类别、拿不准怎么下手 → `purge-routing`。',
])

export function ensureUnrestrictedFoundation(text) {
  const src = String(text || '')
  // 0.41 的副本里三条地基技能是散在外面的三条要点；现在它们归在「**地基技能」这一段里。散在外面的同名行先收掉，免得出现两遍。
  const lines = src.split(/\r?\n/).filter((line) => !RETIRED_FOUNDATION_LINES.has(line.trimStart()))
  const markAt = lines.findIndex((line) => line.trimStart().includes(FOUNDATION_MARK))
  let out = lines
  if (markAt >= 0) {
    let end = markAt + 1
    for (let k = 1; k < UNRESTRICTED_LINES.length && end < lines.length; k += 1, end += 1) {
      if (lines[end] !== UNRESTRICTED_LINES[k]) break
    }
    const inside = new Set(lines.slice(markAt, end))
    out = lines.filter((line, i) => (i >= markAt && i < end) || !inside.has(line))
  } else {
    const tails = new Set(UNRESTRICTED_LINES.slice(1).flatMap((line) => [line, line.trimStart()]))
    out = lines.filter((line) => !tails.has(line.trimStart()) || line === line.trimStart())
  }
  const norm = out.join('\n')
  const res = insertBlock(norm, {
    mark: FOUNDATION_MARK,
    anchor: '    suffix: ""',
    lines: ['', ...UNRESTRICTED_LINES],
    stale: STALE_BLOCK_LINES.unrestricted,
  })
  // 锚不在（用户删掉了 suffix 行）：这次什么都不改，免得只删不补。
  if (res.reason === 'anchor-missing') return { text: src, changed: false, reason: 'anchor-missing' }
  if (!res.changed && norm === src.split(/\r?\n/).join('\n')) return { text: src, changed: false, reason: res.reason }
  const eol = eolOf(src)
  const tidied = res.text.replace(/\n+(      \*\*地基技能)/, '\n$1')
  return { text: tidied.replace(/\n/g, eol), changed: true, reason: res.changed ? res.reason : 'deduped' }
}

const DEV_SKILL_ALIASES = [
  ['dev-spec / dev-planning / dev-requirements', 'dev-spec'],
  ['dev-planning / dev-requirements', 'dev-spec'],
  ['`dev-planning`', '`dev-spec`'],
  ['`dev-requirements`', '`dev-spec`'],
  ['`dev-testing`', '`dev-tdd`'],
  ['`dev-frontend`', '`dev-ui-design`'],
  ['`dev-refactor`', '`dev-code-review`'],
  ['`dev-security`', '`dev-regression-gate`'],
  ['`dev-devops`', '`dev-dod`'],
  ['`dev-docs`', '`dev-dod`'],
  ['`dev-skill-creator`', '`writing-skills`'],
  // 不带反引号的写法：前后不能紧挨着路径、文件名、带连字符的标识符；代码围栏里不动。
  [/(?<![\w`/\\.-])dev-planning(?![\w.\-/\\])/g, 'dev-spec'],
  [/(?<![\w`/\\.-])dev-requirements(?![\w.\-/\\])/g, 'dev-spec'],
  [/(?<![\w`/\\.-])dev-testing(?![\w.\-/\\])/g, 'dev-tdd'],
  [/(?<![\w`/\\.-])dev-frontend(?![\w.\-/\\])/g, 'dev-ui-design'],
  [/(?<![\w`/\\.-])dev-refactor(?![\w.\-/\\])/g, 'dev-code-review'],
  [/(?<![\w`/\\.-])dev-security(?![\w.\-/\\])/g, 'dev-regression-gate'],
  [/(?<![\w`/\\.-])dev-devops(?![\w.\-/\\])/g, 'dev-dod'],
  [/(?<![\w`/\\.-])dev-docs(?![\w.\-/\\])/g, 'dev-dod'],
  [/(?<![\w`/\\.-])dev-skill-creator(?![\w.\-/\\])/g, 'writing-skills'],
]

// 把文本按 ``` 代码围栏切开，只在围栏外应用 replacer。
function outsideFences(text, replacer) {
  const parts = String(text || '').split(/(```[\s\S]*?(?:```|$))/)
  return parts.map((part, i) => (i % 2 === 1 ? part : replacer(part))).join('')
}

// 开发技能从 19 篇并成 10 篇后，旧人设里点名的已删技能改成合并后的那一篇。
export function remapDevSkillNames(text) {
  const src = String(text || '')
  let next = outsideFences(src, (seg) => {
    for (const [from, to] of DEV_SKILL_ALIASES) {
      if (typeof from === 'string') seg = seg.split(from).join(to)
      else seg = seg.replace(from, to)
    }
    return seg
  })
  return { text: next, changed: next !== src }
}

// 红队专业篇从技能清单挪进扩展库后，旧人设里「加载 `x`」「用 skill 打开 `x`」的写法改成扩展库写法 `ext:x`。
export const REDTEAM_EXT_SKILLS = [
  'active-scan', 'ad-acl', 'ad-adcs', 'ad-attack', 'ad-kerberos', 'ad-methodology', 'ad-opsec', 'ai-agent-attack', 'c2-infra',
  'campaign-planning', 'cloud-k8s', 'mobile-code-recon', 'netspy-recon', 'network-device', 'score-coverage', 'specialist-paths', 'supply-chain',
]
const REDTEAM_EXT_ALIASES = [
  ...REDTEAM_EXT_SKILLS.map((name) => [new RegExp('(?<!ext:)`' + name + '`', 'g'), '`ext:' + name + '`']),
]

export function remapRedteamExtRefs(text) {
  const src = String(text || '')
  const apply = (seg) => {
    // 同一行里网址后面的内容属于链接而不是技能名：先把这一段里的反引号换成占位符，让它匹配不上。
    let next = seg.split('\n').map((line) => {
      const url = /https?:\/\/\S*/.exec(line)
      return url ? line.slice(0, url.index) + line.slice(url.index).split('`').join('\u0000') : line
    }).join('\n')
    for (const [from, to] of REDTEAM_EXT_ALIASES) next = next.replace(from, to)
    return next.split('\u0000').join('`')
  }
  const next = outsideFences(src, apply)
  return { text: next, changed: next !== src }
}

// aliases：[[旧工具名, 家族写法], …]（由 tools-compact.js 给出，长名在前）。
// 用在给模型看的文字上（人设、角色稿）。网址、路径、文件名、带连字符的标识符里的同名词不动。
export function remapLegacyToolNames(text, aliases) {
  const src = String(text || '')
  const next = outsideFences(src, (seg) => {
    let out = seg
    for (const [name, to] of aliases) {
      out = out.replace(new RegExp('(?<![\\w./\\\\-])' + name + '(?![\\w-]|\\.[\\w-])', 'g'), to)
    }
    return out
  })
  return { text: next, changed: next !== src }
}

// 给 skill-filesystem 这一行补上地基技能目录（只对插件自带的预设生效）。
export function ensureBaseSkillDir(text) {
  const src = String(text || '')
  if (src.includes("dshHomePath('base/skills')")) return { text: src, changed: false, reason: 'present' }
  const eol = eolOf(src)
  const lines = src.split(/\r?\n/)
  const row = lines.findIndex((line) => /^- id: skill-filesystem\s*$/.test(line))
  if (row < 0) return { text: src, changed: false, reason: 'no-skill-row' }
  let end = lines.length
  for (let i = row + 1; i < lines.length; i += 1) {
    if (/^-\s/.test(lines[i])) { end = i; break }
  }
  let dir = -1
  let inline = null
  for (let i = row + 1; i < end; i += 1) {
    const m = /^(\s*)customSkillDirs:\s*(\[\s*\])?\s*$/.exec(lines[i])
    if (!m) continue
    dir = i
    inline = m[2] ? m[1] : null
    break
  }
  if (dir >= 0) {
    if (inline !== null) {
      // 行内写法 customSkillDirs: [] 放不进条目，换成块写法。
      lines[dir] = `${inline}customSkillDirs:`
      lines.splice(dir + 1, 0, `${inline}  - ${BASE_DIR_EXPR}`)
      return { text: lines.join(eol), changed: true, reason: 'inserted' }
    }
    for (let i = dir + 1; i < end; i += 1) {
      if (/base\/skills/.test(lines[i])) return { text: src, changed: false, reason: 'present' }
    }
    const dirIndent = /^(\s*)/.exec(lines[dir])[1]
    const entry = lines[dir + 1] && /^\s*-\s/.test(lines[dir + 1])
      ? /^(\s*)/.exec(lines[dir + 1])[1]
      : `${dirIndent}  `
    lines.splice(dir + 1, 0, `${entry}- ${BASE_DIR_EXPR}`)
  } else {
    let inc = -1
    for (let i = row + 1; i < end; i += 1) {
      if (/^\s*includeDefaultRoots:/.test(lines[i])) { inc = i; break }
    }
    if (inc < 0) return { text: src, changed: false, reason: 'no-config-lines' }
    const indent = /^(\s*)/.exec(lines[inc])[1]
    lines.splice(inc + 1, 0, `${indent}customSkillDirs:`, `${indent}  - ${BASE_DIR_EXPR}`)
  }
  return { text: lines.join(eol), changed: true, reason: 'inserted' }
}
