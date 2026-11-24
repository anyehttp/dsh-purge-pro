/**
 * 逆向模式知识库（kb）
 *
 * 与红队的 `kb/cve.db` 同构的思路：一个**离线、零依赖**的技术索引，
 * 回答"逆这个平台该用哪条链路、哪步做什么、常见坑在哪"。
 *
 * 每条 KB 条目：
 *   id          唯一键
 *   title       一句话
 *   category    分类（triage/windows/linux/macos/ios/android/web/patch/env）
 *   platforms   适用平台数组
 *   tools       推荐工具（对应 env.js 的 id 或通用工具名）
 *   steps       链路步骤（数组，每步一句话）
 *   pitfalls    常见坑（数组）
 *   evidence    关键证据/判定点（数组）
 *
 * 检索：`kbSearch` 按标题/分类/平台/步骤文本多路匹配，返回排序后的命中。
 * 全部数据内嵌，飞牛这类内网环境离线可用。
 */

/** 知识库条目。 */
export const REV_KB = [
  {
    id: 'triage.target',
    title: '目标初判：先认格式再定工具',
    category: 'triage',
    platforms: ['all'],
    tools: ['file', 'strings', 'hexdump'],
    steps: [
      '用 `file` 认格式（PE / ELF / Mach-O / APK / DEX / JS / 二进制协议）',
      '`strings -el` 看 Unicode 串、`strings` 看 ASCII 串，先找校验提示与版本号',
      '看文件头字节判断是原生可执行还是容器（APK 是 zip、IPA 是 zip、XAPK 是 zip+apk）',
      '记下入口函数与关键字符串位置，写入 rev_target 的 note',
    ],
    pitfalls: ['别一上来就跑反编译器，先认格式，容器要先解包'],
    evidence: ['文件头魔数', 'strings 里的校验/提示文案'],
  },
  {
    id: 'windows.pe',
    title: 'Windows PE 逆向链路',
    category: 'windows',
    platforms: ['windows'],
    tools: ['win.x64dbg', 'win.ida', 'win.ghidra', 'win.cutter'],
    steps: [
      '`pefile`/`objdump -p` 看导入表，定位关键 API（加密、校验、注册）',
      'IDA/Ghidra 静态反编译，找校验函数（license check / 卡密 / 激活码）',
      'x64dbg 动态跑，断在校验点，观察输入输出',
      '记下 CHECK_FN 的偏移与调用位置，写进 rev_finding',
      'patch 字节级改动时记录 patch_text 与 offset，写进 rev_patch',
    ],
    pitfalls: [
      '导入表可能被剥壳，先脱壳再分析',
      '校验可能分散在多个函数，别只看一个入口',
      'patch 前先备份原件，记录原字节以便回滚',
    ],
    evidence: ['导入表关键 API', '校验函数反编译结果', '动态断点处的输入输出'],
  },
  {
    id: 'linux.elf',
    title: 'Linux ELF 逆向链路',
    category: 'linux',
    platforms: ['linux'],
    tools: ['linux.gdb', 'linux.objdump', 'linux.ghidra', 'linux.radare2'],
    steps: [
      '`readelf -h -l -S` 看节、`readelf -s` 看符号、`objdump -d` 反汇编',
      '有符号直接追；无符号靠字符串与常量定位校验函数',
      'GDB 动态断点，`info registers` / `x` 看内存，`disassemble` 反汇编',
      'Ghidra 反编译补语义，记下调用链与关键常量',
    ],
    pitfalls: ['静态库/动态库要分开看，`LD_PRELOAD` 可劫持动态调用', 'strip 过的二进制靠字符串和常量定位'],
    evidence: ['符号表', '反汇编关键段', '动态断点内存值'],
  },
  {
    id: 'macos.macho',
    title: 'macOS Mach-O 逆向链路',
    category: 'macos',
    platforms: ['macos'],
    tools: ['mac.lldb', 'mac.otool', 'mac.ida', 'mac.ghidra'],
    steps: [
      '`otool -h -l` 看 Mach-O 头与加载命令，`otool -I` 看依赖',
      '`nm -u`/`otool -u` 看未定义符号，定位校验相关',
      'LLDB 动态调试，`image list` / `image lookup` 找符号',
      'IDA/Ghidra 反编译，记录校验函数与调用链',
    ],
    pitfalls: ['Mach-O 有加密段（LC_ENCRYPTION_INFO），先解密再分析', 'dyld 加载与签名校验可能先于业务逻辑'],
    evidence: ['Mach-O 头与加载命令', '未定义符号表', '反编译结果'],
  },
  {
    id: 'ios.ipa',
    title: 'iOS IPA 逆向链路',
    category: 'ios',
    platforms: ['iphone'],
    tools: ['ios.classdump', 'ios.lldb', 'ios.frida', 'ios.sim', 'ios.ghidra'],
    steps: [
      '解包 IPA（zip），取 `Payload/App.app/App` 主二进制',
      '`class-dump` 恢复 OC 类与方法签名，找校验相关类',
      '`otool -h -L` 看依赖，`nm -u` 看未定义符号',
      '模拟器/真机用 LLDB 挂调试，Frida 做运行时 Hook',
      'Ghidra 反编译 native 层，记录校验点',
    ],
    pitfalls: ['未签名/未越狱时 Frida 与 LLDB 受限，先确认环境', 'OC 与 Swift 符号处理方式不同，Swift 看 `swift demangle`'],
    evidence: ['解包目录', 'class-dump 输出', 'Hook 到的校验调用'],
  },
  {
    id: 'android.apk',
    title: 'Android APK 逆向链路',
    category: 'android',
    platforms: ['android'],
    tools: ['android.apktool', 'android.jadx', 'android.frida', 'android.emulator', 'android.ghidra'],
    steps: [
      '`apktool d app.apk -o out/` 反编译为 smali + 资源，或 `jadx` 反编译成 Java',
      '找校验点：注册码校验、签名校验、时间校验、反调试',
      'smali 里定位校验函数（`invoke-static` / `if-eq` 分支），记下方法名与偏移',
      'Frida Hook 运行时校验函数，改返回值/绕过判断',
      'native 层用 Ghidra 反编译 `.so`，记录 JNI 调用链',
    ],
    pitfalls: [
      '有加固/壳时先脱壳，`apktool` 可能失败',
      '签名校验可能在 Application 初始化里，Hook 点要早',
      '改完 smali 重打包要重签名，否则安装失败',
    ],
    evidence: ['smali/Java 反编译结果', 'Hook 输出', 'native 反编译结果'],
  },
  {
    id: 'web.protocol',
    title: 'Web / 协议逆向链路',
    category: 'web',
    platforms: ['web'],
    tools: ['web.mitmproxy', 'web.burp', 'web.fiddler', 'web.wireshark', 'web.proto'],
    steps: [
      'mitmproxy/Burp 抓包，还原请求结构与参数',
      '前端 JS 里找加密/签名逻辑（搜索 `encrypt` / `sign` / `AES` / `RSA`）',
      '还原参数链：哪些参数参与签名、顺序、密钥来源',
      '改包重放验证，记录成功与失败的参数差异',
      '二进制协议用 Wireshark 抓握手，推断字段结构与状态机',
    ],
    pitfalls: ['签名可能带时间戳/随机数，重放要重算', '前端混淆要先还原逻辑，别只抄参数', 'HTTPS 需要装 CA 证书'],
    evidence: ['抓包记录', '前端加密函数定位', '重放结果差异'],
  },
  {
    id: 'patch.verify',
    title: '补丁与验证：改动要可复现可回滚',
    category: 'patch',
    platforms: ['all'],
    tools: ['rev_patch_add', 'rev_step_add', 'rev_artifact_add'],
    steps: [
      '先备份原件（记下路径，写进 rev_artifact）',
      '记录 patch 的字节偏移与前后值，写进 rev_patch 的 patch_text',
      '应用补丁后跑一次目标，确认校验通过且功能正常',
      '不通过就回滚到备份，记录失败原因到 rev_step',
      '验证通过标记 patch 为 applied，并写一份验证说明',
    ],
    pitfalls: ['没备份就改，回滚全靠记忆', '只验证一次就交付，没跑完整功能', 'patch 偏移记错，改坏文件'],
    evidence: ['补丁前后字节对比', '验证运行结果', '回滚路径'],
  },
  {
    id: 'env.setup',
    title: '环境准备：按平台补齐模拟器与工具',
    category: 'env',
    platforms: ['all'],
    tools: ['rev_env_list', 'rev_env_check'],
    steps: [
      '按目标平台跑 `rev_env_list`，看缺哪些模拟器/工具',
      '缺的项按清单里的 install 命令装（模拟器优先，工具其次）',
      '装完跑 `rev_env_check` 确认状态变成 installed',
      '把安装路径写进台账，后续复用',
    ],
    pitfalls: ['模拟器和真机行为可能不同，关键结论要在目标环境复验', '工具版本差异会改反编译结果，记录版本号'],
    evidence: ['env 台账状态', '安装路径与版本'],
  },
  {
    id: 'cheat.memory',
    title: '内存修改与游戏外挂链路',
    category: 'cheat',
    platforms: ['windows', 'linux', 'android'],
    tools: ['win.x64dbg', 'android.frida', 'linux.gdb'],
    steps: [
      '读内存定位目标变量（金币/血量/坐标），用搜索逐步缩小范围',
      '确定变量地址与偏移，写内存写值验证',
      '需要实时改值时写 Hook/注入脚本，记录注入方式',
      '过检测：记录反作弊的检测点，规避或禁用，写进 rev_finding',
    ],
    pitfalls: ['变量地址会因版本变化，别写死', '反作弊可能校验内存完整性，直接写会被检测', '多进程/多线程要确认目标进程'],
    evidence: ['内存搜索结果', '写值验证输出', '检测点记录'],
  },
]

