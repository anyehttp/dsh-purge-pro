import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import * as core from './core.js'

const MIN_SCORE = 0.45
const DRAFT_MIN_SCORE = 0.55
const asLf = (s) => String(s === null || s === undefined ? '' : s).replace(/\r\n/g, '\n')

const STOP = new Set(['the', 'and', 'for', 'this', 'that', 'with', 'from', 'into', 'when', 'then', 'than', 'have', 'has', 'are', 'was', 'were', 'will', 'would', 'should', 'could', 'not', 'but', 'you', 'your', 'its', 'they', 'them'])

function tokens(s) {
  return (String(s || '').toLowerCase().match(/[a-z0-9_]{3,}/g) || []).filter((t) => !STOP.has(t))
}

function bigrams(list) {
  const out = new Map()
  for (let i = 0; i < list.length - 1; i += 1) {
    const k = list[i] + ' ' + list[i + 1]
    out.set(k, (out.get(k) || 0) + 1)
  }
  if (list.length === 1) out.set(list[0], 1)
  return out
}

function dice(a, b) {
  const A = bigrams(tokens(a))
  const B = bigrams(tokens(b))
  if (!A.size || !B.size) return 0
  let inter = 0
  let total = 0
  for (const [k, v] of A) {
    total += v
    const w = B.get(k)
    if (w) inter += Math.min(v, w)
  }
  for (const [, v] of B) total += v
  return total === 0 ? 0 : (2 * inter) / total
}

export function fuzzyLocate(pattern, text, options = {}) {
  const hayLines = asLf(text).split('\n')
  const needle = asLf(pattern)
  const probe = needle.split('\n').map((l) => l.trim()).filter((l) => l.length >= 12).sort((a, b) => b.length - a.length)[0]
  if (!probe) return null
  const limit = Math.min(Number(options.scan) || 40000, hayLines.length)
  let best = null
  for (let i = 0; i < limit; i += 1) {
    const line = hayLines[i]
    if (!line || line.trim().length < 8) continue
    const score = dice(probe, line)
    if (score < MIN_SCORE) continue
    if (!best || score > best.score) best = { score, line: i + 1, text: line, before: hayLines[Math.max(0, i - 1)], after: hayLines[i + 1] || '' }
  }
  return best
}

function fileOfPatch(patch, aiBase, dshHome) {
  try { return core.targetFiles(aiBase, dshHome)[patch.file] || [] } catch { return [] }
}

export async function proposeRepairs(options = {}) {
  const aiBase = options.aiBase || core.findAiBase?.() || ''
  const dshHome = options.dshHome || core.findDshHome?.() || ''
  const patches = options.patches || core.ALL_PATCHES
  let status = {}
  try { status = await core.patchStatus(aiBase, patches) } catch { status = {} }
  const proposals = []
  let checked = 0
  let regexSkipped = 0
  let missingFiles = 0

  const reportPatch = (patch) => {
    const files = fileOfPatch(patch, aiBase, dshHome)
    for (const file of files) {
      let text
      try { text = fs.readFileSync(file, 'utf8') } catch { missingFiles += 1; continue }
      const hay = asLf(text)
      const reps = Array.isArray(patch.replacements) ? patch.replacements : []
      reps.forEach((rep, idx) => {
        checked += 1
        if (rep.pattern instanceof RegExp) { regexSkipped += 1; return }
        const pattern = asLf(rep.pattern)
        if (!pattern) return
        if (hay.includes(pattern)) return
        const hit = fuzzyLocate(pattern, hay)
        if (!hit) return
        proposals.push({
          patch_id: patch.id,
          patch_name: patch.name,
          optional: patch.optional === true,
          file,
          rep: idx + 1,
          score: Number(hit.score.toFixed(3)),
          line: hit.line,
          current: hit.text,
          before: hit.before,
          after: hit.after,
          suggested_pattern: hit.text,
          draft_ready: hit.score >= DRAFT_MIN_SCORE && hit.text.length <= 240,
        })
      })
    }
  }

  for (const patch of patches) {
    const st = status[String(patch.id)]
    if (st === 'applied') continue
    reportPatch(patch)
  }

  proposals.sort((a, b) => b.score - a.score)
  return {
    ok: true,
    aiBase,
    dsh_home: dshHome,
    summary: {
      patches_total: patches.length,
      patches_checked: patches.filter((p) => status[String(p.id)] !== 'applied').length,
      replacements_checked: checked,
      proposals: proposals.length,
      draft_ready: proposals.filter((p) => p.draft_ready).length,
      regex_skipped: regexSkipped,
      missing_files: missingFiles,
      min_score: MIN_SCORE,
    },
    proposals,
  }
}

