---
name: ad-opsec
description: 【域渗透】AD OPSEC 与遥测：关键 Event ID、MDI/EDR 告警、最小化痕迹、清理
whenToUse: 域渗透全程，尤其在防守方有 EDR/MDI/SIEM 的环境里动手前
role: exec
category: AD
tags: [ad, opsec, telemetry, event-id, mdi, edr]
enabled: true
---

# AD OPSEC 与遥测

防守方靠 Event Log + Microsoft Defender for Identity（MDI）+ EDR 看你怎么动。OPSEC 不是「不出声」，是「出声前知道谁会听见」。

## 1. 关键 Event ID 对照（动手前先背）

| Event | 含义 | 我们的动作 |
| --- | --- | --- |
| 4624 | 登录成功 | 正常登录别大批量 |
| 4625 | 登录失败 | 密码喷洒会暴增 |
| 4662 | 目录服务复制（DCSync） | 非 DC 账号 = 必告警 |
| 4672 | 特殊权限登录 | 高权限账号 |
| 4768 | TGT 请求（AS-REP 特征） | 0x17 加密类型 |
| 4769 | 服务票据请求（Kerberoast 特征） | 0x17 加密类型 |
| 4724 | 改密码 | 改高权限账号最可疑 |
| 5136 | 目录服务属性修改 | 改 ACL/组成员 |
| 4886/4887 | 证书服务请求/签发 | ADCS ESC 攻击 |
| 5140 | 网络共享访问 | 横向访问共享 |

## 2. 动作前的检查清单

```bash
# 当前账号是谁、在哪台、什么时间
whoami /all
quser                     # 谁在远程会话
netstat -ano | findstr ESTABLISHED   # 现有连接
```

- 用**已验活的凭据**，不用可能失效的凭据反复试（4625 会堆起来）。
- 高价值动作（DCSync/黄金票据/改 ACL）放到「非核心时间段」，一次做完立刻撤。
- 优先用合法工具/自带命令（`net`、`nltest`、`dsquery`）做枚举，少上传陌生 exe。

## 3. 降低工具噪音

- impacket/certipy 从**攻击机**打，别在靶机上留工具。
- 必须上传时放 `C:\ProgramData\` 或 `%TEMP%`，用完删，改个不起眼的名字。
- PowerShell 用 `-NoP -NonI -W Hidden -Enc` 或 `-WindowStyle Hidden`，日志（4104 ScriptBlock）会记内容——避免明文密码出现在命令行。
- 密码不要出现在命令行参数：用 `read` 交互、环境变量或配置文件。
- 扫描控制速率：SMB 扫描分网段错峰，别一口气扫 /16。

## 4. 痕迹最小化

```powershell
# 清自己的登录痕迹（谨慎：清全域日志会触发「日志被清」告警）
wevtutil cl Security     # 仅在授权测试最后阶段且确有必要
# 删文件
Remove-Item C:\ProgramData\x.exe -Force
```

- 优先「不产生」而不是「事后清」。
- 清理动作本身有告警（Event 1102 日志清除），只做一次且最后做。

## 5. 记账与回滚

- 每一步用 `chain_add` 记：命令、时间、目标、产生的痕迹（Event ID）。
- 拿到的凭据 `credential_add` 时备注「何时何地获得」。
- 结束时走 `cleanup` 工具（`redteam_cleanup`）列清理项，逐条勾销。
- 授权范围外的机器/账号**绝不碰**，越界动作立即停止并上报。

## 6. 环境约束（红线）

- 不触发账号锁定（喷洒 1/24h/账号）。
- 不做破坏性操作（删文件、改配置、清日志）除非明确授权。
- 不碰生产数据、不动域控制器服务。
- 遇到蜜罐/异常目标（名字可疑、无正常用户活动）先停手核实。
