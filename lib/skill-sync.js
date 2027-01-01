import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const MANIFEST_NAME = '.dsh-purge-pro-sync.json'

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

// 把打包目录里的技能同步到用户目录时用的守卫。
// 每个目标目录带一份「上次由我们写入的内容指纹」清单：
//   - 目标文件就是打包内容            → same
//   - 目标文件还是我们上次写入的那份    → write（换成新的打包内容）
//   - 目标文件被用户改过、或不是我们写的 → keep（不覆盖）
// 清单还不存在的目录（老版本装出来的）第一次按原行为全量覆盖，同时建清单。
export function openSyncManifest(target) {
  const file = path.join(target, MANIFEST_NAME)
  let known = null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) known = parsed
  } catch { known = null }
  const next = {}
  // decide 返回 write 后、文件真正落盘前，先把新哈希记在这里；写失败时调用方会调
  // skip(name)，把 next[name] 回退到上一次清单里的值。否则清单先记上新哈希而磁盘
  // 还是旧内容，下次会被判成 keep，该技能就永远不再更新。
  const pending = new Map()
  // 这次没能处理的源文件（读不出来等）：prune 不动它们对应的已装文件，免得一次读失败就把已装技能删掉。
  const skipped = new Set()
  let dirty = !known
  return {
    skip(name) {
      skipped.add(name)
      if (pending.has(name)) {
        const prev = pending.get(name)
        if (prev === undefined) delete next[name]
        else next[name] = prev
        pending.delete(name)
      }
    },
    decide(name, dest, wanted) {
      let cur = null
      try { cur = fs.readFileSync(dest) } catch { cur = null }
      const wantedHash = sha(wanted)
      if (cur && cur.equals(wanted)) {
        if (known && known[name] !== wantedHash) dirty = true
        next[name] = wantedHash
        return 'same'
      }
      if (cur && known && known[name] !== sha(cur)) {
        next[name] = typeof known[name] === 'string' ? known[name] : ''
        return 'keep'
      }
      pending.set(name, known && typeof known[name] === 'string' ? known[name] : undefined)
      next[name] = wantedHash
      dirty = true
      return 'write'
    },
    // 这次不再随包发的文件：仍是我们写入的那份 → 删；被改过 → 改名成 .retired（留内容、不再进技能清单）。
    prune(extra = []) {
      const removed = []
      const retired = []
      const consider = (name, hashes) => {
        if (skipped.has(name)) return
        const dest = path.join(target, name)
        let cur = null
        try { cur = fs.readFileSync(dest) } catch { cur = null }
        if (!cur) return
        const h = sha(cur)
        if ((known && known[name] === h) || (Array.isArray(hashes) && hashes.includes(h))) {
          try { fs.unlinkSync(dest); removed.push(name); dirty = true } catch { /* 删不掉就留着 */ }
          return
        }
        const keep = `${dest}.retired`
        if (fs.existsSync(keep)) return
        try { fs.renameSync(dest, keep); retired.push(name); dirty = true } catch { /* 改不了名就留着 */ }
      }
      if (known) {
        for (const name of Object.keys(known)) {
          if (!(name in next)) consider(name)
        }
      }
      for (const item of extra) {
        if (!item || typeof item.name !== 'string') continue
        if (known && item.name in known) continue
        if (item.name in next) continue
        consider(item.name, item.hashes)
      }
      return { removed, retired }
    },
    // 返回 null 表示清单已落盘（或本来就不用写）；返回字符串是失败原因，调用方负责告警。
    commit() {
      if (!dirty) return null
      const tmp = `${file}.${process.pid}.tmp`
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
        fs.renameSync(tmp, file)
        return null
      } catch (error) {
        try { fs.unlinkSync(tmp) } catch { /* 没写出来，或 tmp 本身是目录 */ }
        return error && error.message ? error.message : String(error)
      }
    },
  }
}

// 先写临时文件再改名：写到一半出错不会留下截断的技能文件；改名失败就删掉临时文件再抛。
export function writeSyncFile(dest, buf) {
  const tmp = `${dest}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, buf)
    fs.renameSync(tmp, dest)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* 没写出来 */ }
    throw error
  }
}
