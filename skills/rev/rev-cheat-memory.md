---
name: rev-cheat-memory
description: 【内存修改】运行时内存修改与校验绕过：定位内存中的值、Cheat Engine / Frida 扫描、指针链、反调试与检测规避
whenToUse: 目标是游戏/客户端本地校验（金币、试用期、开关），需要运行时改内存而不是改文件时
role: exec
category: 内存修改
tags: [memory, cheat, frida]
enabled: true
---

# 运行时内存修改

## 1. 先找值（Cheat Engine 思路）

1. 第一次扫描：已知当前值（如金币 100）→ `Exact Value` 扫描。
2. 让值变化（花掉/获得）→ 用新值 `Next Scan`。
3. 反复 2–3 轮把候选从几万降到个位数。
4. 逐个改值验证；找**基址 + 偏移**（pointer scan）以支持重启后仍有效。

Frida 版（不用 CE）：

```javascript
// 扫描 int32 值
const ranges = Process.enumerateRanges('rw-');
for (const r of ranges) {
  try {
    const hits = Memory.scanSync(r.base, r.size, '64 00 00 00'); // 100
    if (hits.length) console.log(r.base, hits.length);
  } catch (e) {}
}
```

## 2. 改值后必须做的验证

- 改完立刻观察 UI 是否变化（很多游戏数值来自服务端，本地只是显示）。
- 若 UI 变了但功能没变 → 真正的校验在别处（下次请求/本地二次校验）。
- 服务端权威型（online game）：本地改只影响显示，不要当作"破解成功"。

## 3. 指针链（重启不失效）

```
模块基址 + 0x1A2B3C → [ +0x10 ] → [ +0x28 ] → 值
```

CE 的 Pointer Scan 给出这条链；Frida 里写成：

```javascript
const base = Module.findBaseAddress('game.exe');
const p1 = base.add(0x1A2B3C).readPointer();
const p2 = p1.add(0x10).readPointer();
const val = p2.add(0x28);
val.writeInt(999999);
```

## 4. 反调试与检测规避（实验室视角）

- `IsDebuggerPresent` / `CheckRemoteDebuggerPresent` → hook 返回 0。
- `NtQueryInformationProcess(ProcessDebugPort)` → 返回 0。
- 时间检测（`rdtsc` 差值）→ 在 hook 里补偿。
- 线程/模块枚举检测（`CreateToolhelp32Snapshot` 找调试器模块）→ 改返回值或隐藏模块。
- 完整性自校验（CRC 自身内存）→ 同时改校验函数的期待值。

```javascript
// Frida 隐藏 frida 自身痕迹（基础版）
const mod = Process.findModuleByName('frida-agent.so');
if (mod) { /* 改 /proc/self/maps 读取结果，或 hook open/read */ }
```

## 5. 与文件 Patch 的分工

| 场景 | 用哪个 |
| --- | --- |
| 校验在启动时一次性 | 改文件（持久） |
| 校验在运行中反复 | 改内存（灵活） |
| 有自校验/CRC | 先改内存验证逻辑，再回头处理自校验 |
| 服务端权威 | 两个都没用，走协议层 |

## 坑

- **改了显示不改行为**：值可能有多份副本（UI 缓存 + 逻辑值）。
- **写入被拒绝**：内存页只读 → 先 `VirtualProtect` / `mprotect`，Frida 用 `Memory.protect`。
- **游戏有内核反作弊**：用户态改内存会被检测（这是另一个层面的问题，先确认目标有没有）。