/** 分类的中文名。 */
export const KB_CATEGORY_NAMES = {
  anti: '反调试 / 反虚拟机 / 反篡改',
  obf: '混淆与还原',
  triage: '初判',
  windows: 'Windows',
  linux: 'Linux',
  macos: 'macOS',
  ios: 'iOS',
  android: 'Android',
  web: 'Web/协议',
  patch: '补丁验证',
  env: '环境',
  cheat: '内存修改',
}

/** 按 id 取条目。 */
export function getKbEntry(id) {
  return REV_KB.find((e) => e.id === id) || null
}

/** 全量条目。 */
export function listKb({ category, platform } = {}) {
  return REV_KB.filter((e) => {
    if (category && e.category !== category) return false
    if (platform && !e.platforms.includes('all') && !e.platforms.includes(platform)) return false
    return true
  })
}

/**
 * 检索知识库。
 *
 * @param {string} q 关键词
 * @param {{category?: string, platform?: string, limit?: number}} [opts]
 * @returns {Array<object>} 命中条目，按相关度降序
 */
import { searchRecipes } from './recipes.js'

export function kbSearch(q, opts = {}) {
  const term = String(q || '').trim().toLowerCase()
  if (!term) return listKb(opts)
  const limit = Math.max(1, Number(opts.limit) || 20)
  const scored = REV_KB.map((entry) => {
    const haystack = [entry.title, entry.category, entry.id, ...entry.steps, ...entry.pitfalls, ...entry.evidence, ...entry.tools]
      .join(' ')
      .toLowerCase()
    let score = 0
    if (entry.title.toLowerCase().includes(term)) score += 10
    if (entry.category.toLowerCase().includes(term)) score += 6
    if (entry.id.toLowerCase().includes(term)) score += 4
    for (const step of entry.steps) if (step.toLowerCase().includes(term)) score += 2
    for (const pitfall of entry.pitfalls) if (pitfall.toLowerCase().includes(term)) score += 1
    return { entry, score, haystack }
  })
  const hits = scored.filter((s) => s.score > 0)
  hits.sort((a, b) => b.score - a.score)
  const filtered = hits.filter((h) => {
    if (opts.category && h.entry.category !== opts.category) return false
    if (opts.platform && !h.entry.platforms.includes('all') && !h.entry.platforms.includes(opts.platform)) return false
    return true
  })
  const entryHits = filtered.slice(0, limit).map((h) => ({ ...h.entry, kind: 'kb', score: h.score }))
  // 配方是「可执行步骤」，检索时一并给，避免用户拿到知识却不知道下一条命令
  const recipeHits = searchRecipes(term, { platform: opts.platform, limit }).map((r) => ({
    id: r.id,
    title: r.title,
    category: 'recipe',
    platforms: [r.platform],
    kind: 'recipe',
    tools: r.tools,
    steps: r.steps.map((s) => s.cmd || s.code || s.note).filter(Boolean),
    pitfalls: r.pitfalls || [],
    evidence: r.verify || [],
    score: r.score,
  }))
  return [...entryHits, ...recipeHits].slice(0, limit)
}

/** 格式化检索结果（给工具/面板用）。 */
export function formatKb(entries) {
  if (!entries.length) return '没有命中的条目'
  return entries.map((e, i) => {
    const lines = [`${i + 1}. ${e.title}（${KB_CATEGORY_NAMES[e.category] || e.category} · ${e.platforms.join('/')}）`]
    lines.push('   链路：' + e.steps.join(' → '))
    if (e.pitfalls?.length) lines.push('   坑：' + e.pitfalls.join('；'))
    if (e.evidence?.length) lines.push('   证据：' + e.evidence.join('、'))
    return lines.join('\n')
  }).join('\n')
}

import { ANTI_KB } from './anti.js'
REV_KB.push(...ANTI_KB)
import { REA_KB, REA_CATEGORY_NAMES } from './rea.js'
REV_KB.push(...REA_KB)
Object.assign(KB_CATEGORY_NAMES, REA_CATEGORY_NAMES)
