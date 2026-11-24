---
name: rev-web
description: 【Web/协议】接口与协议逆向：抓包定位、前端 JS 还原请求签名、参数链与状态机、重放与改包验证
whenToUse: 目标是网站接口、App 后端 API、私有协议或 WebSocket 通信时
role: exec
category: Web/协议
tags: [web, protocol, mitmproxy, js]
enabled: true
---

# Web / 协议逆向

## 1. 抓包（先看清再动手）

```bash
# mitmproxy：交互式最方便
mitmproxy -p 8080
# 或抓成文件后离线分析
mitmdump -w flows.mitm -p 8080
```

- HTTPS 需要装 CA（`~/.mitmproxy/mitmproxy-ca-cert.pem`），Android 7+ 还要把 CA 装进系统证书或改 `network_security_config`。
- App 内 SSL Pinning：Frida hook `TrustManager` / `OkHttp CertificatePinner`。
- 先抓**一条完整业务流**（登录 → 查数据 → 提交），不要只看单请求。

## 2. 前端 JS 还原（Web）

1. DevTools → Network → 找触发业务请求的那个 XHR/fetch。
2. 右键 → Copy as cURL，先确认重放能通。
3. 找签名参数（`sign` / `token` / `ts` / `nonce` / `X-Signature`）：
   - 全局搜参数名（`Ctrl+Shift+F`），通常在拦截器（axios interceptor）里。
   - 打断点：Sources → XHR Breakpoint → 请求 URL 关键字 → 栈回溯到签名函数。
4. 把签名函数抠出来（依赖少时直接复制到 Node 跑）：

```javascript
// 常见形态：md5(排序后的 query + salt) 或 hmac
const crypto = require('crypto');
function sign(params, salt) {
  const q = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  return crypto.createHash('md5').update(q + salt).digest('hex');
}
```

5. 验证：用 Node 算出 sign，再用 curl 重放，对比服务端响应。

## 3. App 协议（非 HTTP）

- **Protobuf/gRPC**：抓包看到二进制 → 找 `.proto`（APK 里 `assets/` 或 `META-INF/`）或用 `protoc --decode_raw` 猜结构。
- **自定义 TCP**：Wireshark 跟流，看长度前缀（2/4 字节大端/小端）与 opcode。
- **加密体**：找 `AES`/`RSA` 调用点（Java 层 `Cipher.getInstance`，native 层搜 `AES_set_encrypt_key`），key 常在 `BuildConfig` 或 native so 里。

## 4. 状态机与参数链

把一次业务拆成状态机写进台账：

```
登录 POST /api/login {user,pass,sign} → Set-Cookie: sid
取数 GET /api/list?page=1  Cookie: sid → 列表
提交 POST /api/submit {id,token,sign}  → 依赖上一步返回的 token
```

- `token` 有时效/一次性 → 批量请求要先刷新。
- 参数顺序/大小写参与签名时，改一个空格就失败。

## 5. 验证与落账

- 每条结论都要有**可重放的最小请求**（curl 或 http 文件）。
- `rev_finding_add` 记「接口 → 参数 → 签名算法 → 证据（请求/响应）」。
- `rev_artifact_add` 存抓包文件与脚本路径。

## 常见坑

- **只抓到一个请求就以为懂了**：忽略前置接口（拿 token/拿 nonce）。
- **时间戳参与签名**：重放旧请求会失败，别误判为"签名算法错"。
- **HTTP/2 + 指纹**：部分站点校验 TLS 指纹，curl 直接请求会被拒（用 `curl-impersonate` 或浏览器）。
- **混淆过的 JS**：先 `prettier` 格式化，再搜字符串（`sign`、`encrypt`）。