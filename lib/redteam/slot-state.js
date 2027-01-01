
const parked = new Map()

const PARKED_CAP = 500

function capMap(m, cap) {
  const origSet = m.set.bind(m)
  m.set = (k, v) => {
    if (!m.has(k) && m.size >= cap) {
      const first = m.keys().next().value
      if (first !== undefined) m.delete(first)
    }
    return origSet(k, v)
  }
}
capMap(parked, PARKED_CAP)

export function parkAgent(rootId, childId) {
  if (rootId === undefined || childId === undefined) return false
  if (!parked.has(rootId)) parked.set(rootId, new Set())
  parked.get(rootId).add(String(childId))
  return true
}

export function unparkAgent(rootId, childId) {
  const set = parked.get(rootId)
  if (set === undefined) return false
  const dropped = set.delete(String(childId))
  if (set.size === 0) parked.delete(rootId)
  return dropped
}

export function isParked(rootId, childId) {
  const set = parked.get(rootId)
  return set !== undefined && set.has(String(childId))
}
