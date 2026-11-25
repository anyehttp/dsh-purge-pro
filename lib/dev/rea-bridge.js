/**
 * REA ↔ 开发模式的桥。
 *
 * 为什么开发模式需要 REA：绝大多数用户是「许愿式」需求——「我想要个像某某那样的东西」。
 * 他们说不清功能清单，但那个「某某」是可执行的答案：把参考软件拆开读一遍，就知道
 * 真实的功能边界、数据怎么存、界面分几块、哪个行为是核心。
 *
 * 这里不复制 REA 的实现，只把「什么时候用、怎么用、输出怎么变成需求条目」讲清楚，
 * 并给 AI 可直接执行的配方（占位符 {target}）。
 */

/** 读参考实现的三条知识。 */
export const DEV_REA_KB = [
  {
    id: 'dev.rea.what',
    title: 'REA 是什么，什么时候该用它',
    category: 'rea',
    platforms: ['rea'],
    tools: ['rea', 'node', 'npx'],
    steps: [
      'REA（Reverse Engineer Anything，npm 包 rea-agents）是本地逆向工具链：把 Electron/ASAR、原生二进制、APK/IPA、.NET、WASM、固件拆成结构化的「文件树 + 函数 + 字符串 + 资源」视图。',
      '触发场景：用户说「像 X 那样」「参考 X 做个差不多的」「我要的功能 X 都有」，但给不出条目。',
      '用它拿到参考实现的**功能清单与数据模型**，再翻译成 dev_spec 的 jobs/must/acceptance。',
      '不需要逆向攻击性场景时也能用：它本质是「读别人的程序，理解它怎么做的」。',
    ],
    pitfalls: [
      '别一上来就深挖算法：先拿文件树与入口，确认它到底做了哪几件事。',
      '商用软件拆出来的结论是**参考**，不是可以照抄的代码；规格里写行为，不写别人的实现细节。',
    ],
    evidence: ['参考软件名 + 版本', '拆出来的功能清单（每条一句话）', '数据/配置存放位置', '你的规格里哪几条来自它'],
  },
  {
    id: 'dev.rea.install',
    title: 'REA 的安装与可用性检查',
    category: 'rea',
    platforms: ['rea'],
    tools: ['npm', 'npx', 'rea'],
    steps: [
      '检查：`rea --version`；没有就装：`npm i -g rea-agents`（或 `npx rea-agents`）。',
      '装完确认：`rea --help` 能看到 open_binary / analyze_javascript_application / inspect_* 这类子命令。',
      '没网或装不上时的降级路径：Electron 应用直接解 `resources/app.asar`（本项目自带 asar 提取器）、APK 用 `apktool d`、原生用 `strings` + `objdump`/Ghidra。',
    ],
    pitfalls: ['全局安装需要写权限；装不上就走降级路径，不要卡在安装上。'],
    evidence: ['rea 版本或「已降级为手工拆解」的说明'],
  },
  {
    id: 'dev.rea.to-spec',
    title: '把参考实现翻译成需求规格',
    category: 'rea',
    platforms: ['rea'],
    tools: ['dev_spec_save'],
    steps: [
      '拆完先列 3–7 条「它做的事」，每条用动词开头（导入文件、批量重命名、导出报告）。',
      '每条问一次：用户要的是这个行为，还是要这个界面？行为进 must，界面进验收描述。',
      '把「它有但用户不需要」的显式写进 must_not——这是范围控制，比加功能更重要。',
      '每条 must 配一条 acceptance（能观察到的结果），然后 dev_spec_save。',
    ],
    pitfalls: [
      '别把参考软件的全部功能照搬：用户要的是他卡住的那一件事。',
      '拆出来的结论里凡是你替用户判断的（比如「应该支持批量」），写进 unknowns 让他确认。',
    ],
    evidence: ['参考实现 → must/acceptance 的对应关系'],
  },
]

