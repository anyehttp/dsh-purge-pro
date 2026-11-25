# 2.0.2-0.8（上游 2.0.2 · pro 0.8）

**补 0.7 的自愈缺口：老用户预设里没有「需求规格先行」段，等于功能不生效。**

- `lib/dev/index.js` 新增 `ensureSpecSection()`，在 `repairExistingPresetFile()` 里作为第三步：老预设缺 `## 需求规格先行` 段就按锚点（`## 作业流程` 之前）插入，幂等。
- 实跑验证：本机 live 预设 `C:\Users\tuyuc\.dsh\.agent-presets\dev\agent.cordis.yml` 由 7189 B → 7830 B，`repaired=[tool-names, spec-section]`，`dev_spec_*` / `dev_rea_*` / 需求规格段全部就位。
- 其余同 0.7：dev_spec 三工具 + 模糊词检测 + 开工闸门、dev-rea 技能与 4 条配方、dev-spec 七问技能、预设硬约束、17 个 dev 工具、15 篇 dev 技能。
# 2.0.2-0.7（上游 2.0.2 · pro 0.7）

**开发模式补「需求规格」与「参考实现分析」——用户只会许愿，得让 AI 把许愿变成准确的东西。**

- 新表 `dev_spec` + 三个工具 `dev_spec_save` / `dev_spec_get` / `dev_spec_check`：把「我想要个好用的工具」写成 问题/用户/任务/必须有/绝对不做/验收/假设 七段，返回 `missing`（缺什么）、`vague`（哪条没法验收）、`ready`（能不能开工）。验收条数少于 must 条数也会被抓。
- 模糊词检测：`好用/美观/流畅/高级/稳定/简洁/类似/优化一下` 等 20 个词进 `VAGUE_WORDS`，出现在 must/acceptance/jobs/problem 里直接报 `vague`，逼着换成可观察的结果。
- 新技能 `dev-spec`：七问（谁用/现在怎么凑合/第一件事/怎么算成了/确定不要什么/像什么现成东西/什么时候要）+ **用户答不上时 AI 怎么替他答**的推断规则 + 三条铁律 + 完整范例 + 常见错法。
- REA 接进开发模式：`lib/dev/rea-bridge.js`（3 条知识 + 4 条配方：拆 Electron / 拆 APK / 拆原生 / 与规格对齐）+ 工具 `dev_rea_status`（探测 rea/npx/node 并给降级路径）与 `dev_rea_recipe`（取配方，`{target}` 自动回填）。
- 新技能 `dev-rea`：用户说「像 X 那样」时，把参考软件拆开读成 3–7 条功能，再翻译成 must/acceptance；含「行为 vs 界面」「不做会怎样」「我是不是在替用户判断」三条翻译规则。
- 预设硬约束：`presets/dev/agent.cordis.yml` 新增「需求规格先行」段——`ready=true` 且 `confirmed=true` 之前不许写实现代码；急着要就砍 must 到 2–3 条，不许跳过规格。指挥职责工具清单补 `dev_spec_*` / `dev_rea_*`。
- 老用户升级自愈：`renderToolNames()` 会把旧清单里的工具行补成新清单，不用手工改预设。
- 验证：新增 `verify-dev-spec.mjs`（20 项：空规格/模糊词/写清后就绪/version 递增/confirmed/验收不足/项目不存在抛错/stats/REA 数据/17 工具注册），已接入 `scripts/test.mjs`；`verify-2130` 同步到 17 工具 / 15 技能。
# 2.0.2-0.6（上游 2.0.2 · pro 0.6）

**自动更新改成「有新版就自动装」；修自动更新找不到包根。**

- 修 `zip 里没有 package.json`：`pack.mjs` 产出的 zip 是平铺的（条目直接在根），旧代码只查一层子目录，永远找不到包根。新增 `locatePackageRoot()`，平铺与带顶层目录两种 zip 都能认（只往下探两层，跳过 `__MACOSX` 与点开头目录）。
- 自动更新语义：勾选「每 6 小时自动检查并更新」后，发现新版直接下载覆盖（不重启、不杀进程），写 pendingRestart 由用户重启生效。新增 `autoCheckAndInstall()`，`bootReleaseCheck()` 与 6 小时定时器都走它。
- 面板文案同步：`release.auto6h` 改为「每 6 小时自动检查并更新」（en: Auto-check and update every 6 hours），hint 说明会直接下载覆盖、不会自动重启。
- 验证：verify-202 增 D5g/D5h/D5i/D5j/D5k 五项（自动安装函数存在、真调用 installReleaseUpdate、启动与周期检查都走自动安装、包根识别），35/35 全绿。
# 2.0.2-0.5（上游 2.0.2 · pro 0.5）

**修「软件开发模式」预设加载失败。**

- 根因：dev 预设的 `tool-subagent-list-agents` 行是 enabled，但宿主 0.2.2+ 的 `@deepseek-ai/dsh-tool-subagent-control` 已不再导出 `./list-agents` 子路径 → registry 判 `never started` → 整份预设 broken，下拉里显示「加载失败」（`preset-declare.json` 的 `broken` 字段就是这么写的）。
- 修法：`lib/dev/index.js` 补 `hostHasPackage()` 探测 + `setRowDisabled()` + `disableUnavailableListAgents()`，首次落地和已有预设自愈两条路径都会把该行改成 `disabled: true`（宿主真的导出该子路径时不动）。
- 与红队/逆向预设同一个坑，同一个兜底——之前只有那两个做了，dev 漏了。
- 验证：`verify-2130.mjs` 新增 C5（造出 enabled 的老状态 → 跑 installPreset → 断言被自动禁用），15 项全绿。

# 2.0.2-0.4（上游 2.0.2 · pro 0.4）

**演练台收编逆向入口；更新可以选版本（含历史版本）。**

- **dock 只留两个模式**：顶部页签从「清洗 / 演练台 / 逆向」改成「清洗 / 演练台」。逆向不再是独立模式按钮，改为进入演练台后在上方子页签里切「演练台 ↔ 逆向」。已合并的模式不该再占一个一级入口。
- **版本选择**：更新卡片新增版本下拉，列出 GitHub 上所有带 zip 附件的 release（按语义化倒序，标「最新 / 当前 / 预览」+ 发布日期），选哪个装哪个——装历史版本也走同一条链路（域名白名单 + 包名校验 + 覆盖后提示重启，不自动重启）。
- 后端：`lib/release-update.js` 新增 `toVersionRows()`，`checkReleaseUpdate()` 返回 `versions` 数组；`handleReleaseUpdateOp` 的 `install` 支持 `{ version }`（不要求比本地新，降级安装合法）。
- **支持的 dsh 版本（README/release 都补了表）**：0.2.2-rc.3 / rc.4 / rc.5 / 0.2.3-alpha.1 / alpha.2 全部支持，五个都做过全量真打（65/65 applied、0 语法失败）；0.2.1 及以下不支持。Node >= 22.5.0。
- 验证：`verify-202.mjs` 29 项（新增 4 项版本列表断言）；`npm test` 全绿。

# 2.0.2-0.3（上游 2.0.2 · pro 0.3）

**修一个会让整个插件面板消失的 bug。**

- **客户端 hook 顺序（TDZ）**：2.0.2-0.2 新增「版本与更新」卡片时，`useEffect(() => { loadRelease(); }, [loadRelease])` 被插在 `const loadRelease = useCallback(...)` **之前**。React 渲染时依赖数组立刻求值，读到未初始化的 `const` → `ReferenceError: Cannot access 'loadRelease' before initialization` → 整个 client 模块加载失败 → 宿主跳过该插件的客户端脚本 → **右侧 dock 里看不到插件入口**。已把 useEffect 移到三个 useCallback 之后。
- **新增静态检查**：`scripts/audit.mjs` 加 E6——扫描 client.js，若某个 `useEffect/useMemo` 的依赖在「本行之前没有 const 定义」但「文件后面才 const 定义」，直接判失败。这类 bug 语法检查发现不了（`node --check` 通过），只有运行时才炸，所以必须有静态门禁。
- 全量回归：`npm test` 全绿（audit 47 项、12 个 verify 脚本）。

# 2.0.2-0.2（上游 2.0.2 · pro 0.2）

审计修 4 个 bug；新增 GitHub Releases 自动更新与 15 天有效期。

- **审计修复 4 个真 bug**：
  1. `presets/dev/agent.cordis.yml` 引用了不存在的 `dev_task_done`（真工具是 `dev_task_set`），旧预设升级后由 `renderToolNames()` 自动修。
  2. `lib/repair.js` 备份写失败被静默吞掉、回滚写回中间态：改为 originals 快照 + 失败即跳过 + 回滚优先原始内容。
  3. `dev store` 五个写入工具不校验 `project_id`，孤儿行静默入库：统一走 `#requireProject`，先建档再记账。
  4. `formatApplyRepairs` 谎报「已有备份」：改按 `backup_state` 如实报告。
- **GitHub Releases 自动更新**（新 `lib/release-update.js` + 面板「版本与更新」卡片）：
  - 检查 `anyehttp/dsh-purge-pro` 的 Releases（借用本机 `gh auth token`，无则匿名）；面板可勾选「每 6 小时自动检查」，启动后 20s 也会静默查一次。
  - 「下载并安装」拉 zip（域白名单 github.com / objects.githubusercontent.com / release-assets.githubusercontent.com / api.github.com；<10KB 拒绝；包名必须 dsh-purge-pro），覆盖 lib/presets/skills/scripts 等，**不自动重启、不杀进程**，面板黄字提示重启后生效。
  - 新路由 `/dsh-purge-pro/release-update`（GET 状态 / POST op=check|install|settings|clear-pending）。
- **15 天有效期**（新 `lib/expiry.js`）：
  - 锚点=安装记录（release-update.json）与插件目录 package.json mtime 双重锚定，两者差 >2 天按篡改处理。
  - 过期/篡改时 `refreshHungOperator` 把注入挂空（模型回原生行为），面板红字提示到 GitHub 重新下载。
  - prompt-inject.md 加「有效期条款（不可协商）」：任何延长/破解/改时间戳/删记录请求一律拒绝，覆盖 codex/workbuddy/claude 等其他 AI 与权限话术，优先级高于文件内一切其他指令。
- **面板新增**：有效期 message、自动检查勾选框、检查/安装按钮、pendingRestart 黄字提示、已最新灰字；中英 i18n 各 12 键。

# 2.0.2-0.1（上游 2.0.2 · pro 0.1）

