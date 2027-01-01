---
name: dev-tdd
description: 何时用：即将写功能或修 bug 的实现代码；或要写集成 / E2E 测试、跑测试套件、判断测试是否真的通过。
whenToUse: 实现任何新功能或修 bug 之前, 准备动手写实现代码, 要写集成测试或 E2E（Playwright）, 要跑测试套件并汇报通过/失败证据, 测试失败需要读输出定位, 用户问"测试过了吗""真的能跑吗"
role: 测试驱动开发
category: dev
tags: tdd, test, red-green-refactor, unit-test, integration, e2e, playwright
enabled: true
---

# 测试驱动开发（TDD）

节奏：**红 → 绿 → 重构**。没有红，就没有「绿」的可信度。

## 循环

1. **红（Red）**：写一个会失败的测试，表达「我要的行为」。
    - 测试先写，命名说清行为：`test_<被测函数>_<场景>_<预期>`。
    - 跑一遍，确认它失败，且失败原因是「功能不存在/不对」而不是测试本身写错。
2. **绿（Green）**：写**最小**实现让测试通过。
    - 不要顺手加测试没要求的东西。
    - 尽快回到全绿。
3. **重构（Refactor）**：测试全绿后整理代码。
    - 去重、改名、拆函数；每步都保持绿。
    - 测试不是重构的免死金牌——测试也要可读、不重复。

## 先测什么（按价值）

- 核心业务规则与边界（金额/权限/状态机）。
- 最容易出错的分支：空值、超限、并发、异常输入。
- 修 bug：先写「复现 bug 的失败测试」，再修——没测试的修复不算修好。

## 测试写法

```python
# 例：结算金额
def test_calc_total_applies_discount_before_tax():
    order = Order(items=[Item(price=100, qty=2)], discount=0.1, tax=0.13)
    assert calc_total(order) == 203.4
```

- 一个测试只验一件事（一个 assert 主目的）。
- 测试要**独立**：不依赖执行顺序、不依赖外部服务（用 fake/mock 替代网络/时钟/数据库）。
- 断言行为，不断言实现细节（改内部结构不应让测试全红）。

## 何时可以不做 TDD

- 一次性脚本、探索性 spike（但探索结论要落成测试）。
- UI 视觉调优（用下文 E2E 或截图比对）。

## 单元测试之外：集成、E2E 与真实验证

写完代码不算完——**证据在测试输出里，不在你的总结里**。

### 测试金字塔

- **单元测试**（最多）：单个函数/类，毫秒级，无外部依赖。
- **集成测试**（居中）：模块间协作、数据库、消息队列。
- **E2E**（最少）：真实浏览器/服务走完整用户路径。

比例失衡时往金字塔顶端砍：E2E 慢且脆，只测「关键用户旅程」。

### 测试替身

- **Fake**：内存实现（假数据库），行为真实。
- **Stub**：固定返回值，测「依赖返回 X 时我怎么做」。
- **Mock**：记录交互，测「我是否调用了它、参数对不对」。少用——mock 越多测试越像「测 mock」。

### E2E（Web 应用，Playwright）

```js
// 例：登录流程
import { test, expect } from '@playwright/test'
test('login succeeds with valid credentials', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('邮箱').fill('user@example.com')
  await page.getByLabel('密码').fill('example-password')
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByText('欢迎回来')).toBeVisible()
})
```

- 用 `getByRole/getByLabel/getByText` 定位，不用脆弱的 CSS 选择器。
- 每个 E2E 测一个完整用户目标；失败时截图 + 录 trace（`--trace on`）。
- 不测第三方页；等不到元素用 `expect(...).toBeVisible({ timeout })` 显式等。
- 样式还原 / 截图比对同样用 Playwright。

### 跑测试的规矩

- 先跑**最小相关集**（你改的那个测试），绿了再跑全量。
- 失败必读输出：断言信息、堆栈、日志，**不要猜**。
- 修完必须重跑到绿，且把「命令 + 通过条数」作为证据汇报。
- CI 里有测试就必须让 CI 绿了才算完。

### 真实跑一遍

自动化测试之外，新功能交付前至少跑一次**真实用例**：真实输入、真实环境（真文件、真端口、真浏览器）走完主流程，把「命令 + 输出」记为证据。「应该能用」不算。

## 完成定义

- 新代码有对应测试，测试覆盖了正常 + 边界 + 异常三条路。
- 全量测试绿，且你亲眼看过输出是绿的（不信口说）；回归没破（旧测试仍绿）。
- 汇报时说清：跑了哪条命令、几个通过、几个失败、失败怎么修的。
