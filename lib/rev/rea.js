/**
 * dsh-purge-pro 逆向模式 · REA 集成（Reverse Engineer Anything）
 *
 * REA = https://github.com/morluto/rea （npm 包 rea-agents）
 * 一个本地运行的 MCP server + CLI，给 coding agent 提供逆向工具：
 *   · native 二进制（配 Hopper / Ghidra / IDA / Kuna 做深度反编译）
 *   · JavaScript / Electron 应用（无需 native 引擎，静态分析模块/imports/IPC）
 *   · .NET 程序集、网站、Android 应用、固件、已记录的运行时/网络活动
 * 每次结论都附证据（evidence）与局限（limitations），分析在本机跑。
 *
 * 这里不重新实现 REA，只把它的安装、配置、调用封装成
 *   env（环境清单）/ kb（知识）/ recipes（可直接执行的配方）/ arsenal（脚本）/ playbook（战法），
 * 与 reverse 模式的其它平台完全同构；docs 落盘时自动包含。
 */

export const REA_PLATFORM_NAMES = { rea: 'REA 外挂工具链' }
export const REA_CATEGORY_NAMES = { rea: 'REA 外挂工具链' }

export const REA_KB = [
  {
    id: 'rea.what',
    title: 'REA 是什么：外挂逆向 MCP / CLI',
    category: 'rea',
    platforms: ['all'],
    tools: ['rea', 'npx rea-agents', 'node'],
    steps: [
      'REA（Reverse Engineer Anything）把「看懂一个没有源码的 app/游戏/网站某功能怎么实现」变成 agent 可调的工具链：inspect → trace → 返回代码与证据 → agent 复刻或解释',
      '覆盖：native 二进制（Hopper/Ghidra/IDA/Kuna 反编译伪代码+汇编）、JavaScript/Electron（模块、imports、preload/IPC 边界）、.NET 程序集、网站、Android 应用、固件、录制的运行时与网络活动',
      '全部本地分析；每条结论都带 evidence（证据）与 limitations（局限），不像纯 LLM 猜测',
      '它是「外挂」：以 MCP 接进 coding agent，或以 CLI 直接跑（rea 命令）',
    ],
    pitfalls: [
      'REA 不做破解/越权；原生反编译要你自备合法授权的 Hopper/Ghidra/IDA',
      'JS/.NET 静态分析不需要 native 引擎，能直接跑',
    ],
    evidence: ['rea --help 输出', '分析结果里的 evidence 字段'],
  },
  {
    id: 'rea.install',
    title: '安装 REA（CLI + MCP setup）',
    category: 'rea',
    platforms: ['all'],
    tools: ['npm', 'npx', 'rea'],
    steps: [
      '装 CLI：`npm install --global rea-agents`，然后 `rea --help` 验证',
      '把 MCP 注册进 agent：`npx rea-agents setup`（选择 agent、审核计划、重启 agent；会备份旧配置并装 investigation skill）',
      '更新：`rea update`（全局装）或 `npx rea-agents@latest setup`（npx 用）',
    ],
    pitfalls: [
      'npx 首次会拉最新版，慢是正常的；内网建议先 `npm pack rea-agents` 离线装',
      '从信任目录跑 setup（不要在被分析的项目目录里跑）',
    ],
    evidence: ['rea --version', 'setup 完成提示'],
  },
  {
    id: 'rea.provider',
    title: 'REA 深度分析 provider：Ghidra / Hopper / IDA / Kuna',
    category: 'rea',
    platforms: ['all'],
    tools: ['rea', 'ghidra', 'hopper', 'ida'],
    steps: [
      'native 深度反编译需要 provider：Hopper（setup 可代装，需授权）、Ghidra（免费，用你已装的）、IDA、Kuna',
      'JS/.NET 静态分析不需要任何 native 引擎，装完就能跑',
      'REA 按需启动 Hopper；macOS 首次会弹 demo/激活对话框，要在同一用户会话里点掉',
    ],
    pitfalls: [
      'IDA/Hopper/JEB 必须自备合法授权；REA 不发 license，破解/共享 key 明确不被授权',
      'Ghidra 是免费首选，配好 GHIDRA_INSTALL_DIR 即可',
    ],
    evidence: ['provider 配置行', '分析时启动的引擎日志'],
  },
  {
    id: 'rea.cli',
    title: 'REA CLI 用法与证据',
    category: 'rea',
    platforms: ['all'],
    tools: ['rea', 'npx rea-agents'],
    steps: [
      '快速分析解包的 JS/Electron 目录或 ASAR：`npx -y rea-agents@latest analyze-javascript-application /abs/path/to/app --json`',
      '结果含 modules、imports、Electron 边界与每条的 evidence',
      'native 分析先配 provider，再用 `rea` 命令（命令清单见 `rea --help`）',
    ],
    pitfalls: [
      '路径必须绝对路径；Windows 上如 `"D:/apps/example"`',
      'Linux 上做 owned-process 分析有额外前置（见官方 installation guide）',
    ],
    evidence: ['--json 输出', 'CLI 退出码'],
  },
]

