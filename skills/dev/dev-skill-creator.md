---
name: dev-skill-creator
description: 制作 skill：把一个可复用的能力写成分步骤、可执行的 skill 文档（frontmatter + 触发条件 + 步骤）。
whenToUse: 用户要创建/更新 skill、把一套固定流程沉淀成可复用指令时；也用于评审现有 skill 是否合格。
role: assistant
category: meta
tags: [skill, skill-creator, reuse, workflow, documentation]
enabled: true
---

# 制作 Skill

Skill = 把「一套可复用的能力」写成**任务触发时的指令**。好 skill 让下次做同类事又快又稳。

## Skill 结构

```markdown
---
name: <kebab-case 唯一名>
description: <一句话：这 skill 是干什么的 + 何时用>
whenToUse: <明确触发条件，正例反例都写>
role: assistant
category: <分类>
tags: [标签1, 标签2]
enabled: true
---

# <标题>

## 适用/不适用
- 适用：…
- 不适用：…

## 步骤
1. …
2. …

## 完成定义
- …
```

## 写好 skill 的规则

1. **一个 skill 一个任务**：范围窄但完整；「万能 skill」= 没人会看。
2. **description/whenToUse 写清触发条件**：模型靠它决定何时加载；模糊的触发条件等于没有。
3. **步骤可执行**：每步是「做 X」而不是「考虑 X 相关事项」；能给命令就给命令，能给模板就给模板。
4. **写清完成定义**：做到什么程度算完、要产出什么证据。
5. **写坑**：把做这件事最容易翻车的地方显式列出来。
6. **保持短**：skill 是行动指南，不是教材；能 100 行说清不写 300 行。

## 制作流程

1. 找一个**你或用户反复做的事**（做第二次时就是 skill 候选）。
2. 把「高手做这件事的完整路径」写下来：触发 → 步骤 → 验证 → 收尾。
3. 每步问「新手会卡在哪」，补坑与提示。
4. 写完试跑一遍：照 skill 走能完成吗？不能就改。
5. 命名、分类、打标签，放对应目录。

## 完成定义

- 照 skill 从头走一遍能独立完成任务。
- 触发条件明确，不会误触发也不会漏触发。
- 有完成定义与至少一个「坑」。