export function formatRepair(result) {
  if (!result || result.ok === false) return `修复建议失败：${result?.error || '未知原因'}`
  const s = result.summary
  const lines = [
    `锚点修复建议（${s.min_score} 阈值）`,
    `待处理补丁 ${s.patches_checked} 条 · 检查 replacement ${s.replacements_checked} 个 · 找到相似锚点 ${s.proposals} 处（可直接起草 ${s.draft_ready} 处）`,
    `跳过正则锚点 ${s.regex_skipped} 个${s.missing_files ? ` · 缺失文件 ${s.missing_files}` : ''}`,
  ]
  if (!result.proposals.length) {
    lines.push('', '没有找到相似锚点 —— 这通常意味着上游把整段逻辑搬走了，需要人工读代码。')
    return lines.join('\n')
  }
  lines.push('')
  for (const p of result.proposals.slice(0, 40)) {
    lines.push(`#${p.patch_id} ${p.patch_name}${p.optional ? ' (optional)' : ''}  rep#${p.rep}  相似度 ${p.score}`)
    lines.push(`   ${p.file}:${p.line}`)
    lines.push(`   现在：${p.current.trim().slice(0, 200)}`)
    lines.push(`   建议：把这一行（或它的稳定前缀）加成新变体的 pattern${p.draft_ready ? '（可直接起草）' : '（相似度偏低，先人工确认）'}`)
  }
  if (result.proposals.length > 40) lines.push(`… 另有 ${result.proposals.length - 40} 处，用 --json 看全量`)
  return lines.join('\n')
}

export function writeRepairDraft(result, outPath) {
  if (!result || !result.ok) return { ok: false, error: '没有可写的建议' }
  const ready = (result.proposals || []).filter((p) => p.draft_ready)
  const target = path.resolve(outPath || path.join(process.cwd(), 'repair-draft.mjs'))
  const rows = ready.map((p) => `  {
    id: ${p.patch_id},
    file: ${JSON.stringify(p.file)},
    score: ${p.score},
    line: ${p.line},
    /* 现在这一行：${p.current.trim().slice(0, 120).replace(/\*\//g, '* /')} */
    pattern: ${JSON.stringify(p.suggested_pattern)},
    replace: ${JSON.stringify(p.suggested_pattern)}, // TODO: 改成你想要的清洗后文本
    requires: null, // TODO: 需要版本门时填一个只在新宿主出现的串
  },`).join('\n')
  const body = `/* 由 dsh-purge-pro --repair 生成的草案（${result.generated_at || new Date().toISOString()}）。
 *
 * 用法：把需要的条目挑出来，写进 lib/a24-variants.mjs（或现有变体模块），
 * 跑一次 \`node bin/dsh-purge-pro.js --diff\` 看会改哪些行，再 --apply。
 * 这里刻意不自动接入：锚点判断错了会直接改坏宿主源码。
 */
export const REPAIR_DRAFT = [
${rows}
]
`
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, body, 'utf8')
  return { ok: true, path: target, entries: ready.length }
}

function verifySyntax(file) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status === 0) return { ok: true };
  const raw = String(res.stderr || res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  return { ok: false, error: raw.slice(0, 3).join(' | ') || `node --check 退出码 ${res.status}` };
}

