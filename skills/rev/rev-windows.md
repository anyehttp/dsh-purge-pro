---
name: rev-windows
description: 【Windows】PE（EXE/DLL/sys）逆向：导入导出、字符串、关键 API 定位、x64dbg/WinDbg 动态调试、内存 dump 与去壳、Patch 与签名校验
whenToUse: 目标是 Windows EXE/DLL/SYS 或 .NET 程序集时
role: exec
category: Windows
tags: [windows, pe, x64dbg, ghidra, ida]
enabled: true
---

# Windows PE 逆向

## 1. 静态三件套

```powershell
# 导入/导出（无工具时用 dumpbin，VS 自带）
dumpbin /headers <target>.exe
dumpbin /imports <target>.exe
dumpbin /exports <target>.dll

# 字符串（PowerShell 自带，够用）
$b=[IO.File]::ReadAllBytes("$PWD\<target>.exe")
[Text.Encoding]::ASCII.GetString($b) -split "`0+" | Where-Object { $_.Length -ge 4 } | Select-Object -First 200

# .NET 识别
$b[0x3c..0x3f]  # PE 头；.NET 看数据目录第 14 项
```

有 Ghidra/IDA 时：先跑 auto-analysis，再从 **导入表里"可疑"的 API** 入手——`RegOpenKeyEx`/`CreateFileW`/`InternetOpenW`/`CryptDecrypt`/`IsDebuggerPresent`/`GetTickCount` 是典型锚点。

## 2. 关键点定位顺序

1. **命令行参数解析**：找 `GetCommandLineW` / `CommandLineToArgvW` 的调用点。
2. **配置/授权读取**：`RegOpenKeyExW`（注册表）、`CreateFileW`+`ReadFile`（license 文件）、`GetVolumeInformationW`（机器码）。
3. **校验函数**：字符串交叉引用（xref）→ 比较点（`strcmp` / `memcmp` / `lstrcmpW` / 手写循环）。
4. **反调试**：`IsDebuggerPresent` / `CheckRemoteDebuggerPresent` / `NtQueryInformationProcess` / `PEB.BeingDebugged` / 时间差（`rdtsc`、`QueryPerformanceCounter`）。

## 3. 动态（x64dbg）

```
1. 打开目标 → F9 跑到入口
2. 在关键 API 下断：bp CreateFileW / bp RegOpenKeyExW / bp GetWindowTextW
3. 触发校验（点"注册"/输入假码）
4. 栈回溯（Ctrl+K）找调用者 → 在调用者下断 → 看比较的两个缓冲区
5. 改内存/寄存器试跳（ZF 取反）→ 确认分支点 → 再落 Patch
```

WinDbg（内核/崩溃 dump）：

```
!analyze -v
lm              # 模块列表与基址
!peb            # PEB（含 BeingDebugged / 命令行）
bp <module>!<func>
```

## 4. 去壳 / dump

- UPX：`upx -d <file> -o <file>.unpacked`
- 自定义壳：在 `VirtualAlloc` + `VirtualProtect(PAGE_EXECUTE_READWRITE)` 后下断，等 OEP 出现，用 Scylla / pe-sieve dump + 修 IAT。
- 进程镂空（process hollowing）：`NtUnmapViewOfSection` + `WriteProcessMemory` + `ResumeThread`，dump 挂起进程的主模块。

## 5. Patch 与验证

```powershell
# 记录原始字节
Format-Hex -Path <target>.exe -Offset 0x1234 -Count 16

# 改一个条件跳转（74→EB 即 jz→jmp，或反之）
$b=[IO.File]::ReadAllBytes("$PWD\<target>.exe"); $b[0x1234]=0xEB; [IO.File]::WriteAllBytes("$PWD\<target>.patched.exe",$b)
```

- 改完必须**跑一遍目标**确认行为（不是只看反汇编）。
- 签名校验（Authenticode）：改过的 PE 签名失效，`Get-AuthenticodeSignature` 会报 `HashMismatch`；绕过方式看目标自己是否校验。
- 落台账：`rev_patch_add`（`kind=byte|branch|import`，写 `patch_text`），验证后 `rev_patch_apply` 标 applied。

## 常见坑

- **ASLR 后地址会变**：静态地址只在"关闭 ASLR"或"按模块基址+偏移"时可用，写 Patch 用文件偏移不要用 VA。
- **x86 与 x64 调用约定不同**（`__stdcall` vs `__fastcall`），栈回溯看错寄存器会白跟。
- **.NET 程序集**要先 `dnSpy`/`ILSpy` 反编译成 C#，在 IL 层改比机器码容易得多。
- **加壳程序**别急着 Patch：先脱壳，否则你改的是壳。