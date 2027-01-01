---
name: dev-git
description: 何时用：要 commit、开分支、合并、rebase、处理冲突、回滚坏提交，或把提交记进开发台账；改动已落盘但还没提交。
whenToUse: 需要 git init/add/commit/branch/merge/rebase/revert/reset, 写 commit message, 处理冲突, 回滚或撤销一次提交, 改动落盘后要提交并调 dev_commit_add 记账, 用户说"提交一下""回滚""开个分支"
role: 版本管理
category: dev
tags: git, version-control, commit, branch, rollback
enabled: true
---

# 用 Git 管理开发版本

## 铁律（先读）

1. **改动落盘 → 立刻 commit**：每完成一个 `dev_task_*` 里的任务，就 `git add` + `git commit` 一次，再调 `dev_commit_add` 把这次提交记进开发台账。**别攒一批改动一次提交**。
2. **commit 前先看 diff**：`git diff --stat` 确认改动范围，`git diff` 抽查关键文件，不要把调试输出/临时文件/密钥一起提交。
3. **提交与台账对得上**：`dev_commit_add` 的 `hash` 必须是 `git rev-parse --short HEAD` 的真实值，`files_changed` 取 `git show --stat` 里的 `files changed`。台账是给用户审计用的，编造 hash 等于造假。
4. **不要 force push、不要改历史**：`git push --force`、`git rebase -i` 改已推送的提交、`git reset --hard` 丢别人代码，都是红线。

## Commit 规范（Conventional Commits）

```
<type>(<scope>): <一句话说清做了什么>
```

| type | 什么时候用 | 示例 |
|------|-----------|------|
| feat | 新增功能 | `feat(auth): 加登录验证码` |
| fix | 修 bug | `fix(parser): 空 body 不崩` |
| refactor | 重构不改行为 | `refactor(db): 拆出 query 层` |
| test | 只加/改测试 | `test(api): 补 413 用例` |
| docs | 只改文档 | `docs: 更新部署步骤` |
| chore | 杂项（依赖/配置） | `chore: 升依赖版本` |

标题 ≤72 字符；需要解释就在空行后写正文。

## 分支策略（单人/小团队够用）

- `main`：始终可发布，除首次初始化提交外禁止直接提交（`git init` 后的那一次初始提交落在 main 上是正常的）。新改动一律开分支，验证通过再合回。
- 分支命名：`feat/<描述>`、`fix/<描述>`、`chore/<描述>`。
- 合回前先拉最新：`git fetch origin && git rebase origin/main`（本地分支）；有冲突解决后 `git rebase --continue`。
- 完成一个功能合一个分支，别让分支活过一天。

## 常用命令速查

```bash
git init                          # 目录还没有仓库时先初始化
git status --short                # 看改动
git diff --stat                   # 看改动范围
git add <files>                   # 精确暂存，别 git add -A 把垃圾一起收进去
git commit -m "feat(scope): ..."  # 提交
git log --oneline -10             # 看历史
git rev-parse --short HEAD        # 拿本次提交短 hash（给 dev_commit_add）
git show --stat HEAD              # 拿 files changed 数（给 dev_commit_add）
git checkout -b feat/x            # 开新分支
git merge --no-ff feat/x          # 合回
git rebase origin/main            # 拉最新
```

## 回滚手册（按严重度选）

| 场景 | 命令 | 说明 |
|------|------|------|
| 提交写错信息 | `git commit --amend -m "..."` | 只改本地最新一条，没 push 前 |
| 想撤销本地最新提交但保留改动 | `git reset --soft HEAD~1` | 改动回到暂存区 |
| 想撤销本地最新提交并丢改动 | `git reset --hard HEAD~1` | **危险**，只在改动彻底不要时用 |
| 某次提交引入 bug 但保留历史 | `git revert <hash>` | 生成一条反向提交，安全 |
| 文件改坏了想回到上次提交 | `git checkout -- <file>` | 丢弃该文件未提交改动 |

## 每完成一步的固定动作

1. `git add <改动的文件>`（用 `git status --short` 核对，不 `add -A`）
2. `git commit -m "..."`（按上表写 type）
3. `dev_commit_add`（project_id、hash=`git rev-parse --short HEAD`、branch、message、files_changed）

如果这个目录还没有 git 仓库，先 `git init` 并写一份 `.gitignore`（node_modules/、*.log、*.zip、.env、密钥文件），再走上面三步。
