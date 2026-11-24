---
name: rev-zh-legacy
description: 【中文遗留】易语言/Delphi/VB P-code/16 位程序/中文加壳：识别特征、专用反编译器、字符串编码与控件定位
whenToUse: 目标是中文编写或中文加壳的程序（易语言、Delphi、VB、老 16 位）时
role: exec
category: 中文遗留
tags: [易语言, delphi, vb, p-code, 16位, 中文]
enabled: true
---

# 中文遗留技术栈逆向

国内大量「卡密/注册机/外挂/财务老软件」是易语言、Delphi、VB 写的。通用套路会卡在字符串编码和控件定位上，用这套。

## 1. 先认语言/编译器

```bash
diec target.exe          # Detect It Easy 最准：E语言/Delphi/VB6/VC++/16位
strings -el target.exe | head -40   # UTF-16 串多 = Delphi/VB/易语言
strings target.exe | grep -iE 'krnln|e语言|易语言'   # 易语言特征库名 krnln.fnr
```

- **易语言**：导入 `krnln.fnr`（核心库）、`shell.fne`、`dp1.fne`；字符串常是 GBK 存 UTF-16 显示。
- **Delphi**：`CODE`/`DATA` 段 + TForm 类名（`TForm1`），事件处理函数名 `Button1Click`。
- **VB6**：MSVBVM60.dll 导入；原生编译 vs P-code（p-code 无原生机器码，走 `vbdec`）。
- **VB P-code**：`vba` 特征、`__vba` 符号，用 `VB Decompiler`/`vbdec`。
- **16 位**：MZ 但无 PE 头，DOS stub 大，用 IDA 选 16-bit 或 `dosbox` + debug。

## 2. 易语言专项

```bash
# 专用反编译器（比 IDA 直读强很多）
# 工具有：E-Code Explorer / ECTool / 易语言分析器
grep -a "krnln" target.exe   # 确认
# 字符串：易语言文本多为 GBK，strings 先转码看
iconv -f gbk -t utf-8 strings.txt
```

- 找校验：搜「注册」「卡密」「到期」「授权」「已过期」提示串 → 附近是关键判断。
- 网络验证：易语言常用 `http读文件()`，抓包看提交的卡密和返回；服务器校验的改本地判断。
- 常见断点：`krnln` 里的字符串比较、`信息框()` 调用前。

## 3. Delphi 专项

```bash
# 交互式反编译器（比裸 IDA 快一个量级）
# Interactive Delphi Reconstructor (IDR)：还原 dfm 窗体/事件/单元名
# 没 IDR 用 Ghidra + 字符串引用
strings -el target.exe | grep -iE 'register|license|serial'
```

- 事件函数：`Button1Click` 直接定位按钮逻辑；`FormCreate` 看初始化（常含授权检查）。
- 校验常用 `CompareText`/`StrToInt`/`DateTime` 比较到期时间。

## 4. VB6 / P-code 专项

```bash
vbdec target.exe -o vb_out/       # P-code 反编译
strings target.exe | grep -iE 'license|reg|trial'
```

- 原生编译走 Ghidra；P-code 走 vbdec，找 `If`/`Call` 控制流里的校验分支。

## 5. 中文加壳识别

| 壳 | 特征 |
| --- | --- |
| VMP | `.vmp0/.vmp1` 段、`VMProtect` 串 |
| Safengine | `.se1/.se2`、反调试强 |
| 穿山甲/ACProtect | `.perplex` 段 |
| Themida/WinLicense | `.themida` 段、`WL` 串 |

先 `rev_recipe_run id=win.upx-unpack`（UPX 才管用），强壳看 `rev_recipe_run id=win.vmp-themida-triage`。

## 6. 记账

格式/语言/关键串位置/校验函数地址/网络验证点，逐条 `rev_finding_add`。
