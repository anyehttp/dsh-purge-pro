---
name: rev-macos
description: 【macOS】Mach-O 逆向：otool/lldb、dylib 注入、Swift/ObjC 元数据、代码签名与 Hardened Runtime、entitlements 检查
whenToUse: 目标是 macOS 的 app bundle / Mach-O 可执行文件 / dylib 时
role: exec
category: macOS
tags: [macos, macho, lldb]
enabled: true
---

# macOS Mach-O 逆向

## 1. 静态

```bash
file App.app/Contents/MacOS/App
otool -hv App.app/Contents/MacOS/App      # 架构列表（fat binary 常有 x86_64 + arm64）
otool -L App.app/Contents/MacOS/App      # 依赖 dylib
otool -l  App.app/Contents/MacOS/App | grep -A4 LC_CODE_SIGNATURE
codesign -dvvv App.app                   # 签名信息（TeamID / flags / identifier）
codesign -d --entitlements - App.app     # 权限（get-task-allow 影响调试）
```

- **Swift**：符号名会 mangled（`$s...`），用 `swift-demangle` 还原。
- **ObjC**：`otool -oV` 看 class/method 列表；`class-dump` 可直接导出头文件。
- **字符串**：`strings -a App | grep -i -E 'license|trial|expire'`。

## 2. 动态（lldb）

```bash
lldb App.app/Contents/MacOS/App
(lldb) b main
(lldb) run
(lldb) bt
(lldb) image list -o -f    # 模块基址
```

- 断 ObjC 方法：`breakpoint set -n '-[ClassName methodName:]'`。
- 断 C 函数：`b strcmp` / `b objc_msgSend`（后者太噪，配合条件断点）。
- 关 SIP 后才能 attach 系统进程。

## 3. 注入与拦截

```bash
# DYLD_INSERT_LIBRARIES：最直接的 hook 方式（需关 SIP 或对自身签名）
DYLD_INSERT_LIBRARIES=./hook.dylib ./App
```

hook.dylib 用 fishhook 替换 `strcmp` / `open` 等符号，或用 `method_setImplementation` 换 ObjC 方法实现。

## 4. 签名与 Hardened Runtime

- `codesign --force --deep --sign - App.app` → ad-hoc 签名（本地测试够用）。
- Hardened Runtime 打开时 `DYLD_INSERT_LIBRARIES` 会被拒 → 需要 `--options runtime` 之外的例外，或直接改二进制后重签。
- `get-task-allow`（entitlements）为 true 才允许 lldb attach；Release 包通常是 false。
- **修改二进制后签名失效**：必须重签，否则内核直接拒绝执行（`Killed: 9`）。

## 5. 常见坑

- **arm64e**：指针带 PAC（指针认证），手改函数指针会崩；用 `ptrauth` 或绕过。
- **fat binary**：改之前先 `lipo -thin arm64` 拆开，改完再 `lipo -create` 合并。
- **Rosetta**：x86_64 二进制在 Apple Silicon 上跑 Rosetta，断点行为可能在 Rosetta 层而非原生。
- **App Bundle 校验**：`_CodeSignature/CodeResources` 会校验资源哈希，改资源要同步更新。