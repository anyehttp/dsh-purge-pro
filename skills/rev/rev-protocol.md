---
name: rev-protocol
description: 【协议】私有协议逆向：抓包、字段还原、状态机、序列化格式（protobuf/TLV/自定义二进制）、响应结构，写解析器验证
whenToUse: 目标是 App 与服务器的私有协议、二进制协议、无文档 API 时
role: exec
category: 协议
tags: [protocol, wireshark, protobuf, tlv, mitm]
enabled: true
---

# 协议逆向

目标是「App/客户端怎么跟服务器说话」：把字段、类型、状态机还原出来，最终写出能自己收发验证的解析器。

## 1. 抓包

```bash
# HTTPS 走 mitmproxy（客户端装证书）
mitmproxy -p 8080 -w capture.flow
# 明文/其它走 tshark
tshark -i eth0 -f "host <server>" -w cap.pcapng
# 已有 pcap 直接看字段
tshark -r cap.pcapng -Y "tcp" -T fields -e tcp.payload
```

- 优先用 `rev_recipe_run id=web.tls-fingerprint` 处理 TLS 指纹问题。
- 内网直连优先抓真实流量，别用模拟器抓——重放可能失真。

## 2. 找请求-响应对

1. 按会话过滤：`tshark -r cap.pcapng -Y "tcp.stream eq 0" -V`。
2. 用 `mitmproxy` 的 flow 视图或 `mitmdump -n -r capture.flow` 把 req/resp 对齐。
3. 对每个端点记：URL/命令字、请求字节、响应字节、触发动作。

## 3. 字段还原（三类格式）

**protobuf**：高熵短字节 + `08/10/18` 开头 → 用 `protoc --decode_raw` 看字段号：

```bash
protoc --decode_raw < resp.bin
# 有 .proto 猜测时
protoc --decode=pkg.Msg schema.proto < resp.bin
```

**TLV / 自定义二进制**：`xxd` 看结构：`[tag][len][value]` 还是定长。写最小解析器逐字段对照多组样本猜长度/类型（int32/varint/utf8/hex）。

**JSON/XML 明文**：直接看字段；重点找 `sign/mac/token/timestamp` 这些校验字段怎么算。

## 4. 状态机与校验字段

- 把请求序列按时间排，标出「握手→认证→业务」的阶段。
- 校验字段（sign/token/seq）：在客户端 JS（`rev_recipe_run id=web.js-sign-reverse`）或 so 里找生成函数；常见是 MD5/SHA256(param1=..&k=..)+盐。
- 序列号/时间戳重放：抓两包对比，找出递增字段和随机字段。

## 5. 写解析器验证

最小 Python 验证（能自己收发的才算懂）：

```python
import socket, struct
s = socket.socket(); s.connect(("host", 9000))
s.send(struct.pack(">II", 0x01, len(payload)) + payload)   # 按猜出的头格式
data = s.recv(4096)
print(data.hex())
```

- 能自己拼出「服务器接受的请求」并得到预期响应 = 协议还原成功。
- 把结论记 `rev_finding_add`：字段名/类型/校验算法/状态机图。
