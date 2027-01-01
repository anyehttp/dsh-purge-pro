import { isRedteamPresetId, isRedteamSession } from '../identity.js'

const checked = new WeakSet()
const CHECKED_CAP = 2000
let checkedCount = 0

function eventsOf(session) {
  const out = []
  try {
    if (typeof session?.snapshotEvents === 'function') {
      const got = session.snapshotEvents()
      if (Array.isArray(got)) out.push(...got)
    }
  } catch { /* 读不到历史就退回 session.events */ }
  try {
    if (Array.isArray(session?.events)) out.push(...session.events)
  } catch { /* 没有事件数组 */ }
  return out
}

function hasTeamModeEvent(session) {
  return eventsOf(session).some((event) => event && event.type === 'team/mode')
}

function presetKnown(session) {
  const header = session?.header
  if (!header) return false
  if (String(header.agentPreset || '').trim()) return true
  return eventsOf(session).some((event) => event && event.type === 'agent-preset/selected')
}

function isRootSession(session) {
  const header = session?.header
  if (!header) return true
  const origin = String(header.origin || '').toLowerCase()
  if (origin === 'subagent' || origin === 'teammate' || origin === 'delegate') return false
  return Number(header.delegationDepth ?? 0) <= 0
}

export function ensureRedteamTeamMode(session, check) {
  if (!session || typeof session.append !== 'function') return 'skip-no-session'
  if (hasTeamModeEvent(session)) {
    markChecked(session)
    return 'skip-already'
  }
  if (checked.has(session)) return 'skip-already'
  let redteam = false
  try {
    redteam = check ? check({ agent: { session } }) : isRedteamSession({ agent: { session } })
  } catch {
    redteam = false
  }
  if (!redteam) {
    if (!presetKnown(session)) return 'skip-unknown-preset'
    return 'skip-not-redteam'
  }
  if (!isRootSession(session)) {
    markChecked(session)
    return 'skip-not-root'
  }
  markChecked(session)
  try {
    session.append('team/mode', { enabled: true })
    return 'enabled'
  } catch {
    return 'error'
  }
}

export function forgetTeamModeCheck(session) {
  try { checked.delete(session) } catch { /* ignore */ }
}

function hostUsesTeamGate(ctx) {
  try {
    const team = typeof ctx?.get === 'function' ? ctx.get('agentTeams') : ctx?.agentTeams
    if (team === void 0 || team === null) return true /* 读不到就按新版走，写事件是安全的那一侧 */
    return typeof team.isEnabled === 'function'
  } catch {
    return true
  }
}

function markChecked(session) {
  checked.add(session)
  checkedCount += 1
  if (checkedCount > CHECKED_CAP) checkedCount = 0
}

export function installTeamMode(ctx, config = {}) {
  if (config.redteamTeamMode === false) return () => {}
  if (typeof ctx?.on !== 'function') return () => {}
  if (!hostUsesTeamGate(ctx)) return () => {}

  const offs = []
  const decided = new WeakSet()

  const handle = (agent, check) => {
    const session = agent?.session
    if (!session) return 'skip-no-session'
    try { return ensureRedteamTeamMode(session, check) } catch { return 'error' }
  }

  try {
    offs.push(ctx.on('agent/created', ({ agent }) => {
      if (!isRootSession(agent?.session)) return
      try { handle(agent) } catch { /* ignore */ }
    }, { global: true, prepend: true }))
  } catch { /* 老宿主无 agent/created */ }

  try {
    offs.push(ctx.on('session/event', (session, event) => {
      try {
        if (event?.type !== 'agent-preset/selected') return
        const data = event.data || {}
        const preset = data.agentPreset ?? data.preset ?? data.name
        forgetTeamModeCheck(session)
        decided.delete(session)
        if (!isRedteamPresetId(preset)) return
        if (!isRootSession(session)) return
        queueMicrotask(() => {
          try { handle({ session }, () => true) } catch { /* ignore */ }
        })
      } catch { /* 观察者不能抛 */ }
    }, { global: true }))
  } catch { /* 老宿主无 session/event */ }

  try {
    offs.push(ctx.on('agent/pre-step', async ({ agent, step }, next) => {
      const session = agent?.session
      if (session && !decided.has(session)) {
        const outcome = handle(agent)
        if (outcome === 'enabled' || outcome === 'skip-already' || outcome === 'skip-not-root') decided.add(session)
      }
      return typeof next === 'function' ? next() : undefined
    }, { global: true, prepend: true }))
  } catch { /* 老宿主无 agent/pre-step */ }

  return () => {
    for (const off of offs) {
      try { off() } catch { /* 已释放 */ }
    }
  }
}
