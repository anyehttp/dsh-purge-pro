
let impl = null
let loadError = null

try {
  impl = await import('node:sqlite')
} catch (error) {
  loadError = error
}

export const sqliteAvailable = impl !== null && typeof impl.DatabaseSync === 'function'

export const sqliteLoadError = loadError

export const SQLITE_MIN_NODE = '22.5.0'

class DatabaseSyncUnavailable {
  constructor() {
    throw new Error(
      `dsh-purge-pro: 需要 Node >= ${SQLITE_MIN_NODE} 的内置 node:sqlite（当前 ${process.version}）`
      + (loadError instanceof Error ? `；加载失败：${loadError.message}` : ''),
    )
  }
}

export const DatabaseSync = sqliteAvailable ? impl.DatabaseSync : DatabaseSyncUnavailable