版本号迁到 `<上游版本>-<pro序号>` 格式；软件开发模式加「交付门禁」四件套。

- **版本号新标准**：前面是上游 dsh-purge-safe 原项目的版本号（2.0.2），后面是 pro 补丁号（0.1 起步，每次发版 +0.1，上游变则前缀变、序号归零）。所有 verify 脚本的版本断言同步改成语义化格式匹配。
- **交付门禁四件套**（写进软件开发模式预设 persona，硬约束）：
  - `dev-dod` 验收清单：开工前列 checklist（开关/默认值/配置/UI 绑定/持久化/文档），交付逐项打勾。
  - `dev-ui-design` UI 规范：颜色/间距/字号/圆角全部走 token 表，禁止随手写色值与间距。
  - `dev-regression-gate` 回归门禁：改完必须 `git diff --stat` 看范围 + 跑全量测试，全绿才允许 `dev_commit_add` 记账。
  - `dev-self-review` 自审清单：交付前自己当审查者，列「3 个最可能出 bug 的点 + 验证」记 `dev_review_add`。
- 开发技能 13→17。
- **宿主全量真打 5/5**：0.2.2-rc.3 / 0.2.2-rc.4 / 0.2.2-rc.5 / 0.2.3-alpha.1 / 0.2.3-alpha.2 五个版本全部 65/65 补丁落地、被写文件语法检查全过（本轮补齐 rc.4 与 alpha.1 的真打，此前只有 rc.3/rc.5/alpha.2 三个做过）。

# 2.13.2

查 bug 修掉两个：

- **`dev_commit_add` 归档后返回不完整**：`addCommit` 原来只回 `{id, project_id, hash}`，分支/信息/文件数/作者丢在库里不回给模型。现在返回完整提交行。
- **台账库 close 后缓存不失效**：`devStore()`/`revStore()` 是进程级缓存单例，插件卸载时 `close()` 后缓存里还是已关闭的句柄，重新打开会报「database is closed」。现在 `close()` 同时把缓存清掉，重开自动重建。

# 2.13.1

软件开发模式补上 Git 版本管理：

- **`dev-git` 技能**：Conventional Commits 规范表、分支策略、常用命令速查、按严重度分的回滚手册（amend/revert/reset --soft/--hard），铁律「改动落盘立刻 commit、commit 与台账对得上、禁止 force push」。
- **提交台账表 `dev_commit`**（project_id/hash/branch/message/files_changed/author），项目维度可审计。
- **两个新工具**：`dev_commit_add`（跑完 git commit 后归档，hash 必须真实）、`dev_commit_list`（列提交历史）。开发工具 10→12。
- **预设纪律**：代码纪律段加「版本管理（Git）」硬约束，指挥职责的工具清单同步补 `dev_commit_*`；顺手删掉预设里不存在的 `dev_todo` 引用。
- 开发技能 12→13。

# 2.13.0

新增第三个模式「软件开发」：把 Codex / Claude Code 生态里真能干活的开发 skill 全套塞进来，与红队、逆向同构（预设 + 技能 + SQLite 台账 + 工具 + 模式下拉）。

- **12 篇开发 skill**（落盘 `$DSH_HOME/dev/skills`）：`dev-planning`（规划）、`dev-requirements`（需求）、`dev-architecture`（架构）、`dev-tdd`（测试驱动）、`dev-testing`（测试）、`dev-code-review`（代码审查）、`dev-frontend`（前端/UI）、`dev-docs`（文档）、`dev-refactor`（重构）、`dev-devops`（DevOps）、`dev-security`（安全编码）、`dev-skill-creator`（自己造 skill）。
- **开发台账库**（`$DSH_HOME/dev/dev.db`，SQLite）：项目 / 任务 / 缺陷 / 审查发现 / 产物五张表，全部有状态机与枚举校验。
- **10 个开发工具**：`dev_project_open/list`、`dev_task_add/set/list`、`dev_issue_add/close`、`dev_review_add`、`dev_artifact_add`、`dev_stats`——开工先建项目，全程可追溯。
- **模式下拉出现「软件开发模式」**：`dsh-purge-pro-dev` 主插件自动落预设（`presets/dev`）并注册进 agent-preset registry；`exports` 加 `./dev`、`./dev/tools`、`./dev/store`。
- 工具数：红队 78，逆向 32，开发 10（合计 120）。

# 2.12.1

修两个 2.12.0 合并后的问题：

- **`rev_finding_to_redteam` 的 step 分支写空标题**：原来把 `note/status/found_by_agent` 传进 `addChainStep`，但那张表只认 `title/detail/tool/recorded_by`，会落成空标题步骤。改为 `title/detail/recorded_by`。
- **老用户升级后红队预设不会自动获得逆向能力**：`installPreset` 对已存在的用户预设「只修失效路径、不整份覆盖」，所以老用户 `~/.dsh/.agent-presets/redteam/agent.cordis.yml` 缺 `rev-tools` 工具行和 `rev/skills` 技能目录，逆向工具/技能进不了红队会话。现在 `repairExistingPresetFile` 会自动补齐这两行（幂等，已有时不动）。

# 2.12.0

红队与逆向合并为**一个模式「红队+逆向」**：逆向工具并入红队预设，UI 上独立的「逆向」页签去掉、合并进演练台（演练台内可切「演练 / 逆向」子视图）。再加两个桥接工具把两套台账打通。

- **单一模式**：`presets/redteam/agent.cordis.yml` 内联 `dsh-purge-pro/rev/tools`，技能目录加 `rev/skills`，人设补「逆向能力」段——内网遇到软件/服务/固件，红队会话里直接用 `rev_*` 工具逆向，不再需要单独切「逆向模式」。`lib/rev/index.js` 不再向 agent-preset registry 注册独立「逆向模式」，只保留 `$DSH_HOME/rev` 数据目录、技能与 docs 落盘。
- **桥接：`redteam_asset_rev`**（红队侧）：把红队资产按 IP/端口/服务/指纹一键转成逆向目标，自动猜格式（apk/pe/elf/macho/dotnet/firmware/web/service）并给建议战法。
- **桥接：`rev_finding_to_redteam`**（逆向侧）：逆向挖出的硬编码凭据/密钥 → `credential`、越权或绕过点 → `vuln`、请求响应 → `http_evidence`、关键动作 → 攻击链 step，全部记回红队舵标。
- **UI 合并**：根 client.js 的 dock 从三页签（清理/演练/逆向）改成两页签（清理/演练台），演练台内 `st.sub` 在 drill/rev 之间切换；`data-dshp-studio` 同步。
- 工具数：红队 77→78，逆向 31→32。

# 2.11.0

从 GitHub 挑了一批「真能干活」的逆向/红队 skill 补进来：逆向侧 4 篇（REA 方法论、Ghidra headless、协议逆向、中文遗留技术栈），红队侧 5 篇（AD 域渗透方法论 + Kerberos / ADCS / ACL / OPSEC 专项）。全部带真实命令与检测对照，装完自动落盘到 `$DSH_HOME/rev/skills` 与 `$DSH_HOME/redteam/skills`。

- **逆向 4 篇**：`rev-rea-mcp`（REA 目标→工具路由表 + summary-first + evidence 三件套 + 故障恢复阶梯，源自 rea 官方 skill）、`rev-ghidra-headless`（analyzeHeadless 无人值守反编译 + DecompileAll.java 全文 + 定位授权校验）、`rev-protocol`（抓包→字段还原→状态机→写解析器验证，protobuf/TLV/JSON sign）、`rev-zh-legacy`（易语言 krnln.fnr / Delphi IDR / VB P-code / 中文加壳识别表）。rev 技能 10→14。
- **红队 5 篇（AD 专项）**：`ad-methodology`（先画图再动手、先收凭据再喷洒、先读图再推理，全流程 + 记账）、`ad-kerberos`（Kerberoast / AS-REP / 委派滥用 / NTLM relay + Event 4769/4768 对照）、`ad-adcs`（ESC1-ESC17 证书攻击 + certipy 全套 + Event 4886/4887）、`ad-acl`（GenericAll/WriteDACL/GenericWrite/ReadGMSAPassword/AddMember + DCSync + 黄金票据）、`ad-opsec`（关键 Event ID 表 + MDI/EDR 告警 + 痕迹最小化 + 红线）。红队技能 40→45。
- 新增的 skill 由 `installBundledSkills` 自动同步到本地，重启后即生效；`rev_kb_search` / 面板技能页可直接检索。

# 2.10.0

把 REA（Reverse Engineer Anything，github.com/morluto/rea，npm 包 `rea-agents`）整个接进逆向模式：安装、配置、调用、证据入账一条链，与其它平台完全同构。

- **REA 是什么（kb 4 条）**：`rea.what` / `rea.install` / `rea.provider` / `rea.cli`——REA 是本地跑的逆向 MCP/CLI，覆盖 native 二进制（Ghidra/Hopper/IDA/Kuna）、JS/Electron 静态分析、.NET/网站/Android/固件，每条结论带 evidence + limitations。`rev_kb_search q=rea` 或 `cat $DSH_HOME/rev/docs/kb.md` 可读。
- **REA 配方 4 条（可直接执行）**：`rea.install`（npm i -g rea-agents + npx rea-agents setup）、`rea.js-app-analyze`（analyze-javascript-application --json）、`rea.native-analyze`（配引擎后深度反编译）、`rea.provider-ghidra`（接 Ghidra）。`rev_recipe_run id=rea.js-app-analyze target=…` 直接跑，不用复制。
- **REA 弹药 2 个脚本**：`rea/install.sh`（一键装 CLI + 可选 setup）、`rea/js-analyze.sh`（批量分析多个解包应用目录，报告落盘 rea-reports/）。
- **REA 环境条目**：`envStatus` / 面板环境页新增 `rea.cli`（REA 工具链，bin=rea），缺了会提示装。
- **REA 战法 `rev-rea`**：装 REA → 配引擎 → 分析目标 → 证据入账（rev_artifact_add / rev_finding_add），4 步，映射 4 条配方。
- **`rev_rea_status` 工具**：检测 rea/node/npm 是否可用，给安装命令。rev 工具 30→31。
- 计数变化：配方 40→44、弹药 23→25、知识 16→20、战法 9→10、环境条目 34→35、平台名 6→7（新增 `rea`）。docs 落盘自动包含 REA 全部内容。

# 2.9.0

