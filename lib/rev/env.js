/**
 * 逆向模式环境模拟软件清单（env）
 *
 * 目标：回答"要逆 X 平台，本机缺哪些环境、怎么装"。每项给出：
 *   - kind：simulator（模拟器/虚拟机）| tool（反汇编/反编译工具）| inspector（运行时观察/Hook）
 *   - purpose：它在逆向链路里的位置
 *   - install：安装/获取方式（命令或来源）
 *   - 本机状态：store 里登记的 installed_path / status（checked / missing / unknown）
 *
 * 平台：windows / linux / macos / iphone / android / web。
 * 清单是**静态参考表**，实际可用性由 `checkEnv` 按本机探测后合并进台账，
 * 不在启动时自动装任何东西。
 */
import { existsSync, statSync } from 'node:fs'
import { delimiter as pathDelimiter } from 'node:path'

/** 平台中文名。 */
export const PLATFORM_NAMES = {
  windows: 'Windows',
  linux: 'Linux',
  macos: 'macOS',
  iphone: 'iPhone / iOS',
  android: 'Android',
  web: 'Web / 协议',
}

/**
 * 每平台的环境项。`id` 是台账主键；`bin` 是用于探测的可执行名/路径片段。
 */
export const ENV_CATALOG = [
  // ---------------------------------------------------- Windows
  {
    id: 'win.qemu', platform: 'windows', kind: 'simulator', name: 'QEMU（Windows 目标）',
    purpose: '在 x86/x64 上跑 Windows 目标，配合调试器做动态分析',
    install: 'Windows: `winget install qemu`；Linux 上 `qemu-system-i386 -hda target.vhd`',
    bin: 'qemu-system-x86_64',
  },
  {
    id: 'win.bochs', platform: 'windows', kind: 'simulator', name: 'Bochs',
    purpose: '纯软件模拟 x86，适合追启动与自检代码',
    install: '`winget install Bochs` 或从 bochs.sourceforge.net 取 Windows 版',
    bin: 'bochs',
  },
  {
    id: 'win.x64dbg', platform: 'windows', kind: 'tool', name: 'x64dbg',
    purpose: 'Windows x64/x86 动态调试，断点/内存/反汇编/补丁',
    install: '`https://github.com/x64dbg/x64dbg/releases` 下载，无需安装',
    bin: 'x64dbg.exe',
  },
  {
    id: 'win.ida', platform: 'windows', kind: 'tool', name: 'IDA Pro / IDA Free',
    purpose: 'Windows PE 反汇编反编译、调用图、patch 记录',
    install: '商业版 `https://hex-rays.com`；IDA Free 免费但无反编译',
    bin: 'ida.exe',
  },
  {
    id: 'win.ghidra', platform: 'windows', kind: 'tool', name: 'Ghidra',
    purpose: '免费反编译、函数恢复、结构体推断',
    install: '`https://ghidra-sre.org` 下载 zip，需要 JDK 17+；`export GHIDRA_INSTALL_DIR=...`',
    bin: 'ghidra',
  },
  {
    id: 'win.cutter', platform: 'windows', kind: 'tool', name: 'Cutter / radare2',
    purpose: '命令行反汇编与分析，脚本化快',
    install: '`winget install Cutter` 或 `https://cutter.re`；radare2 `winget install radare2`',
    bin: 'cutter',
  },
  {
    id: 'win.frida', platform: 'windows', kind: 'inspector', name: 'Frida（Windows）',
    purpose: '运行时 Hook，动态改行为、读内存',
    install: '`npm i -g frida-toolshed` 或 `https://frida.re` 安装对应版本',
    bin: 'frida',
  },

  // ---------------------------------------------------- Linux
  {
    id: 'linux.gdb', platform: 'linux', kind: 'tool', name: 'GDB + gdbserver',
    purpose: 'ELF 动态调试，断点、内存、反汇编',
    install: '`apt install gdb gdbserver`（Debian/Ubuntu）；`dnf install gdb`（RHEL）',
    bin: 'gdb',
  },
  {
    id: 'linux.objdump', platform: 'linux', kind: 'tool', name: 'binutils（objdump/readelf/nm）',
    purpose: 'ELF 静态查看：符号、段、重定位、反汇编',
    install: '`apt install binutils`',
    bin: 'objdump',
  },
  {
    id: 'linux.ghidra', platform: 'linux', kind: 'tool', name: 'Ghidra（Linux）',
    purpose: 'ELF/静态库反编译',
    install: '`https://ghidra-sre.org`，需要 JDK 17+',
    bin: 'ghidra',
  },
  {
    id: 'linux.qemu', platform: 'linux', kind: 'simulator', name: 'QEMU（用户态/系统态）',
    purpose: '跑异构目标（ARM/MIPS 二进制）做动态分析',
    install: '`apt install qemu-user qemu-system-arm`',
    bin: 'qemu-arm',
  },
  {
    id: 'linux.radare2', platform: 'linux', kind: 'tool', name: 'radare2',
    purpose: '命令行反汇编、脚本化分析',
    install: '`apt install radare2`',
    bin: 'r2',
  },
  {
    id: 'linux.frida', platform: 'linux', kind: 'inspector', name: 'Frida（Linux）',
    purpose: '运行时 Hook 与内存读写',
    install: '`pip install frida` + 目标架构的 `frida-server`',
    bin: 'frida',
  },

  // ---------------------------------------------------- macOS
  {
    id: 'mac.lldb', platform: 'macos', kind: 'tool', name: 'LLDB',
    purpose: 'macOS Mach-O 动态调试，Xcode 自带',
    install: '`xcode-select --install` 或安装 Xcode Command Line Tools',
    bin: 'lldb',
  },
  {
    id: 'mac.otool', platform: 'macos', kind: 'tool', name: 'otool / dwarfdump',
    purpose: 'Mach-O 静态查看：符号、依赖、段、dwarf',
    install: 'Xcode Command Line Tools 自带',
    bin: 'otool',
  },
  {
    id: 'mac.ida', platform: 'macos', kind: 'tool', name: 'IDA Pro（macOS）',
    purpose: 'Mach-O / iOS 二进制反编译',
    install: '`https://hex-rays.com` macOS 版',
    bin: 'ida',
  },
  {
    id: 'mac.ghidra', platform: 'macos', kind: 'tool', name: 'Ghidra（macOS）',
    purpose: 'Mach-O 反编译，免费',
    install: '`https://ghidra-sre.org`，需要 JDK 17+',
    bin: 'ghidra',
  },
  {
    id: 'mac.frida', platform: 'macos', kind: 'inspector', name: 'Frida（macOS）',
    purpose: '运行时 Hook',
    install: '`brew install frida` 或 `pip install frida`',
    bin: 'frida',
  },

  // ---------------------------------------------------- iPhone / iOS
  {
    id: 'ios.classdump', platform: 'iphone', kind: 'tool', name: 'class-dump',
    purpose: '从 Mach-O 恢复 OC 类结构与方法签名',
    install: '`brew install class-dump` 或 `https://github.com/syedthariq/class-dump`',
    bin: 'class-dump',
  },
  {
    id: 'ios.lldb', platform: 'iphone', kind: 'tool', name: 'LLDB（iOS）',
    purpose: '挂真机/模拟器调试，断点、内存、反汇编',
    install: '`xcode-select --install`；真机需开发者证书或越狱环境',
    bin: 'lldb',
  },
  {
    id: 'ios.frida', platform: 'iphone', kind: 'inspector', name: 'Frida + frida-server（iOS）',
    purpose: '运行时 Hook、改行为、读内存（越狱/开发者模式）',
    install: '目标架构的 `frida-server`，配合 `frida-tools`；`pip install frida frida-tools`',
    bin: 'frida',
  },
  {
    id: 'ios.sim', platform: 'iphone', kind: 'simulator', name: 'iOS Simulator',
    purpose: '无真机时跑 iOS 目标，配合 LLDB/Frida',
    install: 'Xcode 自带：`xcrun simctl list devices`',
    bin: 'simctl',
  },
  {
    id: 'ios.ghidra', platform: 'iphone', kind: 'tool', name: 'Ghidra（iOS）',
    purpose: 'Mach-O 反编译、native .so 分析',
    install: '`https://ghidra-sre.org`，需要 JDK 17+',
    bin: 'ghidra',
  },

  // ---------------------------------------------------- Android
  {
    id: 'android.apktool', platform: 'android', kind: 'tool', name: 'apktool',
    purpose: 'APK 反编译为 smali + 资源，改完可重打包',
    install: '`brew install apktool` 或 `https://github.com/iBotPeaches/Apktool`',
    bin: 'apktool',
  },
  {
    id: 'android.jadx', platform: 'android', kind: 'tool', name: 'jadx / jadx-gui',
    purpose: 'APK 反编译成 Java，追调用链、看校验逻辑',
    install: '`brew install jadx` 或 `https://github.com/skylot/jadx`',
    bin: 'jadx',
  },
  {
    id: 'android.frida', platform: 'android', kind: 'inspector', name: 'Frida + frida-server（Android）',
    purpose: '运行时 Hook，改校验、读内存、过反调试',
    install: '`pip install frida frida-tools`；真机/模拟器装对应架构 `frida-server`',
    bin: 'frida',
  },
  {
    id: 'android.emulator', platform: 'android', kind: 'simulator', name: 'Android Emulator / adb',
    purpose: '无真机时跑 APK，配合 Frida/jadx',
    install: 'Android Studio → SDK Manager → 安装 emulator；`adb` 随 SDK platform-tools',
    bin: 'adb',
  },
  {
    id: 'android.ghidra', platform: 'android', kind: 'tool', name: 'Ghidra（Android）',
    purpose: 'native .so / JNI 反编译',
    install: '`https://ghidra-sre.org`，需要 JDK 17+',
    bin: 'ghidra',
  },
  {
    id: 'android.dex2jar', platform: 'android', kind: 'tool', name: 'dex2jar + jd-gui',
    purpose: 'dex 转 jar 再反编译，老 APK 常用',
    install: '`https://github.com/pxb1988/dex2jar`',
    bin: 'dex2jar',
  },

  // ---------------------------------------------------- Web / 协议
  {
    id: 'web.mitmproxy', platform: 'web', kind: 'inspector', name: 'mitmproxy',
    purpose: '抓包、改包、重放，协议字段还原',
    install: '`pip install mitmproxy`',
    bin: 'mitmproxy',
  },
  {
    id: 'web.burp', platform: 'web', kind: 'inspector', name: 'Burp Suite',
    purpose: 'HTTP 抓包/重放/改包，逆向前端接口',
    install: '`https://portswigger.net/burp/communitydownload`（Community 版免费）',
    bin: 'burp',
  },
  {
    id: 'web.fiddler', platform: 'web', kind: 'inspector', name: 'Fiddler / Charles',
    purpose: '桌面抓包改包，Windows 友好',
    install: '`https://www.telerik.com/fiddler` 或 `https://www.charlesproxy.com`',
    bin: 'fiddler',
  },
  {
    id: 'web.wireshark', platform: 'web', kind: 'inspector', name: 'Wireshark / tcpdump',
    purpose: '底层协议抓包，还原握手与状态机',
    install: '`winget install Wireshark`；Linux `apt install wireshark tcpdump`',
    bin: 'wireshark',
  },
  {
    id: 'web.proto', platform: 'web', kind: 'tool', name: '协议分析（protoc / 字段推断）',
    purpose: '二进制协议反推字段结构与状态机',
    install: 'protoc `https://github.com/protocolbuffers/protobuf`；手写脚本推断',
    bin: 'protoc',
  },
]

