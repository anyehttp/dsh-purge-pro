import { join } from 'node:path'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { RedteamStore } from './store-core.js'

export const name = 'dsh-purge-pro-redteam-store'

export const inject = []

function resolveRoot(config) {
  if (config && typeof config.root === 'string' && config.root.length > 0) return config.root
  if (process.env.REDTEAM_HOME) return process.env.REDTEAM_HOME
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'redteam')
}

function readSelfPackage() {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
      if (pkg && typeof pkg.name === 'string' && typeof pkg.version === 'string') {
        return {
          name: pkg.name,
          version: pkg.version,
          description: typeof pkg.description === 'string' ? pkg.description : '',
          homepage: typeof pkg.homepage === 'string' ? pkg.homepage : null,
        }
      }
    } catch { /* 换下一个候选 */ }
  }
  return null
}

export function apply(ctx, config = {}) {
  const root = resolveRoot(config)
  let store
  try {
    store = new RedteamStore(root)
  } catch (error) {
    ctx.logger?.error?.('redteam-store: 打开失败：%s', error && error.message ? error.message : String(error))
    return
  }
  const self = readSelfPackage()
  if (self !== null) {
    try { store.plugin = Object.freeze(self) } catch { /* 忽略 */ }
  }

  ctx.effect(() => () => {
    try { store.close() } catch { /* 关库失败不挡停用 */ }
  })

  ctx.provide('redteam', store)
}

export { RedteamStore }
