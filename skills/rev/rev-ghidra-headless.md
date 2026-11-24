---
name: rev-ghidra-headless
description: 【Windows/Linux】Ghidra headless 自动化：无界面跑 analyzeHeadless、脚本导出反编译/函数/交叉引用、把结果落盘给 AI 读
whenToUse: 没有 GUI 或要批量/无人值守跑 Ghidra 反编译时
role: exec
category: Ghidra
tags: [ghidra, headless, decompile, scripting]
enabled: true
---

# Ghidra Headless 自动化

有 Ghidra 但没桌面、或要批量反编译时，用 headless 模式 + 脚本把伪代码和符号表导成文本，AI 直接读。

## 1. 定位 Ghidra

```bash
# 常见安装位
ls "/opt/ghidra" "$HOME/ghidra" "C:/tools/ghidra" "D:/tools/ghidra" 2>/dev/null
GHIDRA="/path/to/ghidra"
$GHIDRA/support/analyzeHeadless --version   # 自检（要 JDK）
```

## 2. 无界面分析 + 导出

```bash
OUT=~/rev-out; mkdir -p $OUT
$GHIDRA/support/analyzeHeadless $OUT proj_$$ -import target.exe -overwrite \
  -scriptPath /abs/script/dir \
  -postScript DecompileAll.java -deleteProject
```

最常用的自定义脚本（存成 `DecompileAll.java`）：

```java
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.listing.Function;
import java.io.PrintWriter;

public class DecompileAll extends GhidraScript {
  public void run() throws Exception {
    DecompInterface ifc = new DecompInterface();
    ifc.openProgram(currentProgram);
    PrintWriter w = new PrintWriter(currentProgram.getName() + ".decomp.c");
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      DecompileResults r = ifc.decompileFunction(f, 60, monitor);
      if (r != null && r.decompileCompleted())
        w.println("// ==== " + f.getName() + " @ " + f.getEntryPoint() + " ====\n" + r.getDecompiledFunction().getC());
    }
    w.close();
  }
}
```

## 3. 定位授权/校验逻辑

- 先跑 `strings`/`rev_recipe_run id=windows.triage-static` 找 `license|serial|trial|expire|key` 相关字符串。
- 在 Ghidra 里 `Search → Strings` 找到字符串地址 → 右键 `References → Show References to Address` 找到引用函数。
- headless 批处理找引用：脚本里 `findReferencesTo(address, monitor)` 遍历，或直接在导出文本里 grep 函数名交叉比对。
- 判断函数：拿到伪代码后找 `==`/`!=` 比较、`memcmp/strcmp`、返回 0/1 的布尔校验，通常是关键跳转。

## 4. 导出符号/导入表

```bash
# 不用脚本直接拿导入导出（headless 也支持）
$GHIDRA/support/analyzeHeadless $OUT proj2 -import target.dll -overwrite \
  -postScript ExportSymbols.java -deleteProject
```

## 5. 坑

- headless 必须 JDK（17 或 21）；报 `JAVA_HOME` 错误先装 JDK。
- 大二进制分析慢：先 `-processor` 限制，或只 `-import` + 手动选中函数。
- 脚本路径用绝对路径，`-scriptPath` 指向脚本所在目录。
- 别在 `analyzeHeadless` 跑的时候删 project；`-deleteProject` 让它自清。
- 结果 `.decomp.c` 是文本，交给 `rev_finding_add` 记账关键函数。