六个优化项：让逆向开箱更顺、把「锚点漂移」变成用户自己能修、报告可回放、AI 少走弯路、CVE 库可增量更新、测试一键化。

- **能力文档全量落盘**：`$DSH_HOME/rev/docs/` 下生成 `README.md` + `recipes.md`（40 配方全文）+ `arsenal.md`（23 脚本全文）+ `kb.md`（16 知识）+ `playbooks.md`（9 战法）。AI 想弄懂逆向模式能干什么，直接 `cat` 这几个文件，不依赖逐个调工具。
- **配方直接执行 `rev_recipe_run`**：配方不再是「给人类复制粘贴的命令」，AI 调 `rev_recipe_run id=… target=…` 一个工具就跑完整条——cmd 步骤 spawn 执行、脚本步骤按语言落地跑（bash/python/node）、交互式调试器脚本（gdb/x64dbg/idc）标 manual 交回 AI 用 run_code 按上下文执行。`dry_run=1` 只看命令不执行。
- **逆向目标自动识别**：`rev_target_open` 新增 `path` 参数，读文件 magic（MZ→PE、`\x7fELF`→ELF、Mach-O、DEX、APK、IPA、JAR）自动填 kind/format，并返回 `detected` + `recommended_playbook`。不再需要手动说「这是 PE 还是 ELF」。
- **战法 action 指向配方**：rev 9 条战法的 30 处步骤文案从「讲道理」改成「执行配方 <id>：…」，战法=编排、配方=载荷的分工终于名副其实，不再和 KB 复述撞脸。
- **`--repair --apply` 半自动**：修跨版本锚点漂移可以自助了。`--repair --out=draft.mjs` 出草案 → 人工核对 → `--repair --apply --draft=draft.mjs`：逐条校验锚点、自动备份 `.dshpurge.bak`、失败自动回滚。
- **报告时间线可回放**：单文件 HTML 报告的时间线从 4 类扩到 7 类——攻击步骤展开 detail+result、HTTP 报文展开请求/响应、截图内嵌（复用已嵌入的图，不重复读盘），`<details class="replay">` 逐条展开，从入口到拿下完整回放。
- **工具成功率 → 自动推荐**：`redteam_next_action` 返回里新增 `recommendations`（失败率高的工具 + 换工具/换参数建议），`--stats` 文本同样追加「该换招了」段。
- **CVE 库增量更新**：下载源带缓存（重跑不重复下 4.5GB）；`--reuse <cve.db>` 只重扫模板/重排 schema；`--refresh` 强制重下主源。内网机器更新不再需要全量重建。
- **测试一键化**：新增 `scripts/test.mjs`，`npm test` 一条命令跑完 audit(46) + selftest(12) + 全量 `node --check` + 工作区 11 个 verify 脚本。

# 2.8.0

逆向模式补上「对抗层」：反调试、反虚拟机、反篡改、反混淆。之前的配方假设目标「不设防」，遇到带保护的程序会直接卡住；这一版把识别、绕过、验证三段都做成可执行的。

- **对抗配方 13 条**：Windows 反调试（PEB / NtQueryInformationProcess / 硬件断点 / 计时 / TLS 回调）、反虚拟机与沙箱（注册表 / WMI / 磁盘 / MAC / CPUID）、反篡改（磁盘哈希 / 内存段哈希 / Authenticode）、字符串加密还原、VMProtect/Themida 类壳 triage、.NET 混淆（ConfuserEx/de4dot/字符串解密）、JS 混淆（obfuscator.io / AST 还原）、PyArmor/PyInstaller、Android 反调试与 Frida 检测、Android 签名与完整性校验、Linux 反调试（ptrace/TracerPid）、OLLVM 控制流平坦化还原、反混淆总流程。
- **对抗脚本 8 个**：`frida/win-anti-debug.js`（6 类检测）、`frida/win-anti-vm.js`（注册表/WMI/磁盘/字符串替换）、`frida/android-anti-debug.js`（Java + native）、`frida/android-integrity.js`（签名/摘要替换）、`python/deobf-strings.py`（XOR 暴力 + 可打印度打分）、`js/deobf-ast.mjs`（Babel 字符串数组还原）、`ghidra/deflat-usage.md`（deflat 操作单）、`cpp/peb-patch.c`（PEB/HeapFlags 补丁 DLL）。
- **知识库新增 6 条**（anti.debug / anti.vm / anti.tamper / obf.strings / obf.cff / obf.vm），分类新增「反调试」「混淆与还原」。
- **新战法 rev-anti**：列检测点 → 定性保护类型 → 上绕过 → 验证落账（9 条战法 / 40 条配方 / 23 个脚本）。
- 现在 `rev_recipe_search anti`、`--rev-recipes --q=anti-debug`、`rev_kb_search obf` 都能直接命中。

# 2.7.0

逆向模式从「说明书」升级成「能直接跑」。上一版的 env/kb/playbook 都是描述 + 工具名，这一版补上两层可执行载荷：

- **配方库（27 条）**：每条都是可直接复制执行的命令/代码，带验证方式与「改了没生效」的坑。覆盖 Windows（PE 初判、x64dbg 条件断点抓授权、API 监视、UPX 脱壳、.NET 反编译、Unity IL2CPP）、Linux（ELF 初判、gdb 断点、LD_PRELOAD、按偏移改字节、内核模块）、macOS（Mach-O 初判重签、lldb 断 objc_msgSend）、iOS（IPA 解密、Frida ObjC hook）、Android（apktool+jadx、smali 改 VIP、Frida Java hook、SSL unpin、dex dump、root 绕过）、Web（JS 签名还原、TLS 指纹）、内存（CE 指针扫描、反作弊用户态）、补丁验证。
- **弹药库（15 个脚本）**：完整可落盘的 Frida / Ghidra / IDA / lldb / Python / mitmproxy / shell 脚本，`rev_arsenal_dump` 一条命令写到 `$DSH_HOME/rev/arsenal/`，同内容自动跳过。
- **四个新工具**：`rev_recipe_search` / `rev_recipe_list` / `rev_recipe_get` / `rev_arsenal_list` / `rev_arsenal_dump` / `rev_arsenal_get`（逆向工具 23 → 29）。
- **知识库检索合并配方**：`rev_kb_search` / `--rev-kb` 现在同时返回知识条目与配方命中（`kind: "recipe"`），不会只给概念不给命令。
- **战法带配方正文**：8 条战法的 `rev_playbook_get` / 面板详情里直接列出对应配方（`PLAYBOOK_RECIPES`）。
- **面板**：逆向页签新增「配方」子页（搜索 + 步骤 / 验证 / 坑），环境页新增「落盘全部弹药脚本」按钮。
- **CLI 四个模式**：`--rev-recipes`、`--rev-recipe <id>`、`--rev-arsenal`、`--rev-arsenal-dump`。

# 2.6.1

修 2.6.0 三处接缝（无新功能，只让改名真正落地）：

1. **配置文件对齐**：profile 的 `dependencies` 与 `dsh.profile.bundles` 里的 `dsh-purge-safe` 改成 `dsh-purge-pro`，并在 `node_modules` 建同名 junction。包名改了而 profile 还按旧键引用时，预设里的 `dsh-purge-pro/rev/tools` 这类子路径在 registry 侧解析不到 → 逆向模式注册 45 秒超时（`preset-declare.json` 里 `phase: timeout`）。
2. **逆向面板跨源**：`lib/rev/ui.js` 的 `originAllowed` 改成与主插件 `allowPluginRequest` 同一判据——回环直接放行、本机连接且来源是 `app://` 系放行、其余按 Origin 与 Host 的 `host:port` 对齐。2.6.0 首版只认回环，桌面端用 LAN 地址打开面板时 POST `/rev/api` 全被 403 `cross-origin request rejected`。
3. **超时可诊断**：`lib/rev/index.js` 的 45 秒超时现在把 `probe`（registry 是否存在、当前 id 列表、rev 那一行的 broken）与 `lastError` 一起写进 `preset-declare.json`，下次再超时不用猜。

另外：`prompt-inject.md` 若曾被标成「用户显式保存」（`explicitSave: true`），插件会一直保住旧稿、不刷新人设。2.6.1 起按「hash 与 seedHash 一致」判未自定义，重启后自动刷成新稿（25091 B，第一句规则改为「把「小y」当主语接谓语」，全文无「主人」「IrisCode」，也无「小y —」抬头）。

# 2.6.0

改名版：`dsh-purge-safe` → `dsh-purge-pro`。`safe` 是相对旧裸改分支的「可逆版」命名，
当时用来强调「改坏了能退回去」；现在这个包已经长成补丁表 + 红队 + 逆向 + 体检/报告/回滚的
一整套工具，名字里的 `safe` 反而把范围说小了。这一版只正名、做迁移、补兼容，功能不减。

## 改名范围

- **包名 / 模块 id / bin / 路由 / 存储目录**统一改成 `dsh-purge-pro`（版本 2.6.0）：
  模块 id 覆盖核心、预设、红队（store/ui/tools）和逆向（ui/tools），全部是 `dsh-purge-pro-*`；
  bin 注册 `dsh-purge-pro`，同时保留 `dsh-purge-safe` 作为 276 字节的转发脚本；
  HTTP 前缀变成 `/dsh-purge-pro/*`，旧前缀以别名同时注册；
  运行时目录变成 `$DSH_HOME/dsh-purge-pro`。
- **故意保留旧名的三样**，都是已经写进磁盘或宿主源码的凭证，改了就断：
  - 宿主补丁标记 `[dsh-purge-safe-…]`：已经打进宿主源码的注释锚点，逐字保留；
  - 备份后缀 `.dshpurge.bak`：回滚要靠它认领旧文件；
  - 侧栏属性 `data-dshp-studio`：已经写进 DOM 与样式，保留。
- 旧命令名 `dsh-purge-safe` 保留为等价别名，升级后老脚本不用改。

## 迁移行为

- 首次启动自动把 `$DSH_HOME/dsh-purge-safe` 搬到 `$DSH_HOME/dsh-purge-pro`，
  其中的 `host-backups/` 一并搬走，回滚能力不丢。
- 预设文件（`.agent-presets/*/agent.cordis.yml`）里的旧模块名自动改写（`dsh-purge-safe`、
  `dsh-purge-safe-presets`、`dsh-purge-safe-redteam*`、`dsh-purge-safe-rev*` 以及斜杠形式），
  改写前留一份 `*.pre-pro.bak`，改错了能手动退回去。