/** 按平台取清单。 */
export function catalogFor(platform) {
  if (!platform) return ENV_CATALOG
  return ENV_CATALOG.filter((item) => item.platform === platform)
}

/** 判断某个可执行名在本机是否可用（PATH 里能找到，或指定路径存在）。 */
export function probeExecutable(name, explicitPath) {
  if (explicitPath) {
    return existsSync(explicitPath) ? { installed: true, path: explicitPath } : { installed: false, path: explicitPath }
  }
  // 注意：Windows 上只能用 `;` 切 PATH —— 用 /[;:]/ 会把 `C:\...` 的盘符切开，
  // 结果每个候选都变成相对路径，探测全部 MISS 且路径丢盘符。
  const which = process.env.PATH?.split(pathDelimiter).filter(Boolean) || []
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of which) {
    for (const suffix of suffixes) {
      const candidate = joinPath(dir, name + suffix)
      try {
        if (existsSync(candidate)) {
          const st = statSync(candidate)
          if (st.isFile()) return { installed: true, path: candidate }
        }
      } catch { /* 忽略 */ }
    }
  }
  return { installed: false, path: null }
}

function joinPath(dir, name) {
  return `${dir.replace(/[\\/]+$/, '')}${process.platform === 'win32' ? '\\' : '/'}${name}`
}

