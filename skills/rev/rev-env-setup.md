---
name: rev-env-setup
description: 【环境】逆向工具链清单与环境适配：按平台列出 IDA/Ghidra/Frida/模拟器/抓包工具的用途与检查方式，缺什么一次性列清
whenToUse: 用户第一次用逆向模式时；rev_env_check 报出缺失工具时；或目标平台需要模拟器/真机时
role: plan
category: 环境
tags: [env, setup, tools]
enabled: true
---

# 环境与工具链

> **本插件不提供工具下载、安装链接或安装教程**。工具由用户自行准备；`rev_env_list` 只报告缺什么，不代为下载或给出获取地址。

## 检查

```bash
# 一次看清本机有哪些
node bin/dsh-purge-pro.js --rev-env
# 或面板：dsh-purge-pro → 演练台 → 逆向模式 → 环境
```

`rev_env_check` 会按 PATH 探测每个 `bin` 名，返回 `installed / missing` + 解析到的路径。

## 六类平台与最小工具集

| 平台 | 必需 | 可选补充 |
| --- | --- | --- |
| Windows | x64dbg、Ghidra 或 IDA | PE 工具（dumpbin/pe-bear）、WinDbg（内核/转储） |
| Linux | gdb、objdump、radare2 | Ghidra、Frida、perf |
| macOS | lldb、otool | Ghidra、IDA、class-dump |
| iPhone | Frida（设备端 frida-server） | class-dump、ideviceinstaller、越狱设备 |
| Android | jadx、apktool | Frida、模拟器（AVD/Genymotion）、dex2jar |
| Web/协议 | mitmproxy 或 Burp | Wireshark、curl-impersonate |

## 需要用户提供的东西

| 要什么 | 用途 | 给到哪 |
| --- | --- | --- |
| Frida（含设备端 server） | 动态 hook（Android/iOS/macOS/Win） | PATH 或面板里填绝对路径 |
| IDA / Ghidra | 反编译与反汇编 | 面板「环境」页填路径 |
| 模拟器（AVD / Genymotion / iOS Simulator） | 跑不便于上真机的样本 | 面板「环境」页登记 |
| 抓包 CA | HTTPS 解密 | 装到目标设备/系统证书 |

**一次性列清，等用户补齐；不要反复挤牙膏。**

## 坑

- Frida 版本必须与目标架构匹配（`frida-server` arm64 / x86_64）。
- Android 7+ 用户 CA 不被 App 信任 → 要装系统证书或改 `network_security_config`。
- Ghidra 需要 JDK 17+；`GHIDRA_INSTALL_DIR` 要设对，否则 ghidra-rpc 类工具找不到。
- 模拟器里跑 ARM 样本需要对应的系统镜像（x86 镜像跑不了 arm64 so）。