---
name: rev-linux
description: 【Linux】ELF 逆向：readelf/objdump/strings、符号与依赖、gdb 动态调试、LD_PRELOAD 与 ptrace、patch .so 与校验绕过
whenToUse: 目标是 Linux ELF（可执行文件/so/ko）或嵌入式 Linux 程序时
role: exec
category: Linux
tags: [linux, elf, gdb, objdump]
enabled: true
---

# Linux ELF 逆向

## 1. 静态

```bash
file tgt && readelf -h tgt
readelf -d tgt | grep NEEDED        # 依赖库
readelf -sW tgt | grep -Ei 'FUNC.*GLOBAL' | head -40
objdump -d --no-show-raw-insn tgt | head -80
strings -a -n 6 tgt | sort -u | head -200
```

- **静态链接 / 去符号**：`objdump -d` 仍可用，但函数名全丢；用 Ghidra 的 signature 匹配或 FLIRT 恢复。
- **PIE**：基址随机，静态地址要按 `vaddr` 算偏移；`set disable-randomization on` 才能固定。
- **.init_array / .fini_array**：构造函数常藏反调试与解密逻辑，别只看 `main`。

## 2. 动态（gdb）

```bash
gdb -q ./tgt
set pagination off
set follow-fork-mode child
b *0x<entry>
run
# 断点：库函数 / 系统调用 / 字符串引用
b strcmp
b open
catch syscall ptrace
```

- 看参数：`x/s $rdi`（x86-64 第一参数）、`x/8gx $rsp`。
- 找校验：`rbreak strcmp` 后在命中处 `bt`（栈回溯）看谁在比较。
- 反 ptrace：命中 `ptrace(PTRACE_TRACEME)` 时改返回值：`return 0`，或 `set $rax=0` 后 `jump` 到返回点。
- 反调试检测 `/proc/self/status` 的 `TracerPid`：断 `open`+`read`，把读到内容里的 TracerPid 值改 0。

## 3. LD_PRELOAD 拦截（最省事的动态分析）

```c
// hook.c：拦截 strcmp，打印两边
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <dlfcn.h>
int strcmp(const char *a, const char *b) {
  static int (*real)(const char*, const char*);
  if (!real) real = dlsym(RTLD_NEXT, "strcmp");
  fprintf(stderr, "[cmp] %s <=> %s\n", a, b);
  return real(a, b);
}
```

```bash
gcc -shared -fPIC -ldl hook.c -o hook.so
LD_PRELOAD=./hook.so ./tgt
```

拦截 `strcmp` / `memcmp` / `open` / `fopen` / `time` / `gettimeofday` 能一次看清校验逻辑，比自己跟汇编快得多。

## 4. Patch .so / 可执行

```bash
# 定位：找条件跳转
objdump -d tgt | grep -n -A2 -B2 'call.*strcmp'

# 改字节：74 xx (je) → 90 90 (nop) 或 EB xx (jmp)
printf '\xeb' | dd of=tgt bs=1 seek=$((0x1234)) conv=notrunc

# 校验改动
sha256sum tgt tgt.patched
```

- 校验和自检：搜 `sha256` / `md5` / `crc32` 的调用点，通常在启动早期。
- `.so` 被 `dlopen` 时可能校验签名（少见），看 `dlopen` 前后逻辑。

## 5. 内核模块（.ko）

```bash
modinfo tgt.ko
readelf -sW tgt.ko | grep -E 'init|exit'
objdump -d tgt.ko | grep -A40 '<init_module>'
```

内核侧断点用 `kprobe` / `bpftrace`，别用 gdb 硬跟（会卡死）。

## 常见坑

- **strip 过**：`.symtab` 没了但 `.dynsym` 还在，导出函数仍可读。
- **C++ 符号**：`c++filt` 还原；虚表（vtable）在 `.data.rel.ro`。
- **静态链接的 musl**：系统调用直接内联 `syscall`，`b open` 断不到 → `catch syscall openat`。
- **容器内调试**：需要 `--cap-add=SYS_PTRACE` 或 `--privileged`，否则 `ptrace` 直接 EPERM。