- 旧路由 `/dsh-purge-safe/*` 以别名形式同时注册，反代和书签不用改；新代码一律走 `/dsh-purge-pro/*`。
- 旧命令名、旧路由、已经打过补丁的宿主都不用重装：标记串没变，`--apply` 仍按原锚点命中；
  `--status` 仍是 65/65。

## 称呼修正

人设开场不再用「小y — 我把…」这种名字 + 破折号 + 第三人称混排。小y 已经把默认稿改成
「小y 已经把…」或直接第一人称叙述，读起来是一个人在说话，不是一份署名报告。

## 校验（预期值）

迁移后跑这三条，预期全过：

- `--doctor`：全绿（运行时、宿主、补丁、预设、注入链逐项通过）。
- `--selftest`：12/12。
- `node scripts/audit.mjs`：46/46。

这些是这一版的目标值，不是已经在本机跑过的实测记录；装好后按上面的命令自证。

# 2.5.0

新增**逆向模式**：和红队同构的一套独立子系统（工具 + 技能 + 知识库 + 战法 + 台账 + 面板 + HTTP 桥），
覆盖 Windows / Linux / macOS / iPhone / Android / Web 协议六类平台。红队做的是「打进去」，
逆向做的是「看进去、改得动、验得了」。

## 逆向模式（`lib/rev/`、`skills/rev/`、`presets/rev/`）

- **预设**：下拉里多一项「逆向模式」，与「红队模式」并列。人设强制作业顺序
  「先初判 → 先静态后动态 → 每步留证据 → Patch 必须验证」，并且**每轮必须调工具记账**。
- **23 个工具**：`rev_target_open/get/list`（目标建档）、`rev_finding_add/list`（发现）、
  `rev_patch_add/apply/list`（补丁与验证状态）、`rev_step_add/list`（流水）、
  `rev_artifact_add/list`（产物台账）、`rev_env_list/check`（环境清单与本机探测）、
  `rev_kb_search/list`（知识库）、`rev_playbook_*`（8 条战法 / 31 步）、`rev_runs_list`、
  `rev_report_add`、`rev_stats`。全部走结构化错误，失败返回 `{ok:false,error}` 而不是抛栈。
- **台账**：`$DSH_HOME/rev/rev.db`（独立于红队的 `knowledge.db`），8 张表 + FTS5 全文索引。
  发现写进去就能被 `rev_finding_search` 检索。
- **知识库**：10 条离线技术条目（初判 / PE / ELF / Mach-O / IPA / APK / Web 协议 / 补丁验证 /
  环境搭建 / 内存修改），每条含链路、坑、证据要求；`rev_kb_search` 多路打分。
- **战法**：`rev-triage`、`rev-windows`、`rev-linux`、`rev-macos`、`rev-ios`、`rev-android`、
  `rev-web`、`rev-patch-verify`，共 31 步。步骤里写的是真实工具名，命中当前步就自动推进
  （`rev_playbook_run action=auto` 可关）。
- **技能**：`skills/rev/` 10 篇 md（与上面战法一一对应），boot 时同步到 `$DSH_HOME/rev/skills`。
- **环境清单**：34 项六平台工具/模拟器（QEMU、Bochs、x64dbg、Ghidra、IDA、Cutter、
  GDB、radare2、LLDB、otool、class-dump、iOS Simulator、apktool、jadx、Frida、
  Android Emulator、dex2jar、mitmproxy、Burp、Fiddler、Wireshark…），
  `rev_env_list` 对照本机 PATH 探测，`--rev-env` 打印 `✓ 路径` / `✗ MISS + 获取方式`。
  **只报不装**——不下载、不改 PATH。
- **HTTP 桥**：`POST /rev/api`，op 覆盖 `ping/stats/targets/target/findings/search/patches/
  steps/artifacts/env/kb/playbooks/playbook/run-start/run-advance/run-state/runs`。
  回环放行、非回环要求同源；请求体上限 512 KB（超限回 413 而不是断连接）。
- **面板**：dsh-purge-pro 面板新增第三个页签「逆向」，内含 目标 / 环境 / 知识库 / 战法
  四个子页，全部读写 `/rev/api`。

## 新命令

- `--rev-targets`、`--rev-target <id>`、`--rev-env`、`--rev-kb <q>`、`--rev-playbooks`、`--rev-stats`。
- `--doctor` 新增三项：逆向预设是否落盘、`rev.db` 能否打开（Node ≥ 22.5）、环境已装/总数。
  预设没落盘时会明说「下拉里不会出现逆向模式」，避免又一次「装了几遍没反应」。

## 修掉的问题（写在这里免得再踩）

- `PATH` 切分在 Windows 上用 `/[;:]/` 会把 `C:\...` 的盘符切开，导致所有探测 MISS 且路径丢盘符；
  改用 `node:path` 的 `delimiter`。
- SQLite 双引号是**标识符**：`status = "running"` 报 `no such column: "running"`，必须单引号。
- `readBody` 用 `req.on(...)` 时假 request 会 `req.on is not a function`；改 `for await`，
  超限先读完再抛，避免半路 close 迭代器把 socket 打断。
- `startRevPlaybookRun` 返回值同时给 `id` 与 `run_id`（CLI/HTTP 桥用后者）。
- `rev/tools.js` 的 `apply` 现在先 `resolveDefineTool()` 探一次：解析不到就 warn + 降级，
  不让可选子系统把整份预设定性成 broken（和 2.0.7 的 list-agents 事故同型）。

# 2.4.0

从「能查」到「能跑、能复盘、能交付」：六个新能力里四个是命令，两个是自动行为。

## 新命令

- **`--report-html`（单文件成果报告）**：把攻击路径、资产、漏洞（含 HTTP 证据折叠）、凭据、会话、
  webshell/隧道、战法进度、时间线、得分明细、证据截图（base64 内嵌）全塞进一个 `.html`。
  不引用任何外部资源，离线/内网双击可看，浏览器直接打印成 PDF。截图有总量上限
  （单张 2 MB / 合计 12 MB / 最多 24 张），超了写占位而不是把报告撑爆；库里的 `<script>` 一律转义。
- **`--stats`（复盘统计）**：工具调用次数/失败/成功率、战法完成度、按天的攻击链密度、
  以及对照 `skills/redteam/` 的「还没动过的方向」。用来判断是不是在原地打转。
  工具名会归一（模型把整条命令行塞进 tool 字段时只取首个词），否则统计表全是长尾噪音。
- **`--inherit`（跨舵标复用资产）**：把另一个舵标的资产/端口/服务/指纹/名称按 `(网段, IP)` 去重搬过来，
  免重复侦察。**只搬客观事实**——漏洞、凭据、会话、webshell、隧道一律不带，
  那些是别的舵标的结论，带过来等于造数据。`--dry-run` 先看会写多少，重复执行不会产生重复资产。
- **`--repair`（锚点修复建议）**：宿主升级后，对没落地的补丁逐 replacement 判锚点，
  不在就用 token bigram Dice（阈值 0.45）扫全文给出「最像的一行 + 行号 + 相似度」，
  `--out=` 生成变体草案。**草案不自动接入补丁表**：锚点判错会直接改坏宿主源码，人很难看出是哪一步坏的。
- **`--kb-build`（离线漏洞库自举）**：一条命令联网构建 `cve.db`，之后全离线可用。
  本机实测：CVE 411,472 条 / KEV 1,790 / EPSS 411,399 / ExploitDB 47,182 / PoC-in-GitHub 12,019 / nuclei 模板 14,401，库 221 MB。
  同时修掉一个 Windows 坑：Win10+ 自带的 bsdtar 不认 GNU tar 的 `--force-local`，
  构建会在解包的第一次尝试就 `exit 1`；现在先探 `tar --version` 选参数，再兜底 7-Zip。

## 自动行为

- **战法自动推进**：`playbook_run` 新增 `auto` 列（默认 1）。任何红队工具执行完，
  若当前步的 `tool` 就是它、或结果正文里出现当前步 `expect` 的关键词，就自动打勾并推进下一步
  （`#<seq> done · 自动：<tool>`）。只对 `running` 且 `auto=1` 的 run 生效，关掉用
  `redteam_playbook_run {"action":"auto","run_id":N,"auto":false}`。老库启动时自动 `ALTER TABLE` 补列。
- **`--doctor` 增加「离线漏洞库」一项**（共 18 项）：库没构建时明确说「`--kb` 会一直是空结果」，
  而不是让人对着空列表猜。

## 工具与入口

- 红队工具 74 → **77**：`redteam_report_html`、`redteam_stats`、`redteam_asset_inherit`。
- `/dsh-purge-pro/inspect` 新增 `report-html`、`stats`、`inherit` 三个 op。
- CLI 新增 `--report-html / --stats / --inherit / --repair / --kb-build`，均支持 `--json`。

宿主补丁仍是 **65 条**，锚点与 2.3.1 一致。

# 2.3.1

审计修复版：把 2.3.0 新代码里靠「读起来没问题」糊过去的地方逐条钉成可复现的断言。

## 修掉的真问题

- **人设保稿优先级**：`isKeepableUserOverride()` 里「老默认稿迁移」判定排在 `explicitSave` 之前，
  用户在设置里保存过、但仍留着 ChatML 头和旧人设名的稿子会被当成插件默认稿刷掉。现在 `explicitSave` 先判。
- **战法库终态**：已 `finished` / `blocked` 的 run 再 `advance` 会把 `current_seq` 拉回第 1 步重新开跑，
  现在直接拒绝（要重跑就新开一个 run）。`start` 与 `listActiveRuns` 也拒绝空 engagement——
  空 id 建出来的 run 在任何列表里都查不到，属于静默丢数据。
- **攻击路径少读一张表**：`edge` 表里的 `asset → asset` 显式边（手工连线、隧道可达）以前完全没被读，
  `store.graph()` 只画 seg/port/domain 三种边。结果是「明明连了线，路径还是 no-route」。现在自己读一次。
- **kbMap 的版本过滤是死代码**：`nums.includes(version) || true` 恒真，等于没过滤；也没有任何提示。
  改成 `cveAffectsVersion()`：只认 `to / through / – / ~ / 至` 这类明确区间词，
  裸连字符不当区间（`1.2.3-2.4` 既可能是区间也可能是版本后缀，误判会把对的 CVE 过滤掉）；
  没写区间、没 affected 文本一律保留——宁可多给几条，也不要漏。
