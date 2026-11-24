---
name: rev-patch-verify
description: 【补丁验证】改完必须验证：定位校验点 → 落补丁 → 重跑目标 → 记录字节与结果；区分「试过」与「搞定」
whenToUse: 已经定位到校验/分支点、准备改二进制或字节码时；或要确认自己的补丁真的生效时
role: exec
category: 补丁验证
tags: [patch, verify, evidence]
enabled: true
---

# 补丁验证

> 不验证的 Patch 只算"试过"，不算"搞定"。每条补丁必须能对上：改了哪几个字节、用什么验证、结果是什么。

## 1. 改之前：留底

```bash
cp tgt tgt.orig && sha256sum tgt.orig > tgt.orig.sha256
```

- 文件偏移 vs 虚拟地址：**补丁永远用文件偏移**（VA 受 ASLR/基址影响）。
- 多架构（fat Mach-O / APK 多 dex）：确认改的是真正加载的那一份。

## 2. 改：三种典型形态

| 目标 | 改法 | 例 |
| --- | --- | --- |
| 条件跳转 | `74 xx`(je) → `EB xx`(jmp) 或 `90 90`(nop) | 注册校验失败跳转 |
| 返回值 | 函数开头 `B8 01 00 00 00 C3`（mov eax,1; ret） | `isLicensed()` 恒真 |
| 字符串比较 | 改比较的常量或直接短路 | 硬编码序列号 |

```bash
# 改单字节
printf '\xEB' | dd of=tgt bs=1 seek=$((0x1234)) conv=notrunc
# 改多字节（python 更稳）
python -c "import sys;p=sys.argv[1];b=bytearray(open(p,'rb').read());b[0x1234:0x1236]=b'\x90\x90';open(p,'wb').write(b)" tgt
```

## 3. 改之后：必须验证

1. **语法检查**（脚本/字节码）：`node --check`、`python -m py_compile`、`apksigner verify`。
2. **行为验证**：真的跑目标，走一遍原失败路径，看是否通过。
3. **回归**：确认补丁没有破坏其它功能（至少跑一遍主流程）。
4. **签名/校验**：APK 重签、PE 重签（如需）、macOS ad-hoc 重签。

记录到台账：

```
rev_patch_add  { target_id, finding_id, kind: 'byte|branch|return|string',
                 patch_text: '0x1234: 74 05 -> EB 05', status: 'draft' }
# 验证通过后
rev_patch_apply { patch_id, applied_at: now }
```

## 4. 常见"改了没用"的原因

- **改错文件**：真正的逻辑在另一个进程/另一个 so/dex 里。
- **改的是副本**：程序从缓存/临时目录加载（先看 `/proc/<pid>/maps` 或进程模块列表）。
- **有二次校验**：启动时校验一次、运行中再校验一次（CRC/自校验）。
- **内存里还有一份**：改文件不生效 → 得在运行时改内存（Frida/x64dbg）。
- **服务端校验**：客户端改了但服务端拒绝 → 得看协议层。

## 5. 交付口径

- 补丁要写清：**目标、偏移、原字节、新字节、验证方式、验证结果**。
- 不确定的地方标"待验证"，别把"我看它应该能过"写成"已通过"。
- 最终产物（patch 文件、脚本、dump）用 `rev_artifact_add` 登记路径。