---
name: dev-testing
description: 测试执行与自动化验证：单元测试之外的集成测试、E2E（Playwright）、测试替身、测试数据与验证命令。
whenToUse: 需要验证 Web 应用/服务/交互流程时，或需要写集成/E2E 测试、跑测试套件、判断测试通过与否时。
role: assistant
category: testing
tags: [testing, e2e, playwright, integration, verification]
enabled: true
---

# 测试执行与自动化验证

写完代码不算完——**证据在测试输出里，不在你的总结里**。

## 测试金字塔

- **单元测试**（最多）：单个函数/类，毫秒级，无外部依赖。
- **集成测试**（居中）：模块间协作、数据库、消息队列。
- **E2E**（最少）：真实浏览器/服务走完整用户路径。

比例失衡时往金字塔顶端砍：E2E 慢且脆，只测「关键用户旅程」。

## 测试替身

- **Fake**：内存实现（假数据库），行为真实。
- **Stub**：固定返回值，测「依赖返回 X 时我怎么做」。
- **Mock**：记录交互，测「我是否调用了它、参数对不对」。少用——mock 越多测试越像「测 mock」。

## E2E（Web 应用，Playwright）

```js
// 例：登录流程
import { test, expect } from '@playwright/test'
test('login succeeds with valid credentials', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('邮箱').fill('user@example.com')
  await page.getByLabel('密码').fill('secret123')
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByText('欢迎回来')).toBeVisible()
})
```

- 用 `getByRole/getByLabel/getByText` 定位，不用脆弱的 CSS 选择器。
- 每个 E2E 测一个完整用户目标；失败时截图 + 录 trace（`--trace on`）。
- 不测第三方页；等不到元素用 `expect(...).toBeVisible({ timeout })` 显式等。

## 跑测试的规矩

- 先跑**最小相关集**（你改的那个测试），绿了再跑全量。
- 失败必读输出：断言信息、堆栈、日志，**不要猜**。
- 修完必须重跑到绿，且把「命令 + 通过条数」作为证据汇报。
- CI 里有测试就必须让 CI 绿了才算完。

## 完成定义

- 相关测试全部通过，输出可见。
- 新功能有测试，回归没破（旧测试仍绿）。
- 汇报时说清：跑了哪条命令、几个通过、几个失败、失败怎么修的。
