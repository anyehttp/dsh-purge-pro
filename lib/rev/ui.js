import { envStatus, missingSummary, PLATFORM_NAMES } from './env.js'
import { kbSearch, listKb, formatKb } from './kb.js'
import { listRecipes, getRecipe, searchRecipes, formatRecipe, formatRecipeList } from './recipes.js'
import { listArsenal, getArsenal, dumpArsenal } from './arsenal.js'
import { revDataDir } from './store-core.js'
import {
  listRevPlaybooks, getRevPlaybook, matchRevPlaybooks,
  startRevPlaybookRun, advanceRevPlaybookRun, revPlaybookRunState, listActiveRevRuns,
  formatRevPlaybookList, formatRevPlaybook, formatRevRunState,
} from './playbook.js'

export const name = 'dsh-purge-pro-rev-ui'

export const inject = ['rev', 'webServer']

const MAX_BODY = 512 * 1024

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  let overflow = false
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      overflow = true
      chunks.length = 0
      continue
    }
    if (!overflow) chunks.push(chunk)
  }
  if (overflow) {
    const error = new Error(`request body too large (> ${MAX_BODY} bytes)`)
    error.statusCode = 413
    throw error
  }
  return Buffer.concat(chunks).toString('utf8')
}

function splitHostOf(value) {
  const raw = String(value || "").trim().toLowerCase()
  if (!raw) return ""
  try { return new URL(`http://${raw}`).host } catch { return raw }
}

function sameHost(a, b) {
  const x = splitHostOf(a)
  const y = splitHostOf(b)
  return x.length > 0 && x === y
}