export const REA_RECIPES = [
  {
    id: 'rea.install',
    title: '安装 REA（CLI + agent setup）',
    platform: 'rea',
    goal: '把 REA 工具链装到本机：全局 CLI 可用 + MCP 注册到 agent',
    tools: ['npm', 'npx', 'rea'],
    tags: ['rea', 'install', 'mcp'],
    steps: [
      { cmd: 'node --version', note: '先确认 node（REA 要求 Node.js）' },
      { cmd: 'npm install --global rea-agents', note: '装全局 CLI，装完 rea 命令可用' },
      { cmd: 'rea --help', note: '验证 CLI；列出命令与 provider 选择' },
      { cmd: 'npx rea-agents setup', note: '把 REA 的 MCP 连接 + investigation skill 注册进当前 agent，审核计划后重启' },
    ],
    verify: ['rea --version 能打印版本号', 'setup 后 agent 重启，问「用 REA 分析 X」能触发工具调用'],
    pitfalls: [
      '内网/离线：先 npm pack rea-agents 再离线安装，跳过 npx 拉包',
      'setup 会改 agent 配置，先备份；不想要 skill 只用 CLI 可跳过 setup',
    ],
    refs: ['https://github.com/morluto/rea', 'https://rea.tools/get-started/'],
  },
  {
    id: 'rea.js-app-analyze',
    title: 'REA 静态分析 JS / Electron 应用',
    platform: 'rea',
    goal: '对解包的 Electron/JS 应用目录做静态分析，拿模块、imports、preload/IPC 边界与证据',
    tools: ['npx', 'rea-agents'],
    tags: ['rea', 'electron', 'javascript', 'static'],
    steps: [
      { cmd: 'npx -y rea-agents@latest analyze-javascript-application {target} --json', note: 'target = 解包后的应用目录或 asar 绝对路径，如 "D:/apps/example"' },
      { cmd: 'npx -y rea-agents@latest analyze-javascript-application {target} --json > rea-js-report.json', note: '落盘报告，再读关键字段' },
    ],
    verify: ['JSON 里有 modules/imports/electron 边界，且每条带 evidence'],
    pitfalls: [
      '路径必须是绝对路径；asar 未解包先解包（npx asar extract app.asar out/）',
      '大目录会慢，先只分析目标功能所在模块',
    ],
    refs: ['https://github.com/morluto/rea'],
  },
  {
    id: 'rea.native-analyze',
    title: 'REA 深度分析 native 二进制（配 provider）',
    platform: 'rea',
    goal: '用 REA 对 native 二进制做深度反编译：伪代码 + 汇编 + 引用追踪',
    tools: ['rea', 'ghidra', 'hopper', 'ida'],
    tags: ['rea', 'native', 'decompile'],
    steps: [
      { cmd: 'rea provider list', note: '看当前配了哪些分析引擎（Hopper/Ghidra/IDA/Kuna）' },
      { cmd: 'rea analyze {target}', note: 'target = 要分析的二进制；REA 按需启动引擎，返回伪代码/汇编/引用与证据' },
    ],
    verify: ['结果里有伪代码与汇编，且每条结论带 evidence + limitations'],
    pitfalls: [
      '没配 provider 时 native 分析会提示先配置（Ghidra 免费首选）',
      'macOS 首次跑 Hopper 会弹激活对话框，要先点掉再跑无人值守任务',
    ],
    refs: ['https://rea.tools/guides/'],
  },
  {
    id: 'rea.provider-ghidra',
    title: '配置 REA 的 Ghidra provider',
    platform: 'rea',
    goal: '把本机 Ghidra 接给 REA 当深度分析引擎',
    tools: ['rea', 'ghidra'],
    tags: ['rea', 'ghidra', 'provider'],
    steps: [
      { cmd: 'rea provider add ghidra --path "{target}"', note: 'target = Ghidra 安装目录（含 ghidraRun）' },
      { cmd: 'rea provider list', note: '确认 ghidra 已列出且状态 ready' },
    ],
    verify: ['provider list 显示 ghidra ready；跑一次 native 分析能启动 Ghidra'],
    pitfalls: ['Ghidra 需要 JDK；路径含空格要引号包住'],
    refs: ['https://github.com/morluto/rea'],
  },
]

