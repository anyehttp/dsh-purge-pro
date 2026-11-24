/**
 * `node:sqlite` 的软加载层（Node < 22.5 的降级口）。
 *
 * 为什么需要这一层：`node:sqlite` 是 Node 22.5 才有的内置模块，低于该版本时
 * **静态 import 会在模块求值阶段直接抛**。本插件有四个模块静态 import 它
 * （schema.js / store-core.js / cve-db.js / bootstrap-runtime.js），
 * 一旦宿主 Node 太老，四处会同时把 fiber 打成 `never started` ——
 * 表现出来不是"数据库不可用"，而是整份「红队模式」预设从下拉里消失。
 * 可选依赖不该把整份预设定性为损坏，所以这里改成一次软探测：
 *
 *   · 宿主有 `node:sqlite` → 原样导出真正的 `DatabaseSync`，行为完全不变；
 *   · 宿主没有 → 导出一个"构造即抛"的占位类，错误信息直接说明版本门槛。
 *     这样模块加载永远成功，故障点从"模块解析失败"漂到"真正要用数据库的那一刻"，
 *     调用方（面板、工具）能把原因展示出来。
 *
 * 探测用动态 `import()` + 顶层 await：ESM 下这是唯一能在求值期安全失败的写法，
 * 用 `createRequire` 反而会把内置模块解析成 CJS 包装，拿不到 `DatabaseSync` 类。
 *
 * 相关：`package.json` 的 `engines.node` 已对齐到 `>=22.5.0`，
 * 但那一行只是给 npm/宿主看的声明，真正兜底的是这里的软探测。
 */

let impl = null
let loadError = null

try {
  impl = await import('node:sqlite')
} catch (error) {
  loadError = error
}

/** 宿主是否真的提供 `node:sqlite`。 */
export const sqliteAvailable = impl !== null && typeof impl.DatabaseSync === 'function'

/** 软加载失败时的原始错误（可用版本时为 null），供诊断输出。 */
export const sqliteLoadError = loadError

/** `node:sqlite` 要求的最低 Node 版本，报错文案与 engines 保持一致。 */
export const SQLITE_MIN_NODE = '22.5.0'

/**
 * 占位实现：宿主缺 `node:sqlite` 时，任何一次 `new DatabaseSync(...)`
 * 都会抛一条能直接照做的错误，而不是 `undefined is not a constructor`。
 */
class DatabaseSyncUnavailable {
  constructor() {
    throw new Error(
      `dsh-purge-pro: 需要 Node >= ${SQLITE_MIN_NODE} 的内置 node:sqlite（当前 ${process.version}）`
      + (loadError instanceof Error ? `；加载失败：${loadError.message}` : ''),
    )
  }
}

/** 与 `node:sqlite` 同名同形状导出：可用时是真类，不可用时是占位类。 */
export const DatabaseSync = sqliteAvailable ? impl.DatabaseSync : DatabaseSyncUnavailable