function isLoopbackHost(name) {
  return /^(127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/i.test(String(name || ""))
}

function originAllowed(req) {
  const headers = req.headers || {}
  const host = String(headers.host || "").trim()
  const origin = String(headers.origin || "").trim()
  const site = String(headers["sec-fetch-site"] || "").toLowerCase()
  const remote = String((req.socket && req.socket.remoteAddress) || "")
  if (isLoopbackHost(remote) && (!origin || /^(app|file|blob|data|about|chrome-extension|moz-extension|tauri|capacitor|ionic|dsh-app):/i.test(origin))) return true
  if (!origin || origin === "null") return site !== "cross-site"
  let originHost = ""
  try { originHost = new URL(origin).host } catch { return false }
  return sameHost(originHost, host)
}

function storeOf(ctx) {
  try {
    const s = ctx.rev ?? ctx.get('rev')
    if (s && typeof s.openTarget === 'function') return s
  } catch { /* without inject */ }
  return null
}

function handleOp(ctx, store, request) {
  const op = String(request.op || '').trim()
  switch (op) {
    case 'ping':
      return { ok: true, service: 'rev', db: true }

    case 'stats':
      return { ok: true, stats: store.stats() }

    case 'targets':
      return { ok: true, targets: store.listTargets({ limit: Number(request.limit) || 200 }) }

    case 'target':
      if (!request.id) return { ok: false, error: '需要 id' }
      return { ok: true, overview: store.targetOverview(String(request.id)) }

    case 'findings':
      if (!request.id) return { ok: false, error: '需要 id' }
      return { ok: true, findings: store.listFindings(String(request.id), { limit: Number(request.limit) || 200 }) }

    case 'search':
      return { ok: true, findings: store.searchFindings(String(request.q || ''), { limit: Number(request.limit) || 50 }) }

    case 'patches':
      if (!request.id) return { ok: false, error: '需要 id' }
      return { ok: true, patches: store.listPatches(String(request.id), { limit: Number(request.limit) || 200 }) }

    case 'steps':
      if (!request.id) return { ok: false, error: '需要 id' }
      return { ok: true, steps: store.listSteps(String(request.id), { limit: Number(request.limit) || 200 }) }

    case 'artifacts':
      if (!request.id) return { ok: false, error: '需要 id' }
      return { ok: true, artifacts: store.listArtifacts(String(request.id), { limit: Number(request.limit) || 200 }) }

    case 'env': {
      const rows = envStatus(store, { platform: request.platform })
      return { ok: true, platforms: PLATFORM_NAMES, rows, missing: missingSummary(rows) }
    }

    case 'kb': {
      const entries = request.q ? kbSearch(String(request.q), { category: request.category, platform: request.platform, limit: Number(request.limit) || 10 }) : listKb({ category: request.category, platform: request.platform })
      return { ok: true, entries, text: formatKb(entries) }
    }

    case 'playbooks': {
      const db = store.kb()
      const rows = request.match ? matchRevPlaybooks(db, request.facts || {}) : listRevPlaybooks(db, { category: request.category, q: request.q, limit: Number(request.limit) || 50 })
      return { ok: true, playbooks: rows, text: request.match ? JSON.stringify(rows, null, 2) : formatRevPlaybookList(rows) }
    }

    case 'playbook': {
      if (!request.id) return { ok: false, error: '需要 id' }
      const pb = getRevPlaybook(store.kb(), String(request.id))
      if (!pb) return { ok: false, error: `未找到战法 ${request.id}` }
      return { ok: true, playbook: pb, text: formatRevPlaybook(pb) }
    }

    case 'run-start': {
      if (!request.id) return { ok: false, error: '需要 id（战法 id）' }
      const res = startRevPlaybookRun(store.kb(), String(request.target_id || ''), String(request.id), { notes: request.notes, auto: request.auto })
      return { ok: true, run: res, text: formatRevRunState(revPlaybookRunState(store.kb(), res.run_id)) }
    }

    case 'run-advance': {
      const res = advanceRevPlaybookRun(store.kb(), Number(request.run_id), { status: request.status || 'done', note: request.note })
      if (!res.ok) return { ok: false, error: res.error }
      return { ok: true, run: res, text: formatRevRunState(revPlaybookRunState(store.kb(), Number(request.run_id))) }
    }

    case 'run-state': {
      const state = revPlaybookRunState(store.kb(), Number(request.run_id))
      if (!state) return { ok: false, error: 'run 不存在' }
      return { ok: true, state, text: formatRevRunState(state) }
    }

    case 'runs':
      return { ok: true, runs: listActiveRevRuns(store.kb(), String(request.target_id || ''), Number(request.limit) || 20) }


    case 'recipes': {
      const items = request.q
        ? searchRecipes(String(request.q), { platform: request.platform, limit: Number(request.limit) || 20 })
        : listRecipes({ platform: request.platform, tag: request.tag, q: request.q, limit: Number(request.limit) || 100 })
      return { ok: true, recipes: items, text: formatRecipeList(items) }
    }

    case 'recipe': {
      if (!request.id) return { ok: false, error: '需要 id（配方 id）' }
      const r = getRecipe(String(request.id))
      if (!r) return { ok: false, error: `未找到配方 ${request.id}` }
      return { ok: true, recipe: r, text: formatRecipe(r) }
    }

    case 'arsenal': {
      const items = listArsenal({ lang: request.lang, q: request.q })
      return { ok: true, dir: revDataDir() + '/arsenal', items }
    }

    case 'arsenal-dump': {
      const ids = Array.isArray(request.ids) && request.ids.length ? request.ids : (request.id ? [String(request.id)] : null)
      const res = dumpArsenal(revDataDir(), ids)
      return { ok: true, ...res }
    }

    default:
      return undefined
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/rev/api',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'POST only' })
        return
      }
      if (!originAllowed(req)) {
        sendJson(res, 403, { ok: false, error: 'cross-origin request rejected' })
        return
      }
      let request
      try {
        const raw = await readBody(req)
        request = raw.trim() ? JSON.parse(raw) : {}
      } catch (error) {
        const code = Number(error?.statusCode) || 400
        const detail = error && error.message ? error.message : String(error)
        sendJson(res, code, { ok: false, error: code === 413 ? detail : `请求体不是合法 JSON：${detail}` })
        return
      }
      const store = storeOf(ctx)
      if (!store) {
        sendJson(res, 409, { ok: false, error: '逆向台账未就绪：需要 Node >= 22.5 的内置 node:sqlite' })
        return
      }
      try {
        const result = handleOp(ctx, store, request)
        if (result === undefined) {
          sendJson(res, 400, { ok: false, error: `未知 op：${String(request.op || '')}（可用 ping/stats/targets/target/findings/search/patches/steps/artifacts/env/kb/playbooks/playbook/run-start/run-advance/run-state/runs）` })
          return
        }
        sendJson(res, 200, result)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
      }
    },
  }))
}

export default { name, inject, apply }