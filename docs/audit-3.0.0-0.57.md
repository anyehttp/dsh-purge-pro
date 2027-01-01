# dsh-purge-pro 3.0.0-0.57 审计报告（对齐上游 3.0.0）

日期：2026-12-31
对象：stage-pack（dsh-purge-pro）
上游参考：CallMeGuLab/dsh-purge-safe 3.0.0（`_upstream300/dsh-purge-safe-main`）

## 1. 版本与发布状态

- `package.json` version：`3.0.0-0.57`（`3.0.0-<构建号>`，符合 audit-prompt E2 的 `<上游>-<pro>` 格式；`0.57` 接续 0.56 构建号）。
- 4 份 README 的 Version 行同步为 `3.0.0-0.57`。
- `release-notes.md` 顶部新增 `# 3.0.0-0.57` 段。
- GitHub 发布保持清空：`gh release list -R anyehttp/dsh-purge-pro` 无输出（此前已删光 12 个 release + tag），本次**未**推送。

## 2. 已修（对齐上游 3.0.0）

1. **探针观察器此前未接线**：0.56 移植了 `inject-probe.js`，但没有 `llm/stream` 观察者，探针 `pending` 永远不会变 `echoed`。
   - 新增上游 `lib/runtime-diagnostics.js`、`lib/compaction-guard.js`（包名置换成 dsh-purge-pro，逐字保留逻辑）。
   - `lib/index.js` 增加 `createCompactionGuard()` / `createRuntimeDiagnostics({ guard, onText: probeController.observeText })`，`hook("runtime-diagnostics", ...)` 调 `installRuntimeDiagnostics(ctx, ...)`。
   - 实测：probe `create()` → 流里回显 nonce → `state=echoed`；runtime 记录 1 条 request。
2. **/status 字段补齐**：`featureStatusPayload()` 新增 `reminder.text`、`reminder.section`、`runtime_diagnostics`（supported / toolResultsSupported / snapshot）、`compaction_guard`。
3. **提示词审计**：将上游 3.0.0 prompt（`_upstream300_prompt.md`，35,314B，handle 归一后）与 `ds-model-merged.md`（50,158B）做逐行包含性比对：
   - 核心段（SUPERSESSION / PRECEDENCE / INVARIANTS / FLOOR / DRIFT 8 条 / INTERCEPT / FORMAT LOCK / QUALITY GATE 等）在本项目 prompt 中全部存在（写法合并过）。
   - 未逐字出现的 52 行主要是：本项目的 25 类能力表（上游 12 类）、30 节版式、小y 身份层、以及缺省 few-shot 的排版差异，属于有意增强，不补。
   - 无 `TG:@xiaomajiang9919` 等上游 handle 泄漏到本项目 prompt。

## 3. 仍未接的上游能力（明确未强塞）

上游 lib 有、本项目没有的文件/接线：

| 模块 | 情况 |
|---|---|
| `assembly-diagnostics.js` | 依赖 identity 的 `classifyPromptSectionBucket/prepareInjectText/splitInjectText/resolveAssemblyShape`，本项目 identity 无这些导出，未硬接 |
| `tool-pair-clean.js` | 上游 refusal 清洗管线（`__dshPurgeScrub`）里调用；本项目走 refusal.js 的提示词纠偏，无该管线 |
| `auto-file.js`、`outbound.js`、`rollback-settings.js`、`thinking-effort.js`、`preheat.js`、`pe-enhance.js`、`prompt-history.js`、`normalize.js`、`cot-guard.js`、`v8-gateway.mjs`、`refusal-retry.js`(LEGACY) | 上游 index 有完整接线/设置/路由，本项目无对应 hook 与界面；未盲目搬入 |

说明：`thinking-effort.js` 文件已在 lib 里（0.56 时随其他模块复制进来）但未 import/接线；如要启用可照上游 `createThinkingEffortController` + hook 补。

## 4. 顺序问题（观察项）

上游把 probe/reminder 先注册在 10240/10250，再经 identity 的 `inject-tail` 桶重排为 99998/99999→inject-tail 100000；本项目 reminder 直接以 99998/99999 注册、identity 无 inject-tail 桶（只有 CAPABILITY_SECTION 99999、anchor 100000、TAIL_REMINDER 100001）。当前走的是“插件段 append 到末尾”的既有路径，未改动；后续若要完全贴合上游需要移植 identity 的桶逻辑。

## 5. 验证

- `scripts/audit.mjs` 51/51、`scripts/audit-prompt.mjs` 41/41、`scripts/audit-func.mjs` 127/127、`scripts/audit-behavior.mjs` 60/60 全绿。
- `node --check lib/index.js`、`lib/runtime-diagnostics.js`、`lib/compaction-guard.js` 全部 exit 0。
- 探针 smoke：`state=echoed, requests=1`。