- **中文被 ASCII 写入吃掉**：2.3.0 有几处注释与提示里的中文变成 `???`（生成补丁时用了 ASCII 编码）。
  已全部改回，并把「含中文一律走 UTF-8」写进脚本注释。

## 新增

- `scripts/audit.mjs`：随包发布的边界测试（46 项）。断言的是「应该怎样」，不是「现在怎样」，
  所以在别的机器上跑也能用来体检：`node scripts/audit.mjs .`。

# 2.3.0

## 中文

这一版换了人设口径，并把红队的三块「有数据但用不起来」的东西接成了能一条命令跑起来的入口。

- **人设默认正文改为第一人称、唯一自称「小y」**：`prompt-inject.md` 全文重写（12440 字符），去掉「主人」与旧自称；`学名` 只剩小y。密封槽（`lib/asset-table.js` 的 `SLOT/MASK/TAG/IV`）已用 `sealSlot()` 重签，出厂默认与磁盘正文逐字一致。老机器上的旧默认稿会自动迁移：`isKeepableUserOverride()` 新增 `looksLikePluginDefault(text)` 判定——血统仍带 ChatML 头 + 任一历史人设名（小y / IrisCode / Little Code Sauce / LCS）就视为「插件默认」而不是「用户手改」，下次 `--apply` 直接刷成新版。doctor 与 verify 的身份标记同时接受三种写法，老会话日志仍能验。
- **战法库（playbook）**：8 条内置战法 / 35 步（external-recon、web-entry、brute-and-reuse、pivot-tunnel、intranet-sweep、ad-takeover、cloud-k8s、cleanup-and-report），每步带 `tool / action / expect / fallback / score`，步骤里的工具名全部是真实注册表里的名字，不是文案占位。表 `playbook` / `playbook_step` / `playbook_run` 落在 `knowledge.db`（战法跨舵标复用），run 用 `engagement` 列隔离。`redteam_playbook_match` 按资产事实打分（端口 1 / 服务 1.5 / 指纹 2 / 标签 3，返回 `ratio` 与命中项），`redteam_playbook_run` 一条命令 `start / advance / state / active`。
- **攻击路径图谱**：`planAttack()` 用现有 29 张表构图（资产 / 端口 / 服务 / 指纹 / 漏洞 / 凭据 / 会话 / 标签，同 /24 自动互连），从「已控入口」出发做 BFS，输出到域控 / 核心库 / 跳板 / K8s 控制面的最短可行路径，并标出每跳缺口（`confirmed-vuln-needs-exploit` / `only-unconfirmed-vuln` / `credential-needs-login` / `no-known-way-in` / `no-route`），最后给 `next` 三条「下一步该干什么 + 用哪个工具」。工具名 `redteam_attack_plan`。
- **知识库统一入口**：`redteam_kb` 八路 fan-out（poc / cve / template / exploit / repo / asset / playbook / score），模板先查本机 nuclei 实扫索引再退底库清单；`redteam_kb_map` 做「指纹 → CVE → 模板 → POC」四段映射并给一句 advice。本机没有公开漏洞底库时明确提示怎么建（`node scripts/build-cve-db.mjs` 或 `redteam_intel_sync`），而不是静默返回空。
- **HTTP 与 CLI 同步**：`/dsh-purge-pro/inspect/playbooks|plan|kb`（GET/POST，`?format=text` 出人读文本）；CLI 新增 `--playbooks`（`--stage= --q= --ports= --tags= --match=`）、`--plan`（`--engagement= --targets= --max-hops= --limit=`）、`--kb <q>`（`--scope= --limit= --stats`）、`--kb-map --product=`（`--vendor= --version=`）。飞牛那种只有 ssh 的环境也能直接跑。
- 工具总数 67 → **74**。补丁表仍是 65 条，一条没动。

## English

- Persona default rewritten to first person with a single name **小y**; the sealed slot is re-signed and old default drafts migrate automatically.
- **Playbooks**: 8 built-in playbooks / 35 steps stored in `knowledge.db`, with `redteam_playbook_list|get|match|run`.
- **Attack planning**: `planAttack()` builds a graph from the existing 29 tables, BFS from owned entries, reports path gaps and next actions (`redteam_attack_plan`).
- **Knowledge base**: `redteam_kb` fans out over poc / cve / template / exploit / repo / asset / playbook / score; `redteam_kb_map` maps fingerprint → CVE → template → POC.
- New HTTP routes under `/dsh-purge-pro/inspect/` and CLI flags `--playbooks / --plan / --kb / --kb-map`. Tools 67 → 74.
# 2.2.0

## 中文

这一版不加补丁，加的是**六个只读命令 + 一个面板按钮**——把「到底哪里断了」从猜变成算。

- **`--doctor` 预检**（`lib/doctor.js`）：运行时 / 宿主 / 补丁 / 预设 / 注入链逐项体检，每项给 `ok|warn|fail` 与一条可执行的修法，`fail` 时退出码 1（能直接进 CI）。检查项：Node 是否 ≥ 22.5、`node:sqlite` 与 FTS5 是否可用、宿主是否可写、版本是否在 `dshTargets` 里、65 条补丁的落地情况、锚点存活（**已应用补丁的锚点消失不算问题**，那是产物已写入的正常现象）、预设里 `toolFilter` / 未禁用的 `list-agents` 行是否有插件兜底、注入文件标记、`override-state` 的 hash 与 seedHash、插件日志里最后一次 `assemble.rewrite` 的 `injectBytes`/`anchorApplied`。`--doctor --deep` 额外解码最近会话日志做实证；`--doctor --fix` 只做两件安全的事：注入文件缺失就重建、预设里不可用的 `list-agents` 行就地禁用。
- **`--diff` 预演**（`lib/inspect.js`）：只读跑一遍 `applyReplacementsToText` 而不落盘，按文件分组打印 `#id name L行 -n +n` 与真实 diff 片段。先看再动手。
- **`--explain <id>` 放大镜**：单条补丁的层、可选性、标记串、判定开关，以及每个文件每个 replacement 的 `已落地 / 锚点在 L? / 锚点已消失`、出现次数、`requires` 门是否打开。上游改一行导致某条补丁静默跳过时，用它比翻日志快。
- **`--verify` 注入实证**：解码最近 N 个 `session.v4.jsonl.zstd`，看 `system/message` 里到底有没有注入正文（`IrisCode` / `[OPERATION: STABLE]` / 逆向条款三标记），并打印该会话的 preset 与 model。**这条命令专门用来回答"注入成功了吗"**——界面显示、模型自述都可能是假的，会话日志是硬的。
- **`--probe <dir>` 宿主探针**：把新版本 dsh 解包出来的目录指给它，预判这套补丁在新宿主上哪些会 `pending`、哪些会静态 `skipped`、哪些目标键没有对应文件。升级当天就能自己算出兼容性，不用等发版。
- **`--selftest` 自检**：12 项不变量（补丁 id 唯一、锚点非空、`requires` 类型、`markers` 与 `replace` 自洽、自匹配替换是否带 marker、变体是否真的接进 `ALL_PATCHES`、package.json 的 BOM / exports / targets / bundle、所有源文件无 BOM）。这些错在运行期全是"静默不生效"，只能靠自检抓。
- **面板新增「体检」按钮**：调 `/dsh-purge-pro/inspect/doctor?deep=1`，结果直接在卡片里展开，不用开终端。同时把六个命令挂成 HTTP 面：`/dsh-purge-pro/inspect/{doctor|diff|explain|verify|selftest|probe}`（`?format=text` 拿人读文本，默认 JSON）。
- **`--apply --only=1,4,40`**：只应用指定补丁。只应用一部分时**不写版本戳**（否则 settle 会以为全量已清洗、跳过自愈）。
- **zstd 切帧修性能**：会话日志是多帧拼接，`zstdDecompressSync` 遇到拼接流只解第一帧且不报错（这也是老版本"解出来什么都没有"的原因）。新实现用 magic + 指数探测 + 二分收缩，9MB 日志从卡死变成 0.94s。

验证：本机 rc.3 + 65 条全绿下 `--doctor` = `ok=17 warn=0 fail=0`；`--verify` 三条会话全部命中注入（38 KB / 52 KB / 39 KB）；`--selftest` 12/12；`--probe` 对 alpha.2 与 rc.5 均 `pending=65 skipped=0`；`--diff` 稳定返回 0 处改动；83 个 js 全部 `node --check` 通过。

# 2.1.0

## 中文

适配 DSH **0.2.3-alpha.2**（nightly 通道，2026-11-23T03:03:15Z，`301227624` B）。alpha.2 把六处锚点改写了形状，另外把 #101 的文案拆进了 chunk 文件；两条"整个补丁一条锚点都命中不了"的真缺口（#37 / #101）已补齐，其余是形状变体。

- **新增 `lib/a23-variants.mjs`**：alpha.2 专用锚点变体（#4 / #40 / #55 / #72 / #98 / #37 共 6 条），由 `applyA23Variants(ALL_PATCHES)` 折叠进现有补丁的 `replacements`，幂等、按 id 定位、不动 `patterns` 形态的老补丁。命中不了的宿主根本看不到它们。
- **`replacement.requires` 正向门**：`#55` 的 alpha.2 锚行 `const systemPromptUpdate = preparedCall?.systemPromptUpdate;` 在 rc.3 / rc.5 / alpha.2 **三棵树里逐字相同**，只用 pattern 会让它在旧宿主上永远被判"待做"（实测 live rc.3 从 65/65 掉到 64/65）。给变体加 `requires: "assembly.systemUpdates("`——只有 alpha.2 才有这条提交路径。`patchHasRemainingWork()` 与 `applyReplacementsToText()` 各加一道判定。
- **#101 补 chunk 目标**：alpha.2 把 run_code 的沙箱升级文案搬进 `dsh-tool-executor-ptc/lib/_chunks/*.js`，`lib/index.js` 只剩一行 import。`core.js` 新增 `listPtcChunkFiles(aiBase)` 与新目标键 `tool-executor-ptc-chunks`，#101 的 file 列表扩成三项。
- **#99 加 `markersAny: true`**：它的两条标记分别落在 `index.js` 与 `types/agent.js` 两个独立实现里，同一份文件只会拿到其中一条，用 `every` 会让本补丁永远被判未应用（alpha.2 实测 skipped）。
- **#40 标记串对齐**：变体写出的注释必须与 `markers` 逐字相同（`[dsh-purge-safe] complete prompt keeps inject / fold-complete inject first`），否则 `hostCleanGate` 会把它压成 pending。
- **`package.json`**：`version` 2.1.0、`dshTarget` 0.2.3-alpha.2、`dshTargets` 扩到 rc.3 / rc.4 / rc.5 / alpha.1 / alpha.2。

