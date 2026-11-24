---
name: rev-rea-mcp
description: 【外挂】REA（Reverse Engineer Anything）MCP 工具路由与证据规范：按目标类型选工具、summary-first、每条结论带 evidence/limitations、连接故障恢复
whenToUse: 已装 REA（rev_rea_status 显示可用）或决定用 npx rea-agents 分析二进制/JS/Electron/.NET/固件时
role: exec
category: REA
tags: [rea, mcp, decompile, electron, native, evidence]
enabled: true
---

# REA 工具路由与证据规范

REA = https://github.com/morluto/rea（npm 包 `rea-agents`）。本地分析的 MCP/CLI，结论必须带 **evidence**（证据）与 **limitations**（局限）。本 skill 是 REA 的使用方法论；具体命令见配方 `rea.*`。

## 1. 先用 rev_rea_status 判断

```bash
# 工具里直接调 rev_rea_status；CLI 等价：
rea --help 2>/dev/null || npx -y rea-agents@latest --help
```

- 没装 → `rev_recipe_run id=rea.install` 或 `npm i -g rea-agents`。
- 装了但没配 native 引擎 → JS/Electron/.NET 静态分析照跑；native 才需要 Ghidra/Hopper/IDA。
- 只有 CLI 没有 MCP：JS 树直接用 `npx -y rea-agents@latest analyze-javascript-application /abs/path --json`，不需要注册 MCP、不需要引擎。

## 2. 目标 → 工具路由（按目标类型选第一刀）

| 目标 | 工具 | 要点 |
| --- | --- | --- |
| ASAR / 解包 JS/Electron 目录 | `analyze_javascript_application` | 大目录先 `detail:"summary"` 再翻页 |
| ZIP/APK/IPA/MSIX/DMG/PyInstaller 可执行 | `open_binary` → `inspect_artifact` | 先 `summary`，PyInstaller 的 CArchive 才是应用层 |
| Android APK 代码/类/方法 | `inspect_android_package` | 找 incoming references |
| 托管 PE/CLI（.NET） | `inspect_managed_artifact` | 无需引擎 |
| native 二进制 / 分析库 | `open_binary` → `binary_overview`/`analyze_function` | 需 provider；`binary_session({})` 看引擎可用性 |
| Unity IL2CPP global-metadata.dat | `inspect_il2cpp_metadata` | 传 `binary_path` 关联地址 |
| WebAssembly | `inspect_wasm_artifact` | 需 WABT（`REA_WABT_BIN_DIRECTORY`） |
| Go/Rust 二进制 | `inspect_go_binary` / `inspect_rust_binary` | 内建元数据解析 |
| 固件（UEFI/ESP32） | `inspect_artifact` / `inspect_firmware_regions` | Linux 需 Binwalk/Unblob |
| 网页运行行为 | `capture_browser_scenario` / `list_browser_targets` | 记录+回放，不是抓源码 |
| 网络抓包（HAR/SAZ/qlog/pcap） | `inspect_web_network_capture` / `inspect_packet_capture` | pcap 需 tshark 4.x |
| SQLite 快照 / .pyc / .beam / .nupkg | `inspect_sqlite_database` / `inspect_python_pyc` / `inspect_erlang_beam` / `inspect_nuget_nupkg` | 专用无引擎工具 |

## 3. 工作习惯（summary-first + 证据）

- **summary-first**：先要 `detail:"summary"`，再按 `parent_evidence_id` 分页翻 `inspect_analysis_view`；别重复拉超大结果。
- **每条结论三件套**：区分 observations（观察到）／inferences（推断）／unknowns（未知）；引用 Evidence ID；保留 limitations 与 coverage。
- **不要臆测执行**：静态分析永远不能声称「运行时是这样」；要行为就用 runtime 工具（browser/Electron/进程捕获）。
- **不重复同一调用**：结果被截断或 `resource_constraint` 时，用保留的 evidence id 拿小视图，别原样重发。
- **收尾**：native 会话用完 `close_binary`；结束 `reset_investigation`（要留档先 `save_path` 导出 bundle）。

## 4. 故障恢复阶梯（先诊断再修）

- 工具不在/被客户端拦截 → 读连接恢复；不要为同一原因反复 setup。
- 超时 → 区分客户端超时 vs 服务端超时；Ghidra 大目标冷导入默认 330s，可用 `update_analysis_settings` 调 `ghidra.startup_timeout_ms`。
- `capability_unavailable` + `selection_reason:"ambiguous"` → 选一个候选 provider 重试。
- 引擎缺 → 用 `binary_session({})` 看可用性；Ghidra 免费首选，IDA 走现有 idb 用 `provider_id:"ida"`。

## 5. CLI 兜底（无 MCP 时）

```bash
npx -y rea-agents@latest analyze-javascript-application /absolute/path/to/app --json
rea analyze <target>          # native，需先配 provider
rea inspect-evidence-bundle   # 读导出的证据包
```

永远在目标项目外的可信目录跑；路径必须绝对。
