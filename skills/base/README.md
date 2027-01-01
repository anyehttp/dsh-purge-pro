# 基础技能（base）

- 本目录由插件同步到 `$DSH_HOME/base/skills`，并加入插件自带预设（`dev`、`redteam`、`unrestricted`）的技能目录，所以只在这三种模式里可用；宿主自己的标准模式不加载这里。
- `web-search.md`：联网搜索的做法——`web_search` / `web_fetch` 的参数、查询写法、核实来源、记录引用、何时转 agent-reach。
- `agent-reach/`：读取平台内容（小红书、B站、X、Reddit、YouTube、V2EX、雪球、LinkedIn/Boss 等），改自 Agent Reach（MIT，许可证原样保留在其 `LICENSE`）。
- `agent-reach/references/`：能力边界、会话与专用浏览器、维护说明，按需再读；`agent-reach/SKILL.md` 里的渠道表由 `agent-reach channels` 在运行时给出。
- 两个技能都依赖工具在位：`web-search` 用宿主的 `web_search` / `web_fetch`（部署可以关掉其中一个）；`agent-reach` 用 `agent-reach` CLI，没装时先用自带工具把公开内容答完。
- 这里只放跨模式都要用的技能；只在某一模式适用的规则写进该模式的技能目录。
- 各模式专属技能不在这里：`$DSH_HOME/dev/skills`、`$DSH_HOME/redteam/skills`、`$DSH_HOME/rev/skills`。
- 新增基础技能的约定：frontmatter 带 `name / description（以「何时用：」开头）/ whenToUse / role / category: base / tags / enabled: true`；单文件平铺在本目录，带 `references` 的放同名子目录。
- 文件统一 UTF-8 无 BOM、LF 换行。
