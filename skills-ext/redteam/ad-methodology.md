---
name: ad-methodology
description: 【域渗透】AD 域渗透方法论：先画图再动手、先收凭据再喷洒、先读图再推理，全程记红队台账
whenToUse: 目标是 Active Directory 域环境、拿到内网立足点或初始账号时
role: exec
category: AD
tags: [ad, active-directory, methodology, bloodhound, opsec]
enabled: true
---

# AD 域渗透方法论

AD 不是「打单台机器」，是「从立足点到域管」的图问题。三条铁律 + 全流程。

## 1. 三条铁律

1. **Map before exploit**（先画图再动手）：先用当前权限画出域结构（域控、OU、信任、组），别一上来就扫。
2. **Harvest before spray**（先收凭据再喷洒）：锁定账号前先收集，一次密码喷洒顶多 1 次/账号/24h，别触发锁定阈值。
3. **Collect graph before reason**（先读图再推理）：用 BloodHound CE / SharpHound 采集攻击路径，再决定下一跳，而不是靠猜。

## 2. 全流程

```
立足点 → 枚举域信息 → 画图 → 找路径 → 横向 → 域管
```

### 阶段 0：确认立足点

```powershell
whoami /all
ipconfig /all | findstr /i "dns suffix"
nltest /dclist:<domain>          # 找域控
```

记 `access_add`：每拿下一个账号/主机就记一条 access_session。

### 阶段 1：枚举域信息（低噪音）

```bash
# impacket 全家桶（Kali / pip install impacket）
GetNPUsers.py <domain>/ -usersfile users.txt -dc-ip <dc_ip> -no-pass   # AS-REP 可烤
GetUserSPNs.py <domain>/<user>:<pass> -dc-ip <dc_ip> -request          # Kerberoast
netexec smb <cidr> --gen-relay-list relay.txt                          # 找不签 SMB 的
netexec smb <cidr> -u <user> -p <pass> --shares                        # 测权限
```

### 阶段 2：画图

```bash
# BloodHound CE 采集（首选，会算最短路径）
bloodhound-python -u <user> -p <pass> -d <domain> -c All -ns <dc_ip>
# 或靶机内跑 SharpHound.exe -c All --zipfilename bh.zip
```

- 看 `Shortest Paths to Domain Admins`、`Shortest Paths to High Value Targets`。
- 每条边都要能说出「为什么」：GenericAll / WriteDACL / 强制委派 / 无约束委派 / 可读 GMSA 密码……

### 阶段 3：找路径（按攻击类型分流）

- 有 SPN 的账号 → `ext:ad-kerberos` skill（Kerberoasting）
- 证书服务 → `ext:ad-adcs` skill（ESC1-17）
- ACL 滥用 → `ext:ad-acl` skill（GenericAll/WriteDACL/DCSync）
- 防 EDR/告警 → `ext:ad-opsec` skill（Event ID 与 MDI 遥测）

### 阶段 4：每跳记账

拿下新账号/新主机/新凭据，逐条记：
- `credential_add`（账密/哈希/票据）
- `access_add`（能登录哪台）
- `chain_add`（攻击链步骤）
- `asset_add`（新发现的资产）

## 3. 环境约束

- 每次行动前确认 scope（`redteam_scope_check`）；越界不碰。
- 生产域：**禁止** lockout、禁止大规模扫描、禁止破坏性操作。
- 目标优先顺序：域管 > 高价值主机（CA/Exchange/SQL/文件服务器）> 普通用户。
- 拿到账密先测有效性（`netexec smb --shares`）再标记，别把死凭据记账。

## 4. 常见翻车点

- 密码喷洒太猛触发锁定 → 1/24h/账号 上限。
- SharpHound 太大声 → 用 `--exclude-dc` 或分时采集。
- 用死凭据反复登录 → 先验证。
- 忽略 Kerberos 票据生命周期 → 记录 `mimikatz # sekurlsa::tickets` 或 `Rubeus` 的时间。
