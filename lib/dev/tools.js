/**
 * dsh-purge-pro 软件开发模式工具集（dev）
 *
 * 这些只是 `tools` 注册形态的模型工具，读的是 host 平面的 `ctx.dev`
 * （由 dsh-purge-pro/dev 发布）——即 `lib/dev/store.js` 的台账库。
 *
 * 台账纪律：项目/任务/缺陷/审查/产物都要能追溯（tool 名 + 结论）。
 */
import { createRequire } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DevStore, devStore, devDataDir, SPEC_STATUS } from './store.js'
import { DEV_REA_KB, DEV_REA_RECIPES, DEV_REA_BINS } from './rea-bridge.js'
import { probeExecutable } from '../rev/env.js'

/** link 源码不在 profile node_modules 内时，直接 import `@deepseek-ai/dsh-tools`
 *  会解析失败 → 预设的 fiber 变 undefined（never started）→ 下拉里消失。
 *  这里在运行时用 dsh / profile 路径做 createRequire 兜底。 */
function addCandidate(list, pkg) {
  if (!pkg) return
  const norm = String(pkg).replace(/\\/g, '/')
  if (!list.includes(norm)) list.push(norm)
}

function considerBin(list, bin) {
  if (!bin) return
  let text = String(bin).replace(/\\/g, '/')
  try { text = realpathSync(bin).replace(/\\/g, '/') } catch { /* 解析不了就用原路径 */ }
  const needle = '/node_modules/@deepseek-ai/dsh/'
  const at = text.lastIndexOf(needle)
  if (at >= 0) addCandidate(list, text.slice(0, at + needle.length - 1) + '/package.json')
  const nm = text.lastIndexOf('/node_modules/')
  if (nm >= 0) addCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const dir = dirname(text)
  addCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

function loadDefineTool() {
  const candidates = []
  try { considerBin(candidates, process.argv[1]) } catch { /* ignore */ }
  const homes = [process.env.DSH_HOME, join(homedir(), '.dsh')].filter(Boolean)
  for (const home of homes) {
    addCandidate(candidates, join(home, 'package.json'))
    for (const profile of ['web', 'desktop', 'default']) {
      addCandidate(candidates, join(home, 'profiles', profile, 'package.json'))
      addCandidate(candidates, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  addCandidate(candidates, join(process.cwd(), 'package.json'))
  addCandidate(candidates, process.env.DSH_PURGE_HOST_PKG)
  for (const pkg of candidates) {
    try {
      if (!pkg || !existsSync(pkg)) continue
      const mod = createRequire(pkg)('@deepseek-ai/dsh-tools')
      const fn = mod && (mod.defineTool || (mod.default && mod.default.defineTool))
      if (typeof fn === 'function') return fn
    } catch { /* try next */ }
  }
  throw new Error('dsh-purge-pro/dev/tools: cannot resolve @deepseek-ai/dsh-tools from host')
}

let cachedDefineTool = null
let defineToolError = null

function resolveDefineTool() {
  if (cachedDefineTool !== null) return cachedDefineTool
  try {
    cachedDefineTool = loadDefineTool()
    defineToolError = null
  } catch (error) {
    defineToolError = error
    throw error
  }
  return cachedDefineTool
}

/** 与宿主 defineTool 同签名的门面：只在被调用时解析，解析失败才抛。 */
function defineTool(options) {
  return resolveDefineTool()(options)
}

/** Cordis 插件名。 */
export const name = 'dsh-purge-pro-dev-tools'

/** 硬依赖工具注册表；`dev` 在 host 平面由 store 发布，预设域内用软取。 */
export const inject = ['tools']

/** 工具结果的文本化（宿主内容块统一转纯文本）。 */
const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

/** 结构化错误包装：把抛出的异常转成工具可读结果。 */
function withStructuredErrors(definition) {
  const inner = definition.execute
  definition.execute = async (args, exec) => {
    try {
      return await inner(args, exec)
    } catch (error) {
      return JSON.stringify({ ok: false, error: String(error && error.message ? error.message : error) }, null, 2)
    }
  }
  return definition
}

/**
 * 注册全部 dev 工具。
 *
 * 与红队一致：先软取 store（`ctx.dev` / `ctx.get('dev')`），拿不到就降级，
 * 不让可选子系统把整份「软件开发模式」预设打成 never started。
 */
export function apply(ctx) {
  let store = null
  try { store = ctx.dev ?? ctx.get('dev') } catch { store = null }
  if (!store || typeof store.openProject !== 'function') {
    try { store = devStore() } catch (error) {
      ctx.logger?.warn?.(`dev-tools: ${String(error && error.message ? error.message : error)} — 开发工具未注册（其余工具照常工作）`)
      return
    }
  }

  try {
    resolveDefineTool()
  } catch (error) {
    ctx.logger?.warn?.(`dev-tools: ${String(error && error.message ? error.message : error)} — 开发工具未注册（预设其余部分照常工作）`)
    return
  }

  const reg = (definition) => ctx.tools.register(withStructuredErrors(defineTool(definition)))

  // ---- 项目 ----
  reg({
    name: 'dev_project_open',
    description: '创建或打开一个开发项目台账，返回项目 id。后续任务、缺陷、审查、产物都按该项目 id 归档。开工先建项目。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id（slug），例如 shop-cart 或 cli-tool' },
      name: { type: 'string', description: '项目名，缺省用 project_id' },
      description: { type: 'string', description: '一句话说明项目目标' },
      status: { type: 'string', description: 'active | done | blocked | archived，默认 active' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const project = store.openProject(args.project_id, {
        name: args.name, description: args.description, status: args.status,
      })
      return JSON.stringify({ ok: true, project_id: project.id, project, hint: '接下来 dev_task_add 拆任务、dev_artifact_add 记产物' }, null, 2)
    },
  })

  reg({
    name: 'dev_project_list',
    description: '列出开发项目台账（按最近更新排序）。',
    parameters: {
      limit: { type: 'integer', description: '最多返回几条，默认 100' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const rows = store.listProjects({ limit: args.limit })
      return JSON.stringify({ ok: true, projects: rows, count: rows.length }, null, 2)
    },
  })

  // ---- 任务 ----
  reg({
    name: 'dev_task_add',
    description: '在项目下加一个开发任务（todo/doing/done/blocked），拆解计划用。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      title: { type: 'string', required: true, description: '任务标题（做什么）' },
      description: { type: 'string', description: '任务详情/验收标准' },
      status: { type: 'string', description: 'todo | doing | done | blocked，默认 todo' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = store.addTask(args.project_id, { title: args.title, description: args.description, status: args.status })
      return JSON.stringify({ ok: true, task }, null, 2)
    },
  })

  reg({
    name: 'dev_task_set',
    description: '更新任务状态。做完用 status=done；卡住用 status=blocked。',
    parameters: {
      task_id: { type: 'integer', required: true, description: '任务 id' },
      status: { type: 'string', required: true, description: 'todo | doing | done | blocked' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = store.setTaskStatus(args.task_id, args.status)
      return JSON.stringify({ ok: true, task }, null, 2)
    },
  })

  reg({
    name: 'dev_task_list',
    description: '列出项目下的任务，可按状态过滤。',
    parameters: {
      project_id: { type: 'string', description: '项目 id，缺省列全部' },
      status: { type: 'string', description: 'todo | doing | done | blocked' },
      limit: { type: 'integer', description: '最多返回几条，默认 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const rows = store.listTasks(args.project_id, { status: args.status, limit: args.limit })
      return JSON.stringify({ ok: true, tasks: rows, count: rows.length }, null, 2)
    },
  })

  // ---- 缺陷 ----
  reg({
    name: 'dev_issue_add',
    description: '在项目下记一个缺陷（bug/风险），severity ∈ low|medium|high|critical。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      title: { type: 'string', required: true, description: '缺陷标题（什么问题）' },
      severity: { type: 'string', description: 'low | medium | high | critical，默认 medium' },
      note: { type: 'string', description: '复现步骤/影响/定位' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const issue = store.addIssue(args.project_id, { title: args.title, severity: args.severity, note: args.note })
      return JSON.stringify({ ok: true, issue }, null, 2)
    },
  })

  reg({
    name: 'dev_issue_close',
    description: '关闭一个缺陷（标记已修复），可补一条修复说明。',
    parameters: {
      issue_id: { type: 'integer', required: true, description: '缺陷 id' },
      note: { type: 'string', description: '修复说明/验证方式' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const issue = store.closeIssue(args.issue_id, args.note)
      return JSON.stringify({ ok: true, issue }, null, 2)
    },
  })

  // ---- 审查 ----
  reg({
    name: 'dev_review_add',
    description: '记录一条代码审查发现。severity ∈ blocker（不修不能合）| suggestion（更好但不挡路）| question（请教）。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      severity: { type: 'string', description: 'blocker | suggestion | question，默认 suggestion' },
      title: { type: 'string', required: true, description: '发现标题' },
      note: { type: 'string', description: '位置 + 问题 + 为什么是问题 + 建议改法' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const review = store.addReview(args.project_id, { severity: args.severity, title: args.title, note: args.note })
      return JSON.stringify({ ok: true, review }, null, 2)
    },
  })

  // ---- 产物 ----
  reg({
    name: 'dev_artifact_add',
    description: '登记一个开发产物（文件/命令/结果），路径 + 类型 + 说明，留证据用。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      path: { type: 'string', required: true, description: '产物路径或命令' },
      kind: { type: 'string', description: 'file | command | test-result | doc | other' },
      note: { type: 'string', description: '一句话说明这个产物证明什么' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const artifact = store.addArtifact(args.project_id, { path: args.path, kind: args.kind, note: args.note })
      return JSON.stringify({ ok: true, artifact }, null, 2)
    },
  })

  // ---- 提交（Git 版本管理） ----
  reg({
    name: 'dev_commit_add',
    description: '在项目下记一次 Git 提交（hash/branch/message/改动文件数/作者）。跑完 git commit 后调它把这次提交归档，别漏记，否则 git 历史与台账对不上。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      hash: { type: 'string', required: true, description: 'commit hash（git rev-parse --short HEAD 或完整 hash）' },
      branch: { type: 'string', description: '分支名，例如 feat/login 或 main' },
      message: { type: 'string', description: 'commit message 标题' },
      files_changed: { type: 'integer', description: '本次改动文件数（git show --stat 里的 files changed）' },
      author: { type: 'string', description: '提交者（git config user.name）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const commit = store.addCommit(args.project_id, {
        hash: args.hash, branch: args.branch, message: args.message,
        files_changed: args.files_changed, author: args.author,
      })
      return JSON.stringify({ ok: true, commit, hint: '提交已归档；继续下一步任务，完成后再次 commit' }, null, 2)
    },
  })

  reg({
    name: 'dev_commit_list',
    description: '列出项目下的 Git 提交记录（按时间倒序），核对开发进度与提交历史是否一致。',
    parameters: {
      project_id: { type: 'string', description: '项目 id，缺省列全部' },
      limit: { type: 'integer', description: '最多返回几条，默认 200' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const rows = store.listCommits(args.project_id, { limit: args.limit })
      return JSON.stringify({ ok: true, commits: rows, count: rows.length }, null, 2)
    },
  })

  // ---- 需求规格（许愿 → 可验收）----
  reg({
    name: 'dev_spec_save',
    description: '把用户「许愿式」需求写成结构化规格并存档（version 自增）。返回 missing/vague/ready：还缺什么、哪条没法验收。预设里 ready=true 且 confirmed 才允许开工写代码。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
      raw_request: { type: 'string', description: '用户原话（照抄，不要改写）' },
      problem: { type: 'string', description: '要解决什么问题：谁在什么场景下卡住了' },
      users: { type: 'array', items: { type: 'string' }, description: '谁会用它（角色，不是人名）' },
      jobs: { type: 'array', items: { type: 'string' }, description: '用户要完成的事，动词开头，至少 2 条' },
      must: { type: 'array', items: { type: 'string' }, description: '必须有的功能，每条都要能被观察，至少 2 条' },
      must_not: { type: 'array', items: { type: 'string' }, description: '明确不做的（范围控制）' },
      acceptance: { type: 'array', items: { type: 'string' }, description: '验收标准，条数不少于 must；每条是可执行或可观察的结果' },
      unknowns: { type: 'array', description: '还不确定的点：[{q, assumption}]，assumption 是你替用户做的假设' },
      out_of_scope: { type: 'string', description: '本次明确不碰的东西' },
      status: { type: 'string', description: 'draft | confirmed（用户点过「就这样做」才 confirmed）' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const res = store.saveSpec(args.project_id, args)
      return JSON.stringify(res, null, 2)
    },
  })

  reg({
    name: 'dev_spec_get',
    description: '读项目当前的需求规格（含 version/status 与解析后的数组字段）。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const spec = store.getSpec(args.project_id)
      return JSON.stringify({ ok: true, exists: Boolean(spec), spec }, null, 2)
    },
  })

  reg({
    name: 'dev_spec_check',
    description: '规格体检：还缺哪些项、哪些词无法验收、能不能开工（ready）、用户是否确认过（confirmed）。开工前必跑。',
    parameters: {
      project_id: { type: 'string', required: true, description: '项目 id' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      return JSON.stringify(store.specCheck(args.project_id), null, 2)
    },
  })

  // ---- 参考实现分析（REA）----
  reg({
    name: 'dev_rea_status',
    description: '检查 REA 参考实现分析链是否可用（rea/npx/node 在不在），并给安装与降级路径。用户只会许愿、说不清功能时用它拆参考软件。',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      const bins = DEV_REA_BINS.map((b) => {
        const p = probeExecutable(b)
        return { bin: b, installed: Boolean(p && p.installed), path: (p && p.path) || '' }
      })
      const ready = bins.some((b) => b.bin === 'rea' && b.installed)
      return JSON.stringify({
        ok: true,
        ready,
        bins,
        kb: DEV_REA_KB.map((k) => ({ id: k.id, title: k.title })),
        recipes: DEV_REA_RECIPES.map((r) => ({ id: r.id, title: r.title })),
        install: ready ? '' : 'npm i -g rea-agents（装不上就走降级：Electron 解 app.asar、APK 用 apktool、native 用 strings）',
        hint: '用 dev_rea_recipe 取配方，拿 {target} 指向参考软件后直接执行',
      }, null, 2)
    },
  })

  reg({
    name: 'dev_rea_recipe',
    description: '取「读参考实现」的可执行配方（拆 Electron/APK/原生，或与自己的规格对齐）。返回逐步命令，{target} 换成参考软件路径后可直接跑。',
    parameters: {
      id: { type: 'string', description: '配方 id；不给就列全部' },
      target: { type: 'string', description: '参考软件路径（安装目录或安装包），用于回填 {target}' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const id = String(args.id || '').trim()
      if (!id) {
        return JSON.stringify({ ok: true, recipes: DEV_REA_RECIPES.map((r) => ({ id: r.id, title: r.title, goal: r.goal })) }, null, 2)
      }
      const r = DEV_REA_RECIPES.find((x) => x.id === id)
      if (!r) return JSON.stringify({ ok: false, error: `没有配方 ${id}`, available: DEV_REA_RECIPES.map((x) => x.id) }, null, 2)
      const target = String(args.target || '{target}')
      const steps = r.steps.map((s) => ({ cmd: String(s.cmd).split('{target}').join(target), note: s.note || '' }))
      return JSON.stringify({ ok: true, recipe: { ...r, steps }, hint: '拿到清单后写进 dev_spec_save 的 jobs/must/acceptance' }, null, 2)
    },
  })

  // ---- 汇总 ----
  reg({
    name: 'dev_stats',
    description: '开发台账统计：项目/任务（含完成数）/缺陷（含未关闭数）/审查/产物计数。',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute() {
      const stats = store.stats()
      return JSON.stringify({ ok: true, stats }, null, 2)
    },
  })
}

/** 台账库根目录（供外部查询）。 */
export function devRoot() {
  return devDataDir()
}

/** 供自检/面板用的构造器。 */
export function openDevStore(root) {
  return new DevStore(root)
}
