import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSyncManifest } from './skill-sync.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const BASE_SKILL_REL = 'base/skills'

export function bundledBaseSkillDir() {
  return path.join(ROOT, 'skills', 'base')
}

function dshHomeCandidates(env = process.env) {
  const out = []
  const push = (p) => {
    if (!p) return
    const n = String(p).replace(/[\\/]+$/, '')
    if (!n || !fs.existsSync(n)) return
    const key = n.replace(/\\/g, '/').toLowerCase()
    if (out.some((x) => x.replace(/\\/g, '/').toLowerCase() === key)) return
    out.push(n)
  }
  push(env.DSH_HOME)
  push(path.join(env.USERPROFILE || env.HOME || os.homedir(), '.dsh'))
  return out
}

export function baseSkillTargets(env = process.env) {
  const home = env.DSH_HOME || path.join(env.USERPROFILE || env.HOME || os.homedir(), '.dsh')
  const primary = path.join(home, ...BASE_SKILL_REL.split('/'))
  const dirs = [primary]
  for (const home of dshHomeCandidates(env)) {
    const dir = path.join(home, ...BASE_SKILL_REL.split('/'))
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

function walk(dir, base = '', out = []) {
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of names) {
    if (entry.name.startsWith('.')) continue
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) walk(path.join(dir, entry.name), rel, out)
    else if (entry.isFile() && entry.name !== 'README.md') out.push(rel)
  }
  return out.sort()
}

export function bundledBaseSkills() {
  const dir = bundledBaseSkillDir()
  return walk(dir).map((rel) => ({ name: rel, file: path.join(dir, ...rel.split('/')) }))
}

// 地基技能：只同步给插件自带的三份预设用的独立目录，不进宿主默认技能根。
export function installBaseSkills(env = process.env) {
  const skills = bundledBaseSkills()
  const targets = baseSkillTargets(env)
  if (!skills.length) return { action: 'missing', path: targets[0], copied: 0, pruned: [], errors: [] }
  let copied = 0
  const pruned = []
  const errors = []
  for (const target of targets) {
    try {
      fs.mkdirSync(target, { recursive: true })
    } catch (error) {
      errors.push(`${target}: ${messageOf(error)}`)
      continue
    }
    const guard = openSyncManifest(target)
    for (const skill of skills) {
      // 一个文件出错不该让其余技能也不同步。
      let dest = null
      try {
        const wanted = fs.readFileSync(skill.file)
        dest = path.join(target, ...skill.name.split('/'))
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        if (guard.decide(skill.name, dest, wanted) !== 'write') continue
        writeSync(dest, wanted)
        if (target === targets[0]) copied += 1
      } catch (error) {
        // 这个技能这次没处理成（多半是没读出来）：prune 不动它对应的已装文件。
        guard.skip(skill.name)
        // decide 已经把新哈希记进清单；写失败时按盘上旧内容把这条改回去，下次才会重试写入。
        if (dest) {
          try {
            const cur = fs.readFileSync(dest)
            guard.decide(skill.name, dest, cur)
          } catch { /* 盘上没有旧文件，下次 decide 仍会判 write */ }
        }
        errors.push(`${skill.name}: ${messageOf(error)}`)
      }
    }
    const result = guard.prune()
    if (target === targets[0]) pruned.push(...result.removed, ...result.retired)
    const failed = guard.commit()
    if (failed) errors.push(`sync manifest: ${failed}`)
  }
  return { action: copied > 0 ? 'updated' : 'kept', path: targets[0], copied, pruned, total: skills.length, errors }
}

function messageOf(error) {
  return error && error.message ? error.message : String(error)
}

function writeSync(dest, buf) {
  const tmp = `${dest}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, buf)
    fs.renameSync(tmp, dest)
  } catch (error) {
    // 没换成的话不留半截的 .tmp 在技能目录里。
    try { fs.unlinkSync(tmp) } catch { /* 没写出来 */ }
    throw error
  }
}

function field(text, key) {
  const m = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(text)
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
}

export function baseSkillSummaries(env = process.env) {
  return bundledBaseSkills()
    .filter((skill) => /(^|\/)SKILL\.md$/.test(skill.name) || (!skill.name.includes('/') && /\.md$/.test(skill.name)))
    .map((skill) => {
      const text = fs.readFileSync(skill.file, 'utf8')
      const name = field(text, 'name') || skill.name.replace(/\.md$/, '').split('/').pop()
      return {
        name,
        source: skill.name,
        description: field(text, 'description'),
        installed: baseSkillTargets(env).some((target) => fs.existsSync(path.join(target, ...skill.name.split('/')))),
      }
    })
}