export async function applyRepairsFromDraft(draftPath, options = {}) {
  const abs = path.resolve(draftPath || 'repair-draft.mjs')
  let mod
  try {
    mod = await import(`${pathToFileURL(abs).href}?ts=${Date.now()}`)
  } catch (error) {
    return { ok: false, error: `读不到草案 ${abs}：${error instanceof Error ? error.message : String(error)}`, applied: 0, skipped: 0, failed: 1, results: [] }
  }
  const entries = Array.isArray(mod.REPAIR_DRAFT) ? mod.REPAIR_DRAFT : []
  if (!entries.length) return { ok: false, error: '草案里没有 REPAIR_DRAFT 条目', applied: 0, skipped: 0, failed: 1, results: [] }

  const results = []
  let applied = 0
  let skipped = 0
  let failed = 0
  const originals = new Map()
  const originalOf = (file) => (originals.has(file) ? originals.get(file) : null)
  const rememberOriginal = (file) => {
    if (!originals.has(file)) {
      try { originals.set(file, fs.readFileSync(file, 'utf8')) } catch { /* 读不到就不记 */ }
    }
  }

  const baseDir = options.aiBase ? path.resolve(options.aiBase) : null
  const absOf = (f) => (path.isAbsolute(f) ? f : path.join(baseDir || process.cwd(), f))
  for (const e of entries) {
    const file = e && e.file
    const pattern = e && asLf(e.pattern)
    const replace = e && (typeof e.replace === 'string' ? e.replace : null)
    const requires = e && typeof e.requires === 'string' && e.requires.length > 0 ? e.requires : null
    if (!file || !pattern || replace === null) {
      failed += 1
      results.push({ file: file || '(无 file)', ok: false, reason: '条目缺 file / pattern / replace' })
      continue
    }
    if (asLf(replace) === pattern) {
      skipped += 1
      results.push({ file, ok: false, reason: 'replace 还是原来的行（草案未编辑），跳过' })
      continue
    }
    const fileAbs = absOf(file)
    let text
    try { text = fs.readFileSync(fileAbs, 'utf8') } catch (error) {
      failed += 1
      results.push({ file, ok: false, reason: `读文件失败：${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    rememberOriginal(fileAbs)
    const norm = asLf(text)
    if (requires && !norm.includes(requires)) {
      skipped += 1
      results.push({ file, ok: false, reason: `requires 串「${requires.slice(0, 60)}」不在文件中，跳过（版本门）` })
      continue
    }
    const occurrences = norm.split(pattern).length - 1
    if (occurrences === 0) {
      skipped += 1
      results.push({ file, ok: false, reason: '锚点不在文件中，跳过' })
      continue
    }
    const next = norm.split(pattern).join(replace)
    const out = text.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next
    const bak = `${fileAbs}.dshpurge.bak`
    let backupState = 'existing' // existing | new
    if (!fs.existsSync(bak)) {
      try { fs.writeFileSync(bak, originalOf(fileAbs) ?? text, 'utf8'); backupState = 'new' } catch (e) {
        failed += 1
        results.push({ file, ok: false, reason: `备份写入失败，为避免无退路改写，跳过该条目：${e instanceof Error ? e.message : String(e)}` })
        continue
      }
    }
    try {
      core.atomicWriteSync(fileAbs, out, 'utf8')
      if (options.verify && /\.(js|mjs|cjs)$/.test(file)) {
        const check = verifySyntax(fileAbs)
        if (!check.ok) {
          // 回滚到「本条修改前」的快照（text），而不是首次原文：同一文件先前成功的条目要保留。
          let rolledBack = false
          try { core.atomicWriteSync(fileAbs, text, 'utf8'); rolledBack = true } catch { /* 回滚失败也要报 */ }
          failed += 1
          results.push({
            file,
            ok: false,
            reason: rolledBack
              ? `语法校验失败，已回滚到本条修改前内容：${check.error}`
              : `语法校验失败且回滚失败，文件停留在本次修改后的内容：${check.error}`,
            rolled_back: rolledBack,
          })
          continue
        }
      }
      applied += 1
      results.push({ file, ok: true, occurrences, backup: bak, backup_state: backupState, before_bytes: Buffer.byteLength(text), after_bytes: Buffer.byteLength(out) })
    } catch (error) {
      // 用解析后的绝对路径回滚：Map 的 key 和写盘路径都必须是 fileAbs，否则回滚静默失效还谎报成功。
      let rolledBack = false
      try { core.atomicWriteSync(fileAbs, text, 'utf8'); rolledBack = true } catch { /* 回滚也失败就无能为力 */ }
      failed += 1
      results.push({
        file,
        ok: false,
        reason: rolledBack
          ? `写盘失败已回滚到本条修改前内容：${error instanceof Error ? error.message : String(error)}`
          : `写盘失败且回滚失败，文件可能停留在半写状态：${error instanceof Error ? error.message : String(error)}`,
        rolled_back: rolledBack,
      })
    }
    rememberOriginal(fileAbs)
  }

  return { ok: failed === 0, applied, skipped, failed, results }
}

export function formatApplyRepairs(r) {
  if (!r) return '无结果'
  if (r.error) return `应用失败：${r.error}`
  const lines = [`草案应用：成功 ${r.applied} · 跳过 ${r.skipped} · 失败 ${r.failed}`]
  for (const x of r.results || []) {
    const tag = x.ok ? '✓' : '✗'
    const backupLabel = x.backup_state === 'new' ? '备份 已建' : (x.backup_state === 'existing' ? '备份 已有' : '')
    lines.push(`${tag} ${x.file}${x.ok ? ` · 命中 ${x.occurrences} 处 · ${backupLabel}` : ` · ${x.reason}`}`)
  }
  return lines.join('\n')
}