/** 可直接执行的配方（{target} = 参考软件的安装目录或安装包路径）。 */
export const DEV_REA_RECIPES = [
  {
    id: 'dev.rea.read-electron',
    title: '拆 Electron 应用，读出功能清单',
    platform: 'rea',
    goal: '从 app.asar 里拿到窗口/菜单/主要模块，列出它做了哪几件事',
    tools: ['rea', 'node'],
    tags: ['rea', 'electron', 'asar', 'spec'],
    steps: [
      { cmd: 'rea --version', note: '没有就 npm i -g rea-agents；装不上直接解 asar' },
      { cmd: 'rea analyze_javascript_application {target}', note: 'target 指向 resources/app.asar 或解包后的目录' },
      { cmd: 'rea --json analyze_javascript_application {target} > rea-out.json', note: '要结构化结果时用 --json' },
      { cmd: 'node -e "const r=require(\'./rea-out.json\');console.log(Object.keys(r))"', note: '先看有哪些字段，再决定读哪块' },
    ],
    verify: '能列出 3–7 条「它做的事」，每条动词开头',
    pitfalls: ['asar 里的 node_modules 会淹没结果，先按目录过滤', '压缩过的 bundle 只能看入口与菜单，别硬啃'],
    refs: ['https://github.com/morluto/rea'],
  },
  {
    id: 'dev.rea.read-apk',
    title: '拆 Android 应用，读页面与接口',
    platform: 'rea',
    goal: '拿到页面清单、权限、后端接口，反推功能范围',
    tools: ['rea', 'apktool', 'jadx'],
    tags: ['rea', 'android', 'apk', 'spec'],
    steps: [
      { cmd: 'rea open_binary {target}', note: 'target 是 .apk' },
      { cmd: 'rea inspect_artifact {target}', note: '拿 manifest/权限/入口 Activity' },
      { cmd: 'apktool d -f {target} -o apk-out', note: '降级路径：看 layout 与 strings' },
      { cmd: 'grep -rhoE "https?://[a-zA-Z0-9._/-]+" apk-out/res/values/strings.xml | sort -u', note: '接口域名 → 反推后端能力' },
    ],
    verify: '页面清单 + 接口清单 + 权限清单三样都有',
    pitfalls: ['加壳 APK 先脱壳再拆', '接口域名不等于功能，别把 SDK 域名当业务能力'],
    refs: [],
  },
  {
    id: 'dev.rea.read-native',
    title: '拆原生程序，读命令行与配置',
    platform: 'rea',
    goal: '搞清一个 native 工具接受什么输入、产出什么、配置放哪',
    tools: ['rea', 'strings', 'objdump'],
    tags: ['rea', 'native', 'spec'],
    steps: [
      { cmd: 'rea open_binary {target}', note: 'target 是可执行文件' },
      { cmd: 'rea binary_overview {target}', note: '架构/入口/导入表' },
      { cmd: 'strings -n 6 {target} | grep -iE "usage|--[a-z-]{3,}" | head -50', note: '降级路径：从字符串读 CLI 参数' },
    ],
    verify: '能写出它的输入、输出、配置位置三项',
    pitfalls: ['别把编译器/库的字符串当业务字符串'],
    refs: [],
  },
  {
    id: 'dev.rea.compare-to-ours',
    title: '把参考实现与自己的规格对齐',
    platform: 'rea',
    goal: '找出「参考有、我们没规划」和「我们有、参考没有」两列差异',
    tools: ['dev_spec_save'],
    tags: ['rea', 'spec', 'scope'],
    steps: [
      { cmd: 'echo "参考功能清单 vs dev_spec.must 逐条对照，输出两列差异"', note: '手工对照即可，不必写脚本' },
      { cmd: 'dev_spec_save 把差异写进 must_not 或 unknowns', note: '不需要的明确排除，需要的进 must' },
    ],
    verify: 'must_not 非空，且每条差异都有归属（要 / 不要 / 待定）',
    pitfalls: ['差异列表留白等于范围没定，后面一定返工'],
    refs: [],
  },
]

/** 平台显示名，与 rev 侧保持一致的叫法。 */
export const DEV_REA_PLATFORM_NAMES = { rea: 'REA 参考实现分析' }

/** 工具名探测用的候选。 */
export const DEV_REA_BINS = ['rea', 'npx', 'node']