/**
 * 对照台账，给每个平台补上本机探测结果。
 *
 * @param {import('./store-core.js').RevStore} store
 * @param {{platform?: string}} [filter]
 */
export function envStatus(store, filter = {}) {
  const items = filter.platform ? catalogFor(filter.platform) : ENV_CATALOG
  return items.map((item) => {
    const recorded = store.getEnv(item.id)
    const probe = probeExecutable(item.bin, recorded?.installed_path)
    const status = probe.installed ? 'installed' : recorded?.status === 'checked' ? 'missing' : 'unknown'
    return {
      ...item,
      platform_name: PLATFORM_NAMES[item.platform],
      installed: probe.installed,
      path: probe.path || recorded?.installed_path || null,
      status,
      note: recorded?.note || null,
    }
  })
}

/** 缺失项（数组，供 CLI 统计用）。 */
export function missingRows(rows) {
  return rows.filter((r) => r.installed !== true)
}

/** 一句话说明某个平台缺什么（文本，供面板/日志用）。 */
export function missingSummary(rows) {
  const missing = missingRows(rows)
  if (!missing.length) return `${rows[0]?.platform_name || ''} 环境齐全`
  return `${rows[0].platform_name} 缺 ${missing.length} 项：${missing.map((m) => m.name).join('、')}`
}

import { REA_ENV, REA_PLATFORM_NAMES } from './rea.js'
ENV_CATALOG.push(...REA_ENV)
Object.assign(PLATFORM_NAMES, REA_PLATFORM_NAMES)