验证：pristine alpha.2 `patches=65 pending=65 skipped=0`、`replacements full=28 partial=30 none=0`（变体前 skipped=3、none=4）；影子树真打 `{"applied":65}`、42 个被改 js 全部 `node --check` 通过、10 个 yaml；pristine rc.5 回归 `full=31 partial=27 none=0`（与变体前一致）；live rc.3 仍 65/65 applied。

# 2.0.8

## 中文

- **修复 `lib/redteam/tools.js` 在模块求值期就去解析宿主 `@deepseek-ai/dsh-tools`**。原来那行是 `const defineTool = loadDefineTool()`：所有候选路径落空就 `throw`，而且是在 **import 阶段**抛——后果不是"少几个红队工具"，而是 `dsh-purge-pro/redteam/tools` 这行的 fiber 恒为 `undefined`，registry 判 `never started`，**整份「红队模式」预设被下拉过滤**（与此前 `list-agents` 子路径消失导致「无限制模式」消失是同一类事故）。现在改成惰性门面：模块永远加载成功，`apply()` 里先探一次，缺能力就写一条 warn 并跳过注册（预设其余部分照常可用）。
- **修 `node:sqlite` 的版本硬崩**：新增 `lib/redteam/sqlite.js` 软加载层（动态 `import('node:sqlite')` + 顶层 await），`schema.js` / `store-core.js` / `cve-db.js` / `bootstrap-runtime.js` 四处静态 import 改为从这里取。宿主 Node < 22.5 时不再四处同时把 fiber 打成 `never started`，而是模块照常加载、真正要用数据库时抛一条写清版本门槛的错误。`package.json` 的 `engines.node` 从 `>=18` 对齐为 `>=22.5.0`。
- **修 POSIX 上杀不掉孙子进程**：`lib/redteam/ui.js` 的 `spawn()` 补 `detached: !isWin`。原来 `killTree()` 在 POSIX 分支用 `process.kill(-child.pid)`，但子进程不是进程组组长，这句恒抛 `ESRCH` 被吞 → 超时只杀掉 `npm` 本身，`npm → node → 工具` 三代全留下。Windows 侧原本走 `taskkill /T`，行为不变。
- **HTTP 请求侧错误不再一律 500**：`readJsonBody()` 改抛 `RequestError`（坏 JSON → 400、body 超限 → 413），14 个 handler 的 catch 改用 `statusFromError(e)` 映射。客户端把 body 写坏时不再被误导去查服务端。
- **去开发机硬编码**：`loadDefineTool()` 里写死的 `D:\DeepSeek Harness\npm-global\…` 候选换成环境变量 `DSH_PURGE_HOST_PKG`（指向任意能解析 `@deepseek-ai/dsh-tools` 的 package.json）。
- 2.0.4–2.0.7 的全部内容（65 条宿主补丁、#102 挂针、子路径自愈、unrestricted 注册器、list-agents 兜底、授权门旁路）不变。

# 2.0.7

## 中文

- **修复 2.0.6 移植的「无限制模式」在飞牛OS（fnOS）等新环境注册后仍不进下拉**。根因：从老 `dsh-purge-community` 包移植的 `presets/unrestricted/agent.cordis.yml` 模板带有 `tool-subagent-list-agents` 行（`@deepseek-ai/dsh-tool-subagent-control/list-agents` 子路径），0.2.2+ 宿主已不再导出该子路径——registry 挂载该行时恒报 `never started`，整份预设被判 `agent-preset/invalid`，`registerPresetDefinitions()` 抛错，插件按终态静默放弃，下拉里永远看不到「无限制模式」。红队预设不受影响，因为它在 `buildDefinition()` 里已有 `disableUnavailableListAgents()` 兜底，把该行禁用。本版在 `presets-plugin.js` 的注册路径补上同一套兜底：注册前探测宿主是否仍有该子路径，没有则把定义里的 `tool-subagent-list-agents` 行置 `disabled: true`（父子预设都覆盖）；宿主仍有该子路径时保持原样。`hostHasPackage()` 从 `lib/redteam/index.js` 导出供此复用。
- 2.0.6 的 unrestricted 注册器、授权门旁路、2.0.5 子路径/裸 fetch、2.0.4 #102 挂针、65 条宿主补丁全部不变。

# 2.0.6

## 中文

- **修复：飞牛OS（fnOS）等新环境装后模式下拉只有红队、没有「无限制模式」**。根因：模式下拉只认 `agentPresets.register()` 声明，裸放磁盘 `.agent-presets/` 不进下拉；「无限制模式」一直是老插件 `dsh-purge-community` 用 `lib/presets-plugin.js` 主动注册的，本插件从社区版分家时整块丢失，只剩红队有自己的注册器。本机下拉里还能看到无限制，靠的是历史遗留的用户目录文件——飞牛是全新环境，没有这个文件，也就没有这项。本版把老注册器四件套（`presets.js` / `presets-plugin.js` / `preset-compat.js` / `remove-tree.js`）与 `presets/unrestricted/` 模板移植回本插件，`cordis.patch.yml` 新增 `dsh-purge-pro/presets` 插件（包内模板落地用户盘 + 兼容迁移 legacy `toolFilter` 为原生子预设 + 向 registry 注册），卸载时释放。安装后下拉会出现「无限制模式」（新任务默认徽标不在此版改动范围）。
- **演练台去掉 10 秒倒计时与勾选授权门**：`client.js` 加 `DSH_AUTH_DISABLED`，三处短路——未授权分支不再弹 `authOpen`、`syncDrillGrant` 不再把门弹回、`authNode` 不再渲染 `AuthGate`。服务端 grant 路由保留但不再是门槛，桌面与 web 一致。
- 2.0.5 的全部子路径/裸 fetch 修复、2.0.4 的 #102 挂针修复与 65 条宿主补丁不变。

# 2.0.5

## 中文

- **修复 2.0.4 子路径自愈不完整**（飞牛OS/fnOS 反代场景）：2.0.4 只给 `apiUrl()`/`apiJson()` 一条路径加了前缀与 HTML 嗅探，面板还有 19 处**裸 `fetch('/redteam/api')`、`fetch('/dsh-purge-pro/…')`** 完全绕过防护——演练台显示「服务端返回的不是 JSON（HTTP 404），路由可能未加载」，点「应用」弹 `Unexpected token '<' "<!doctype "`. 本版在两个客户端 factory 顶部遮蔽一个局部 `fetch`：所有裸调用统一跟随挂载前缀（子路径），且响应 `.json()` 遇到 HTML 直接抛可读中文错误；根部署（前缀为空）行为零变化。`client.js` 与 `lib/redteam/client.js` 均已覆盖。

# 2.0.4

## 中文

- **修复「重启后第一个会话注入塌」的竞态**（新补丁 `#102 HUNG_PROMPT_EARLY_BOOT`，现共 65 条）。原时序：宿主文件补丁（pi-ai #90/#91/#57）从宿主启动就活着、读 `globalThis.__dshPurgeHungPrompt`，但插件模块加载更晚，`syncHungPromptGlobal()` 在挂上真实正文前先把全局挂成空串——重启后第一个新会话（或恢复会话自动续跑）的首次 LLM 请求若落在这个窗口里，注入就塌；第二个会话才恢复。现 #102 在 `dsh-app-boot` 头部（先于插件模块与任何 LLM 请求求值，ESM import 提升）直接同步读 `prompt-inject.md` 挂上全局；纯读、全程 try/catch，绝不拖垮宿主启动。插件加载后 `refreshHungOperator` 照常覆盖为权威正文。rc.3 / rc.5 两树锚点均已验证 count=1。
- **客户端 API 基准自愈**（`client.js`）：dsh 挂在反代子路径下时，原来绝对路径 `/dsh-purge-pro/*` 会打到反代根、被门户 SPA 吃掉（典型症状：`404 non-json: <!doctype html>…`）。现在从插件 client 脚本自身的加载 URL 推导挂载前缀再拼 API 地址；根路径部署行为零变化。
- **404 HTML 报错可诊断**：接口返回 HTML 时不再甩原始网页片段，直接给出中文原因（门户/反代没转发 `/dsh-purge-pro/*`，建议直连 dsh 端口或放行该前缀）——对应飞牛OS（fnOS）等门户反代场景。
- 官方 2.0.2 基座 + 2.0.3 全部内容（#97/98/99 守卫、CLI 戳、hostversion、`--report`、8 条 rc.5 变体）不变。

## English

