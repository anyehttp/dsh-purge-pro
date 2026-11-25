/* 一键回归：npm test / node scripts/test.mjs
 * 顺序：audit（46 项）→ selftest（12 项）→ 全量 node --check → 工作区 verify 脚本（若存在）。
 * 任何一步非零退出码都会让本脚本以 1 退出。 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const NODE = process.execPath
const cwd = process.cwd()

let failed = 0
const step = (name) => { console.log(`\n=== ${name} ===`) }
const run = (label, cmd, args, opts = {}) => {
  console.log(`--- ${label}`)
  try {
    execFileSync(cmd, args, { stdio: 'inherit', cwd: opts.cwd || ROOT, ...opts })
  } catch (e) {
    failed++
    console.error(`[FAIL] ${label} → exit ${e.status ?? 'signal'}`)
  }
}

/* 1. 随包审计 */
step('audit.mjs（46 项）')
run('audit', NODE, [path.join(HERE, 'audit.mjs')])

/* 2. selftest（12 项不变量） */
step('selftest（12 项不变量）')
run('selftest', NODE, ['--input-type=module', '-e', `
  import { runSelfTest, formatSelfTest } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'probe.js')).href)}
  const r = await runSelfTest()
  const lines = formatSelfTest(r).split('\\n').filter(Boolean)
  console.log(lines.slice(0, 3).join('\\n'))
  const failed = lines.filter((l) => l.includes('✗')).length
  if (r.failed > 0 || failed > 0) { console.error('selftest FAILED'); process.exit(1) }
  console.log('selftest: ' + r.passed + '/' + r.total + ' 通过')
`])

/* 3. 全量语法检查 */
step('node --check 全部 js/mjs')
{
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name === 'intel' || e.name === 'toolkit') continue
        walk(p)
      } else if (/\.(c|m)?js$/i.test(e.name)) {
        files.push(p)
      }
    }
  }
  walk(ROOT)
  for (const f of files) {
    try { execFileSync(NODE, ['--check', f], { stdio: 'pipe' }) }
    catch (e) { failed++; console.error(`[FAIL] --check ${path.relative(ROOT, f)}`); console.error(String(e.stderr || '')) }
  }
  console.log(`node --check：${files.length} 个文件全部通过` + (failed ? '（见上方 FAIL）' : ''))
}

/* 4. 工作区 verify 脚本（可选，存在才跑） */
const WS = process.env.DSH_VERIFY_WS || 'C:/Users/tuyuc/Documents/deepseek-harness/default-workspace'
if (fs.existsSync(WS)) {
  const scripts = fs.readdirSync(WS).filter((f) => /^verify-(206|207|208|210|230|240|250|260|270|280|202|2130|dev-spec|migrate)\.mjs$/.test(f)).sort()
  if (scripts.length) {
    step(`工作区 verify 脚本（${scripts.length} 个）`)
    for (const s of scripts) run(s, NODE, [path.join(WS, s)])
  }
}

console.log(failed === 0 ? '\n=== ALL OK ===' : `\n=== ${failed} 个步骤失败 ===`)
process.exit(failed === 0 ? 0 : 1)
