---
name: rev-triage
description: 【初判】拿到任何目标先做的三件事：识别文件类型/平台/保护措施，定位入口与关键点，决定走静态还是动态；不直接贴反编译器
whenToUse: 用户刚给出一个新的软件/固件/APK/IPA/协议目标时；或不确定该选哪条逆向路线时
role: plan
category: 初判
tags: [triage, file, platform]
enabled: true
---

# 目标初判（每次新目标第一步）

> 先看清目标再动手。跳过初判直接上反编译器，九成会浪费在"这不是我以为的格式"上。

## 1. 认文件

```bash
# Linux / macOS
file <target>
ls -l <target>
xxd -l 64 <target>

# Windows（pwsh）
Get-Item <target> | Select-Object Name,Length,LastWriteTime
Format-Hex -Path <target> -Count 64
```

按 magic 分流：`MZ` → PE（Windows EXE/DLL）；`\x7fELF` → ELF；`cf fa ed fe` / `ca fe ba be` → Mach-O（含 fat binary）；`PK\x03\x04` → zip 家族（APK/JAR/IPA/docx）；`dex\n` → DEX；`\x1f\x8b` → gzip；`rdata`/`data` 段加密 → 可能加壳。

## 2. 认平台与架构

```bash
# ELF
readelf -h <target>            # Class / Machine / entry
readelf -d <target> | head -30 # 依赖库

# PE（有 python 时）
python -c "import pefile,sys; p=pefile.PE(sys.argv[1]); print(p.FILE_HEADER.Machine, p.OPTIONAL_HEADER.AddressOfEntryPoint)" <target>

# Mach-O
otool -hv <target>             # fat 里有哪些架构
otool -L <target>              # 依赖

# APK
unzip -l <target> | head -40
aapt2 dump badging <target>    # 包名/版本/权限（有 aapt2 时）

# 加固/混淆信号
unzip -l <target> | grep -Ei 'libjiagu|libshell|libdexhelper|classes\d*\.dex'
```

## 3. 找死代码抗体（加壳/混淆）

| 信号 | 含义 | 下一步 |
| --- | --- | --- |
| `UPX0/UPX1` 段名 | UPX 壳 | `upx -d` 先脱 |
| 导入表只有 `LoadLibrary`/`GetProcAddress` 两三行 | 运行时解析 | 动态跟，或找 IAT 重建 |
| `.text` 熵 > 7.2 | 加密/压缩 | 先找解密循环 |
| APK 里 `libjiagu.so` / `libshell*.so` | 加固 | 用脱壳机或 dump 内存 |
| `classes.dex` 只有几百字节 | 多 dex 或壳 | 找真实 dex |

## 4. 定路线（写进台账）

1. `rev_target_open` 建档：`id` 用简短 slug（如 `sample-notepad`），`kind` = `exe|dll|elf|macho|apk|ipa|firmware|protocol`，`format` 填 `pe32+|elf64|macho-arm64|apk|...`。
2. `rev_kb_search` 查该格式/平台条目，拿到推荐工具链与坑。
3. `rev_playbook_match` 用 `formats` / `tools` 匹配战法（`rev-windows` / `rev-android` …）。
4. `rev_step_add` 把"初判结论 + 选定路线"写成第一条流水。

## 输出（给用户或自己看）

- 一句话结论：**这是什么、什么平台、有没有保护、走静态还是动态**。
- 3 条以内的下一步动作，每条对应一个工具。
- 不确定的地方明确写"待验证"，不要猜。