export const REA_ARSENAL = [
  {
    id: 'rea.install-script',
    path: 'rea/install.sh',
    lang: 'bash',
    title: 'REA 一键安装（CLI + setup）',
    note: '检测 node/npm → 全局装 rea-agents → rea --help 自检 → 可选 npx rea-agents setup。',
    content: `#!/usr/bin/env bash
# REA 一键安装：CLI + agent setup。用法：bash rea-install.sh [--setup]
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "需要 Node.js（REA 要求）"; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "需要 npm"; exit 1; }
echo "[1/3] 安装 rea-agents CLI"
npm install --global rea-agents
echo "[2/3] 自检"
rea --help >/dev/null && rea --version
echo "[3/3] 注册 agent（可选）"
if [ "\${1:-}" = "--setup" ]; then
  npx rea-agents setup
else
  echo "跳过 setup；只装 CLI。要注册 agent 加 --setup"
fi
echo "完成：rea 命令已可用。native 分析需配 provider（Ghidra/Hopper/IDA）"
`,
  },
  {
    id: 'rea.js-analyze-script',
    path: 'rea/js-analyze.sh',
    lang: 'bash',
    title: 'REA 批量分析 JS/Electron 目录',
    note: '对一个或多个解包应用目录跑 analyze-javascript-application，报告落盘到 rea-reports/。',
    content: `#!/usr/bin/env bash
# 用法：bash rea-js-analyze.sh /abs/path/app1 [/abs/path/app2 ...]
set -euo pipefail
OUT="$(pwd)/rea-reports"
mkdir -p "$OUT"
for t in "$@"; do
  case "$t" in
    /*) ;;
    *) echo "跳过非绝对路径：$t" >&2; continue ;;
  esac
  name="$(basename "$t")"
  echo "分析：$t"
  npx -y rea-agents@latest analyze-javascript-application "$t" --json > "$OUT/$name.json" || echo "失败：$t（见 $OUT/$name.json）"
done
echo "报告在 $OUT/"
`,
  },
]

export const REA_ENV = [
  {
    id: 'rea.cli',
    platform: 'rea',
    kind: 'toolchain',
    name: 'REA（Reverse Engineer Anything）',
    purpose: '外挂逆向 MCP/CLI：native 反编译（Ghidra/Hopper/IDA）、JS/Electron 静态分析、.NET/网站/Android/固件分析，结论带证据',
    install: 'npm install --global rea-agents；接 agent 用 npx rea-agents setup',
    bin: 'rea',
  },
]

export const REA_PLAYBOOK = {
  id: 'rev-rea',
  name: 'REA 外挂分析',
  category: 'rea',
  summary: '装 REA → 配引擎 → 用 REA 分析目标 → 证据入账。',
  prerequisites: {
    needs: ['node 与 npm', '目标：native 二进制 / JS/Electron 目录 / 网站'],
  },
  exit_criteria: 'REA 分析结果（伪代码/模块/引用）已存为 artifact，关键结论已 rev_finding_add',
  source_skills: ['rev-rea'],
  steps: [
    {
      seq: 1,
      title: '安装 REA',
      tool: 'rev_recipe_run',
      action: '执行配方 rea.install 装 CLI；有 agent 场景再跑 npx rea-agents setup 注册 MCP',
      expect: 'rea',
      fallback: '装不上就 npm pack 离线装，或只用 npx 临时跑',
    },
    {
      seq: 2,
      title: '配分析引擎',
      tool: 'rev_recipe_run',
      action: 'native 目标执行配方 rea.provider-ghidra 接 Ghidra；JS/Electron 目标跳过（无需引擎）',
      expect: 'provider',
      fallback: '无 native 引擎就只做 JS/.NET 静态分析',
    },
    {
      seq: 3,
      title: 'REA 分析目标',
      tool: 'rev_recipe_run',
      action: '按目标类型执行 rea.js-app-analyze 或 rea.native-analyze，拿模块/伪代码/引用与证据',
      expect: 'analyze',
      fallback: 'REA 失败则退回 rev 自带配方（apktool/gdb/strings）',
    },
    {
      seq: 4,
      title: '证据入账',
      tool: 'rev_artifact_add',
      action: '分析结果落盘存 artifact；关键结论（函数调用链/校验点/密钥位置）rev_finding_add 记账',
      expect: 'artifact',
      fallback: '结果太大就只存报告路径与摘要',
    },
  ],
}

export const REA_PLAYBOOK_RECIPES = {
  'rev-rea': ['rea.install', 'rea.provider-ghidra', 'rea.js-app-analyze', 'rea.native-analyze'],
}
