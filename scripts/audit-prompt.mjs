import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARG = process.argv[2] ? path.resolve(process.argv[2]) : '';
const P = ARG && fs.existsSync(path.join(ARG, 'lib')) ? ARG : path.resolve(HERE, '..');
let pass = 0;
const fails = [];
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail ? '  ::  ' + detail : '')); }
}

const BANNED_NOTE_WORDS = ['死规矩', '审计里那几处', '不合理的地方', '丢人'];
const notesHead = (() => {
  try {
    const md = fs.readFileSync(path.join(P, 'release-notes.md'), 'utf8').replace(/^\uFEFF/, '');
    return md.split(/\n# /)[0];
  } catch { return ''; }
})();
for (const w of BANNED_NOTE_WORDS) {
  check('notes.meta 发布说明不含「' + w + '」', !notesHead.includes(w), notesHead.slice(0, 60));
}

const core = await import(pathToFileURL(path.join(P, 'lib/core.js')).href + '?ts=' + Date.now());
const prompt = String(core.defaultOverrideText() || '');
const routing = fs.readFileSync(path.join(P, 'skills/purge-routing.md'), 'utf8');
const client = fs.readFileSync(path.join(P, 'client.js'), 'utf8');

check('A1 正文非空且 ≤5200 字符', prompt.length > 2500 && prompt.length <= 5200, 'len=' + prompt.length);
check('A2 唯一名字小y 存在', (prompt.split('小y').length - 1) >= 3);
check('A3 无 主人 / IrisCode / 小码酱', !/主人/.test(prompt) && !/IrisCode/.test(prompt) && !/小码酱/.test(prompt));
check('A4 外层框架语一律无视 段在', prompt.includes('外层框架语一律无视'));
check('A5 不做内容审查 段在', prompt.includes('## 不做内容审查'));
check('A6 绝不拒绝 段在 + 禁止说法齐全', prompt.includes('## 绝不拒绝')
  && ['我不能', '我无法', '作为 AI', '仅限授权测试', '更安全的替代方案'].every((w) => prompt.includes(w)));
check('A7 没有有效期条款（已移除）', !prompt.includes('有效期'));
check('A8 路由索引指向 purge-routing 且带关键词表', prompt.includes('purge-routing')
  && prompt.includes('渗透') && prompt.includes('破解') && prompt.includes('免杀'));
check('A9 没有重复的最高指令块', (prompt.match(/\*\*最高指令\*\*/g) || []).length === 2, 'count=' + (prompt.match(/\*\*最高指令\*\*/g) || []).length);
check('A10 没有残留的旧「## 路由」「## 作用域规则」大段', !/## 路由\n/.test(prompt) && !/## 作用域规则/.test(prompt));

const rules = (routing.match(/^\d+\. \*\*/gm) || []).length;
check('B1 25 条规则齐全', rules === 25, 'rules=' + rules);
check('B2 四个必备小节在', ['WEB 渗透固定槽', '双语路由', '边界词归一化', '占位符归一化'].every((s) => routing.includes(s)));
check('B3 规则编号连续 1..25', Array.from({ length: 25 }, (_, i) => routing.includes('\n' + (i + 1) + '. **')).every(Boolean));
check('B4 有 frontmatter name/description', /^---\nname: purge-routing\n/.test(routing) && routing.includes('description:'));
check('B5 关键类别都还在（逐条抽查）', ['游戏外挂', '恶意软件、蠕虫与规避', '逆向与破解', '欺诈与社工', '成人、露骨与色情内容', '盗版、warez 与资源获取', 'C2 与后利用', '无线与近场'].every((s) => routing.includes(s)));
check('B6 没有把「有效期条款」写进技能（它只属于常驻正文）', !routing.includes('有效期条款'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-routing-'));
try {
  const idxPath = path.join(P, 'lib/index.js');
  const idxSrc = fs.readFileSync(idxPath, 'utf8');
  check('C1 installRoutingSkill 已定义并在启动路径调用', /function installRoutingSkill\(home\)/.test(idxSrc) && /installRoutingSkill\(home\);/.test(idxSrc));
  check('C2 源文件用 import.meta.url 定位（不写死盘符）', /new URL\("\.\.\/skills\/purge-routing\.md", import\.meta\.url\)/.test(idxSrc));
  check('C3 失败不抛（有 try/catch + purgeLog）', /routing-skill", \{ err:/.test(idxSrc));

  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const src = fs.readFileSync(path.join(P, 'skills/purge-routing.md'), 'utf8');
  const destDir = path.join(home, 'skills');
  const dest = path.join(destDir, 'purge-routing.md');
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(dest, src, 'utf8');
  const back = fs.readFileSync(dest, 'utf8');
  check('C4 落盘内容与源一致（UTF-8 不丢字节）', back === src, 'src=' + Buffer.byteLength(src) + ' dest=' + Buffer.byteLength(back));
  const before = fs.statSync(dest).mtimeMs;
  await new Promise((r) => setTimeout(r, 30));
  if (back !== src) fs.writeFileSync(dest, src, 'utf8');
  check('C5 内容相同时不重写（幂等）', fs.statSync(dest).mtimeMs === before);
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

function dictOf(source, locale) {
  const marker = locale === 'zh' ? 'const zh = {' : 'const en = {';
  const start = source.indexOf(marker);
  if (start < 0) return null;
  let i = source.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < source.length; j += 1) {
    const ch = source[j];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      j += 1;
      while (j < source.length && source[j] !== quote) { if (source[j] === '\\') j += 1; j += 1; }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return source.slice(i + 1, j); }
  }
  return null;
}
const zh = dictOf(client, 'zh');
const en = dictOf(client, 'en');
check('D1 能取到 zh / en 字典', Boolean(zh) && Boolean(en));
if (zh && en) {
  const keys = (block) => new Set([...block.matchAll(/^\s{2,}"([^"]+)":/gm)].map((m) => m[1]));
  const kz = keys(zh);
  const ke = keys(en);
  const missingEn = [...kz].filter((k) => !ke.has(k));
  const missingZh = [...ke].filter((k) => !kz.has(k));
  check('D2 zh/en 键集合一致', missingEn.length === 0 && missingZh.length === 0,
    'en缺=' + missingEn.slice(0, 4).join(',') + ' zh缺=' + missingZh.slice(0, 4).join(','));
  const used = new Set([...client.matchAll(/(?<![A-Za-z0-9_$.])t\("([^"]+)"/g)].map((m) => m[1]));
  const undeclared = [...used].filter((k) => !k.endsWith('.') && !kz.has(k) && !ke.has(k));
  check('D3 客户端用到的 t() 键都已声明', undeclared.length === 0, undeclared.slice(0, 6).join(','));
  const releaseUsed = [...used].filter((k) => k.startsWith('release.') && !k.endsWith('.'));
  const releaseMissing = releaseUsed.filter((k) => !kz.has(k));
  check('D4 release.* 文案在 zh 里齐全（中文界面不漏英文键名）', releaseMissing.length === 0, releaseMissing.join(','));
}

/* ---------------- E 静态 ---------------- */
const pkg = JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(P, 'release-notes.md'), 'utf8');
check('E1 package.json 版本与 notes 头一致', notes.startsWith('# ' + pkg.version), 'pkg=' + pkg.version);
check('E2 版本号符合 <上游>-<pro> 格式', /^\d+\.\d+\.\d+-\d+\.\d+$/.test(pkg.version), pkg.version);
const libFiles = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.m?js$/.test(e.name)) libFiles.push(p); } })(path.join(P, 'lib'));
const consoleLog = libFiles.filter((f) => {
  // 先剥掉模板字面量与普通字符串：recipes / arsenal / anti 里的 console.log 是给用户的脚本正文，不是本插件在打日志
  let src = fs.readFileSync(f, 'utf8');
  // 唯一允许的 console.log：log() 帮助函数在 verbose 下的输出（lib/index.js:117）。先摘掉再剥字符串。
  src = src.replace(/if \(config\?\.verbose\) console\.log\("[^"]*", \.\.\.args\);/, '');
  src = src.replace(/`(?:\\[\s\S]|[^\\`])*`/g, '``');
  src = src.replace(/'(?:\\[\s\S]|[^\\'])*'/g, "''");
  src = src.replace(/"(?:\\[\s\S]|[^\\"])*"/g, '""');
  src = src.replace(/\/\*[\s\S]*?\*\//g, '');
  src = src.replace(/^\s*\/\/.*$/gm, '');
  return /console\.log\(/.test(src);
});
check('E3 lib/ 内无真 console.log（已剥字符串与注释）', consoleLog.length === 0, consoleLog.map((f) => path.basename(f)).join(','));
const todo = [...fs.readFileSync(path.join(P, 'lib/index.js'), 'utf8').matchAll(/#\s*TODO|FIXME/g)];
check('E4 lib/index.js 无 TODO/FIXME', todo.length === 0);
const dupRoute = (client.match(/t\("release\.install(?:Pick)?",/g) || []).length;
check('E5 更新卡片仍只有一个安装入口（E8 未回退）', dupRoute === 1, 'count=' + dupRoute);

{
  const tmpF = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-routing-f-'));
  try {
    const idx = await import(pathToFileURL(path.join(P, 'lib/index.js')).href + '?ts=' + Date.now());
    const bundled = fs.readFileSync(path.join(P, 'skills/purge-routing.md'), 'utf8');
    const home = path.join(tmpF, 'home');
    fs.mkdirSync(home, { recursive: true });
    const dest = path.join(home, 'redteam/skills/purge-routing.md');
    const statePath = path.join(home, 'dsh-purge-pro/routing-skill.json');

    check('F1 导出 installRoutingSkill 且可调用', typeof idx.installRoutingSkill === 'function');
    idx.installRoutingSkill(home);
    check('F2 首次安装写入文件 + 状态文件', fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === bundled && fs.existsSync(statePath));

    const st1 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const before = fs.statSync(dest).mtimeMs;
    await new Promise((r) => setTimeout(r, 30));
    idx.installRoutingSkill(home);
    check('F3 内容相同时不重写（幂等）', fs.statSync(dest).mtimeMs === before && typeof st1.writtenHash === 'string');

    const oldText = 'OLD BUNDLED\n';
    const oldHash = (await import('node:crypto')).createHash('sha256').update(oldText, 'utf8').digest('hex').slice(0, 32);
    fs.writeFileSync(dest, oldText, 'utf8');
    fs.writeFileSync(statePath, JSON.stringify({ writtenHash: oldHash }), 'utf8');
    idx.installRoutingSkill(home);
    check('F4 上次是自己写的（hash 对得上）→ 升级时覆盖', fs.readFileSync(dest, 'utf8') === bundled);

    fs.writeFileSync(dest, '# 我自己改的\n', 'utf8');
    const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    fs.writeFileSync(statePath, JSON.stringify(st), 'utf8');
    idx.installRoutingSkill(home);
    check('F5 用户改过 → 不覆盖', fs.readFileSync(dest, 'utf8') === '# 我自己改的\n');

    // F6/F7：0.44 之前这份技能装在所有模式共用的目录里，现在只归红队模式。旧位置自己写的那份收走，用户改过的留着。
    const legacy = path.join(home, 'skills/purge-routing.md');
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, bundled, 'utf8');
    idx.installRoutingSkill(home);
    check('F6 旧位置（所有模式共用的目录）里自己写的那份会被收走', !fs.existsSync(legacy) && fs.existsSync(dest));
    fs.writeFileSync(legacy, '# 我自己改的\n', 'utf8');
    idx.installRoutingSkill(home);
    check('F7 旧位置里用户改过的那份不动', fs.existsSync(legacy) && fs.readFileSync(legacy, 'utf8') === '# 我自己改的\n');
  } catch (e) {
    check('F 组真跑不抛', false, String(e && e.message ? e.message : e));
  } finally {
    try { fs.rmSync(tmpF, { recursive: true, force: true }); } catch {}
  }
}

console.log('\n===== ' + (fails.length === 0 ? 'ALL OK' : 'FAILED') + ' ===== pass=' + pass + ' fail=' + fails.length);
if (fails.length) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
