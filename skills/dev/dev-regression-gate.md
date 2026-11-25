---
name: dev-regression-gate
description: 回归门禁。改完必须 git diff --stat 看改动范围 + 跑全量测试，全绿才允许 dev_commit_add 记账。专治"连带其他功能也弄坏了"。
whenToUse: 任何代码改动收尾阶段、准备 commit 之前；用户说"连带其他功能也一起弄坏了"时优先套用
role: 软件开发模式的回归门禁
category: dev
tags: [regression, test, git, diff, safety]
enabled: true
---

# 回归门禁

铁律：**没看 diff 范围、没跑测试，不允许说"改完了"，更不允许 dev_commit_add 记账。**

## 改动收尾四步（顺序不可跳）

1. **看范围**：`git diff --stat`（没提交就 `git diff --stat HEAD`）。问自己：改的文件数/行数跟这次需求匹配吗？出现完全无关的文件 = 先解释为什么，解释不了就回退。
2. **看内容**：`git diff` 扫一遍关键改动。重点看：删了不该删的？改了共享函数但没改所有调用方？配置/常量被写死？
3. **跑测试**：项目有测试就全量跑（本插件 `npm test` 或 `node scripts/test.mjs`）。**测试不绿 = 不许提交**，先修到绿。
4. **记账**：三步都过，才 `dev_commit_add` 记账。message 写清改动范围 + 测试结论，例：
   `fix(ui): 修复面板按钮失灵（diff 3 文件 +18/-6；npm test 全绿）`

## 连带破坏的常见根源（改完专门查）

- [ ] 改了共享工具/常量，其他调用方没跟着改
- [ ] 改了路由/导出名，旧引用还指向老名字
- [ ] 改了表结构，老库迁移没写
- [ ] 改 UI 组件时把别人的 state 一起动了
- [ ] "顺手优化"动了需求之外的代码

## 无测试项目的最低门禁

如果项目确实没有测试，至少做到：
- 启动/核心路径手工跑一遍，录下结果（命令 + 输出）写进 commit message 或 dev_review 备注。
- 用 `git diff --stat` 证明改动范围可控。

## 红线

- 测试挂了还 commit = 违规。
- 不看 diff 就 commit = 违规。
- "我感觉没影响"不算验证，跑过才算。