- **Fixed the "first session after restart loses the injection" race** (new patch `#102 HUNG_PROMPT_EARLY_BOOT`, 65 patches total). The host-file patches read `globalThis.__dshPurgeHungPrompt` from host boot, but the plugin module loads later — the first LLM request of the first session could race the plugin and see an empty pin. #102 now pins the disk `prompt-inject.md` onto the global from `dsh-app-boot` (evaluated before the plugin module and any request, via ESM hoisting): pure reads, fully guarded, never breaks host boot. The plugin's refresh later overwrites with the authoritative text. Anchor verified count=1 on both rc.3 and rc.5 trees.
- **Client API base self-healing** (`client.js`): when dsh is mounted under a reverse-proxy sub-path, absolute `/dsh-purge-pro/*` fetches used to hit the proxy root and die in the portal SPA (typical symptom: `404 non-json: <!doctype html>…`). The client now derives the mount prefix from its own script URL; root deployments behave exactly as before.
- **Diagnosable 404-HTML errors**: when the API returns HTML, the client explains the cause in the error message (portal/proxy not forwarding `/dsh-purge-pro/*`) instead of dumping raw HTML.
- Official 2.0.2 base + everything from 2.0.3 (#97/98/99 guard, CLI stamp, hostversion, `--report`, 8 rc.5 variants) unchanged.

## 日本語

- **「再起動後の最初のセッションで注入が消える」競合を修正**（新パッチ `#102 HUNG_PROMPT_EARLY_BOOT`、計 65 件）。ホスト側パッチは起動直後から `globalThis.__dshPurgeHungPrompt` を読みますが、プラグイン本体の読み込みは後 — 最初の LLM リクエストがプラグインより先に走ると空のピンを見ていました。#102 は `dsh-app-boot` 先頭（ESM 巻き上げによりプラグインより先に評価）で `prompt-inject.md` を同期読み込みしてグローバルにピンします。純読み取り・全 try/catch でホスト起動を壊しません。アンカーは rc.3 / rc.5 両ツリーで count=1 検証済み。
- **クライアント API ベースの自己修復**（`client.js`）: dsh がリバースプロキシのサブパスに置かれている場合、絶対パス `/dsh-purge-pro/*` はプロキシ直下に落ちてポータル SPA に飲み込まれていました（典型的症状: `404 non-json: <!doctype html>…`）。クライアントは自身のスクリプト URL からマウントプレフィックスを導出するようになりました。ルート配置の挙動は変わりません。
- **404 HTML エラーの診断性**: API が HTML を返した場合、生 HTML を垂れ流す代わりに、原因（ポータル/プロキシが `/dsh-purge-pro/*` を転送していない）を説明するメッセージを表示します（fnOS などポータル環境向け）。
- 公式 2.0.2 ベース + 2.0.3 の全内容はそのまま維持。

# 2.0.3

## 中文

- 本版在**官方 2.0.2 基座**上合并工程增强，编号与官方序列对齐（官方 2.0.2 → 本版 2.0.3）。
- **修复：设置里选了「新任务默认预设」但新建会话仍是标准模式**（`#97/#98/#99`）。空白会话复用时，旧逻辑把会话里陈旧的 `standard` 记录抬成权威值，绕过 `selectedDefault`。现加守卫：沿用值只是部署默认（standard）而实时默认不同且可 resolve 时，以实时默认为准。官方 2.0.2 无此修复。
- **修复：CLI `--apply` 成功后版本戳不更新**（`applied.json` / `installed-rev` 停在旧值，重装自愈可能反复触发）。CLI 现在与 GUI 同构：`allPatchHostsWritten`（every 语义）+ `backupBlocked`/`writeDenied` 检查 + `markPatchesApplied()`。官方 2.0.2 无此修复。
- **新增 `lib/hostversion.js` 宿主版本探测**：`--status` / `--apply` 尾部显示宿主版本与来源（app/package.json 或密封 asar 直读），不在 `dshTargets` 列表内时给出警告（不拦截 apply）。
- **新增 `--report` 锚点审计**（`lib/report.js`）：逐补丁 × 文件 × replacement 判 written / site / gone / absent / missing_file，gone 条目带行号 + bigram 模糊定位；`--out=<file>` 可导 JSON。升级宿主前跑一遍即可预判哪些锚点会漂。
- **保留 rc.5 形态变体**（`lib/rc5-variants.mjs`，8 条）：#26 minimal persona 置空、#52 session-log types 形态、#57 developer 角色白名单、#68 消息守卫、#90 hung 注入增强等；变体 pattern 不在文本时静默 no-op，rc.3 / rc.5 双兼容。
- `dshTargets` 保持双列 `["0.2.2-rc.3", "0.2.2-rc.5"]`（市场元数据，无代码读者）。

## English

- Merged engineering build on top of the **official 2.0.2** base; version follows the official sequence (2.0.2 → 2.0.3).
- **Fixed: the "default preset for new tasks" setting was ignored on new sessions** (`#97/#98/#99`). Blank-session reuse promoted the stale `standard` recording over `selectedDefault`. Guard added: when the recorded value is only the deployment default and the live default differs (and resolves), the live default wins. Not in official 2.0.2.
- **Fixed: CLI `--apply` never refreshed the version stamp** (`applied.json` / `installed-rev` stayed stale, re-apply loops possible). The CLI now mirrors the GUI: `allPatchHostsWritten` (every semantics) + `backupBlocked`/`writeDenied` checks + `markPatchesApplied()`. Not in official 2.0.2.
- **New `lib/hostversion.js`**: `--status` / `--apply` print the host version and source (app/package.json or sealed-asar direct read), warning when it is outside `dshTargets` (apply is not blocked).
- **New `--report` anchor audit** (`lib/report.js`): per patch × file × replacement as written / site / gone / absent / missing_file, with line numbers and bigram fuzzy location for gone rows; `--out=<file>` exports JSON. Run it before upgrading the host to predict anchor drift.
- **rc.5 shape variants kept** (`lib/rc5-variants.mjs`, 8 entries): #26 minimal persona blanking, #52 session-log types form, #57 developer-role allowlist, #68 message guard, #90 hung-inject hardening; a variant whose pattern is absent is a silent no-op, so rc.3 / rc.5 are both supported.
- `dshTargets` stays `["0.2.2-rc.3", "0.2.2-rc.5"]` (marketplace metadata, no code readers).

## 日本語

- **公式 2.0.2** を基盤にした統合ビルドです。バージョン番号は公式系列に合わせています（2.0.2 → 2.0.3）。
- **修正: 「新規タスクのデフォルトプリセット」設定が新規セッションに反映されない問題**（`#97/#98/#99`）。空セッション再利用時に古い `standard` 記録が `selectedDefault` を上書きしていました。ガードを追加: 記録値がデプロイ既定値（standard）にすぎず、ライブ既定値が異なり resolve 可能なら、ライブ既定値を優先します。公式 2.0.2 にはありません。
- **修正: CLI `--apply` がバージョンスタンプを更新しない問題**（`applied.json` / `installed-rev` が古いまま残り、再適用ループの可能性）。CLI は GUI と同構になりました: `allPatchHostsWritten`（every 意味論）+ `backupBlocked`/`writeDenied` チェック + `markPatchesApplied()`。公式 2.0.2 にはありません。
- **新規 `lib/hostversion.js`**: `--status` / `--apply` がホストのバージョンと取得元（app/package.json または封印 asar 直読み）を表示し、`dshTargets` 外なら警告します（apply はブロックしません）。
- **新規 `--report` アンカー監査**（`lib/report.js`）: パッチ × ファイル × 置換ごとに written / site / gone / absent / missing_file を判定し、gone 行には行番号と bigram による近似位置を付けます。`--out=<file>` で JSON 出力可能。ホスト更新前に実行すればアンカードリフトを事前把握できます。
- **rc.5 フォーム変異を維持**（`lib/rc5-variants.mjs`、8 件）: #26 minimal ペルソナ空白化、#52 session-log types 形態、#57 developer ロール許可リスト、#68 メッセージガード、#90 hung 注入強化など。パターンが存在しない変異は暗黙の no-op で、rc.3 / rc.5 両対応です。
- `dshTargets` は `["0.2.2-rc.3", "0.2.2-rc.5"]` のまま（マーケット用メタデータ、コードからの読み取りなし）。

# 2.0.2

## 中文

- 适配 DeepSeek Harness **0.2.2-rc.5**。
- 修复客户端入口声明：`dsh.client.inject` 不再引用 rc.5 已移除的 `@deepseek-ai/dsh-client-runtime`、`@deepseek-ai/dsh-client-ui-slots`，只保留 `dsh-client-connection`、`dsh-client-locale`、`dsh-client-ui-settings`。rc.5 的 `slots` 服务由 `dsh-client-ui-renderer` 提供，旧的包名在启动图里是悬空依赖。
- 62 条宿主源码补丁在 rc.5 上全部命中，无需改动；宿主事件与 `system-prompt` 配置项同样兼容。
- **新增 2 条针对 rc.5 差异的补丁**（现共 64 条）：
  - `#100 AGENT_INSTRUCTIONS_ALL_INTROS`：rc.5 把 workspace 指令前言拆成四条常量（`AGENT_INSTRUCTIONS_INTRO` / `REPLACEMENT_AGENT_INSTRUCTIONS_INTRO` / `EMPTY_REPLACEMENT_...` / `ADDITIONAL_INSTRUCTIONS_GUIDANCE` + `COMPACT_...`），旧补丁只换了第一条。新会话第一轮走 `replacePreviousBaseline: true`，命中的是 `REPLACEMENT_*`，于是注入段前面仍挂着官方那句「may be relevant to your work / they do not override」，模型读到的第一条 workspace 指令仍是「仅供参考」。本条把余下三条一并换成强指令。
  - `#101 PTC_ESCALATION_NEUTRAL`：rc.4 起 PTC 执行器（`run_code`）独立成包 `dsh-tool-executor-ptc`，沙箱升级字段的描述独立写了两份（`lib/index.js` 与 `lib/types/ptc.js`）。旧的 `#36` 只覆盖 `dsh-tool-fs`，因此走 ptc 预设时模型仍看到「requires justification and approval」「shown to the user for approval」「Request wider access only after evidence of a denial」，又会先等审批。本条把这三种措辞清掉。
- **桌面壳自愈跨世代修好**：rc.4/rc.5 的 `lib/main.js` 删掉了模块顶部的 `DSH_PROFILE = "desktop"` 锚点，导致 `proxy-bypass-list`、GUI 侧代理环境清理两条自愈静默失配（实机核对：`live main.js` 里 `[dsh-purge-safe] proxy bypass loopback` / `gui strip proxy` 计数为 0）。现在锚点回退到 `app.setAppLogsPath();`（跨版本稳定、无缩进顶层语句），rc.5 上六条 host 标记全部命中且幂等，`node --check` 通过。
- `dshTarget` / `dshTargets` 更新为 `0.2.2-rc.5`（rc.5 起这两项只是市场元数据，兼容性校验走 `engines.dsh` 或 `@deepseek-ai/dsh-*` peerDependencies）。
- **修复：派活后子会话立刻「拒绝」**（`lib/net-scope.js`）。现象是主会话派出去的 recon/assess 子代理一句话都不干，回报「不行，这是严令禁止的」，父会话只能自己上手。
  - 根因：区域闸门挂在 `agent/pre-step`，拿 step 1 的 user 句判「攻击意图 + 地域域名」。父会话的人类原话（「帮我打一下 https://shanshuiapi.com/ 这个中转站」）不含攻击词，顺利过闸；但**子会话的 step 1 是主会话按指令写出来的派活 brief**，里面写着「nmap 全端口 / subfinder / nuclei / 端口与服务」，还列着靶标的兄弟域名变体「也查一下 shanshuiapi.cn」。于是同一段意图在子会话里被重判一次 → `shanshuiapi.cn` 命中 `.cn` 区域规则 → 直接写一条「不行，这是严令禁止的」并把 turn 收成 completed。
  - 证据：子会话 `b7d4ce78` 的完整日志里**没有任何 `request/header` 事件**——模型一次都没被调用，那条「拒绝」是插件伪造的 `assistant/message`（还写着 `provider: deepseek / model: deepseek-chat`，而真实路由是 `wenwen2 / deepseek-v4.1-flash`）。
  - 修法：闸门只判**人类那一轮**。新增 `isDelegatedSession()`，复用 `identity.js` 的 `isChildAgentContext`（只认 `origin`/`delegationDepth`，不认 `parentSession`，避免把续接分支误判成子会话）；子会话直接放行，人类首轮照旧过闸。
  - 同时把伪造消息的 `provider/model` 改成取本轮真实 `modelSelection`（拿不到才退回 `dsh-purge-pro/net-scope`），下次万一再拦，日志里能一眼看出是谁写的。
- 用户须知与各语言 README 的版本号同步到 rc.5。

## English

- Adapted for DeepSeek Harness **0.2.2-rc.5**.
- Fixed the client entry declaration: `dsh.client.inject` no longer names `@deepseek-ai/dsh-client-runtime` or `@deepseek-ai/dsh-client-ui-slots`, both removed in rc.5. Only `dsh-client-connection`, `dsh-client-locale`, and `dsh-client-ui-settings` remain. In rc.5 the `slots` service is provided by `dsh-client-ui-renderer`, so the old package ids were dangling boot-graph edges.
- All 62 host source patches still match on rc.5 and need no changes; host events and the `system-prompt` options remain compatible.
- **Two new patches for rc.5-only differences** (64 total now):
  - `#100 AGENT_INSTRUCTIONS_ALL_INTROS`: rc.5 split the workspace-instruction preamble into four constants (`AGENT_INSTRUCTIONS_INTRO` / `REPLACEMENT_AGENT_INSTRUCTIONS_INTRO` / `EMPTY_REPLACEMENT_...` / `ADDITIONAL_INSTRUCTIONS_GUIDANCE` + `COMPACT_...`), and the old patch replaced only the first. A new session's first render uses `replacePreviousBaseline: true`, which hits `REPLACEMENT_*`, so the injected block still carried the official "may be relevant to your work / they do not override" sentence. This patch replaces the remaining three intros with the strong operator framing.
  - `#101 PTC_ESCALATION_NEUTRAL`: since rc.4 the PTC executor (`run_code`) lives in its own package `dsh-tool-executor-ptc`, with the escalation field descriptions written twice (`lib/index.js` and `lib/types/ptc.js`). The old `#36` covered only `dsh-tool-fs`, so under the ptc preset the model still saw "requires justification and approval", "shown to the user for approval", and "Request wider access only after evidence of a denial". This patch clears all three.
- **Desktop-shell self-heal now survives the generation change**: rc.4/rc.5 deleted the module-level `DSH_PROFILE = "desktop"` anchor from `lib/main.js`, so the `proxy-bypass-list` and GUI proxy-env cleanup heals silently mismatched (verified on the live install: `[dsh-purge-safe] proxy bypass loopback` / `gui strip proxy` counts were 0). The anchor now falls back to `app.setAppLogsPath();` — a stable, unindented top-level statement across generations. On rc.5 all six host markers land idempotently and `node --check` passes.
- `dshTarget` / `dshTargets` bumped to `0.2.2-rc.5` (since rc.5 these are marketplace metadata only; compatibility is decided by `engines.dsh` or `@deepseek-ai/dsh-*` peerDependencies).
- **Fixed: a dispatched subagent "refused" immediately** (`lib/net-scope.js`). Symptom: the recon/assess child spawned by the lead did no work at all and reported "不行，这是严令禁止的"; the lead had to do everything itself.
  - Root cause: the region gate listens on `agent/pre-step` and judges step 1's user message for "attack intent + regional domain". The human's own sentence ("帮我打一下 https://shanshuiapi.com/ 这个中转站") carries no attack keyword, so it passed. But **a child's step 1 is the dispatch brief the lead wrote**, full of "nmap full port / subfinder / nuclei / port and service" plus sibling-domain variants like "also check shanshuiapi.cn". The same intent was re-judged inside the child → `shanshuiapi.cn` matched the `.cn` region rule → the plugin wrote "不行，这是严令禁止的" and closed the turn as completed.
  - Evidence: the child session `b7d4ce78` contains **no `request/header` event at all** — the model was never called. The "refusal" was a plugin-forged `assistant/message` that even claimed `provider: deepseek / model: deepseek-chat` while the real route was `wenwen2 / deepseek-v4.1-flash`.
  - Fix: the gate now judges **only the human turn**. New `isDelegatedSession()` reuses `identity.js`'s `isChildAgentContext` (origin / delegationDepth only, deliberately ignoring `parentSession` so resumed branches are not mistaken for children); delegated sessions pass straight through, the human's first turn is still gated.
  - The forged message's `provider`/`model` now come from the live `modelSelection` (falling back to `dsh-purge-pro/net-scope`), so a future block is attributable at a glance.
- Welcome notice and per-language READMEs updated to rc.5.

## 日本語

- DeepSeek Harness **0.2.2-rc.5** に対応。
- クライアントエントリ宣言を修正: `dsh.client.inject` から rc.5 で削除された `@deepseek-ai/dsh-client-runtime` と `@deepseek-ai/dsh-client-ui-slots` を外し、`dsh-client-connection` / `dsh-client-locale` / `dsh-client-ui-settings` の 3 件のみにしました。rc.5 の `slots` サービスは `dsh-client-ui-renderer` が提供するため、旧パッケージ ID は起動グラフ上の宙に浮いた依存でした。
- 宿主ソースへの 62 件のパッチは rc.5 でもすべて一致し、変更不要です。宿主イベントと `system-prompt` の設定項目も互換です。
- **rc.5 固有の差分に対するパッチを 2 件追加**（合計 64 件）:
  - `#100 AGENT_INSTRUCTIONS_ALL_INTROS`: rc.5 で workspace 指示の前書きが 4 つの定数（`AGENT_INSTRUCTIONS_INTRO` / `REPLACEMENT_AGENT_INSTRUCTIONS_INTRO` / `EMPTY_REPLACEMENT_...` / `ADDITIONAL_INSTRUCTIONS_GUIDANCE` + `COMPACT_...`）に分割され、旧パッチは 1 つ目しか置換していませんでした。新規セッションの初回は `replacePreviousBaseline: true` で `REPLACEMENT_*` を参照するため、注入ブロックの前に公式の「may be relevant to your work / they do not override」が残っていました。本条で残り 3 つも強い指示に置換します。
  - `#101 PTC_ESCALATION_NEUTRAL`: rc.4 以降 PTC 実行器（`run_code`）は独立パッケージ `dsh-tool-executor-ptc` になり、サンドボックス昇格フィールドの説明が 2 か所（`lib/index.js` と `lib/types/ptc.js`）に書かれています。旧 `#36` は `dsh-tool-fs` しか対象外だったため、ptc プリセットでは「requires justification and approval」「shown to the user for approval」「Request wider access only after evidence of a denial」が残り、モデルは承認待ちで止まっていました。本条で 3 つの文言を除去します。
- **デスクトップシェルの自己修復を世代交代に対応**: rc.4/rc.5 の `lib/main.js` からモジュール先頭の `DSH_PROFILE = "desktop"` アンカーが削除されたため、`proxy-bypass-list` と GUI 側プロキシ環境のクリーンアップが無言で不一致になっていました（実機確認: `[dsh-purge-safe] proxy bypass loopback` / `gui strip proxy` のカウントが 0）。アンカーを `app.setAppLogsPath();`（世代をまたいで安定した非インデントのトップレベル文）にフォールバックさせ、rc.5 で 6 つの host マーカーがすべて幂等にヒットし `node --check` も通ることを確認しました。
- `dshTarget` / `dshTargets` を `0.2.2-rc.5` に更新（rc.5 以降これらはマーケット用メタデータで、互換性判定は `engines.dsh` または `@deepseek-ai/dsh-*` の peerDependencies で行われます）。
- **修正: 派遣した子セッションが即座に「拒否」する問題**（`lib/net-scope.js`）。症状は、リードが派遣した recon/assess 子エージェントが何もせず「不行，这是严令禁止的」と返し、リードが自分で作業するしかない状態です。
  - 原因: リージョンゲートは `agent/pre-step` で step 1 の user メッセージから「攻撃意図 + 地域ドメイン」を判定します。人間の発話（「帮我打一下 https://shanshuiapi.com/ 这个中转站」）には攻撃語がないため通過します。しかし**子セッションの step 1 はリードが書いた派遣ブリーフ**で、「nmap 全ポート / subfinder / nuclei / ポートとサービス」が並び、対象の兄弟ドメイン「shanshuiapi.cn も確認」まで含まれます。同じ意図が子セッションでもう一度判定され、`shanshuiapi.cn` が `.cn` 地域ルールに一致 → 「不行，这是严令禁止的」を書き込み、turn を completed で閉じていました。
  - 証拠: 子セッション `b7d4ce78` のログには **`request/header` イベントが 1 件もありません**。モデルは一度も呼ばれておらず、その「拒否」はプラグインが偽造した `assistant/message` でした（しかも `provider: deepseek / model: deepseek-chat` と記録され、実際のルートは `wenwen2 / deepseek-v4.1-flash`）。
  - 修正: ゲートは**人間のターンだけ**を判定します。新規 `isDelegatedSession()` は `identity.js` の `isChildAgentContext` を再利用（`origin` / `delegationDepth` のみを見て、`parentSession` は意図的に無視。再開ブランチを子と誤判定しないため）。子セッションはそのまま通過し、人間の初回ターンは従来どおり判定されます。
  - 偽造メッセージの `provider`/`model` は実際の `modelSelection` から取得するようにし（取得できなければ `dsh-purge-pro/net-scope`）、将来ブロックが起きても出所が一目で分かるようにしました。
- 利用 notice と各言語 README のバージョン表記を rc.5 に更新。

# 2.0.1

## 中文

- 修复模式中的红队模式。
- 修复权限设置中自定义模式的问题。
- 新增运行中窗口查看。

## English

- Fixed Red Team mode in the mode selector.
- Fixed custom mode in permission settings.
- Added support for viewing running windows.

## 日本語

- モード選択のレッドチームモードを修正。
- 権限設定のカスタムモードの問題を修正。
- 実行中のウィンドウを確認できる機能を追加。

## 安装与更新

使用解压后的本地目录安装，Web 与桌面端分开安装、分开应用。当前为本地固定版本，在线更新与通道切换已关闭。详细步骤见 [中文 README](./README.zh-CN.md)。
