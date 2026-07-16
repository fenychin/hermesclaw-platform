/**
 * PR-3B: evaluation_summary Playwright UI E2E
 *
 * 四条用例（真实浏览器 → fetch → API → 渲染器 → DOM）：
 *   1. 评价通过 → score + 规则统计 + complete evidence + 无下一动作
 *   2. 评价失败需提案 → failed + 规则失败计数 + propose
 *   3. 证据不完整待人工复核 → needs_review + none evidence + review
 *   4. 回滚建议 → rollback 建议与人工控制入口
 *
 * 每条用例验证：
 *   - 真实调用 GET /api/conversations/:id/messages/:messageId/projection
 *   - DOM 中出现 EvaluationSummaryCard（data-testid="evaluation-summary-card"）
 *   - 负向 DOM 扫描：eval sentinel 敏感字段不泄露
 *   - 截图（全页 PNG）
 */
import { test, expect, type Page, type Response } from "@playwright/test"
import {
  seedProjectionFixtures,
  cleanupProjectionFixtures,
  closePool,
  TEST_WORKSPACE_ID,
  TEST_CONVERSATION_ID,
  MESSAGE_IDS,
  SENTINELS,
  EVAL_REPORT_IDS,
  TRACE_ID_EVAL,
} from "./fixtures/projection-fixtures"

const SCREENSHOT_DIR = "test-results/conversation-projection"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 负向 DOM 扫描：验证 eval sentinel 敏感字段不出现在页面中 */
async function assertNoEvalSentinels(page: Page) {
  const body = page.locator("body")
  await expect(body).not.toContainText(SENTINELS.evalRulePrompt, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.evalRawEvidence, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.evalReasoning, { timeout: 5_000 })
  // 同时验证 PR-1B/PR-2/PR-3 的 sentinel 也不泄露
  await expect(body).not.toContainText(SENTINELS.stack, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.skillRawInput, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentSystemPrompt, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentReasoning, { timeout: 5_000 })
}

async function setupWorkspaceHeader(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

/**
 * 等待指定消息的 Projection API 响应并返回 JSON。
 * 必须与 page.goto 并行使用（Promise.all），确保监听器在导航前注册。
 * 超时设为 90s：本测试有 17 条消息同时触发 projection API 调用，
 * DB 连接池 max=10，后到的请求需排队等待。
 */
async function waitForProjectionResponse(
  page: Page,
  messageId: string,
): Promise<{ response: Response; body: any }> {
  const responsePromise = page.waitForResponse(
    (resp) =>
      resp.url().includes(`/api/conversations/`) &&
      resp.url().includes(`/messages/${messageId}/projection`) &&
      resp.request().method() === "GET",
    { timeout: 90_000 },
  )
  const response = await responsePromise
  let body: any = null
  try {
    body = await response.json()
  } catch {
    // 非 JSON 响应（如 500 错误）
  }
  return { response, body }
}

test.describe("PR-3B: evaluation_summary UI E2E", () => {
  // 17 条消息同时加载，最后一条的 projection API 可能需要 30-40s
  test.setTimeout(120_000)

  test.beforeAll(async () => {
    await seedProjectionFixtures()
  })

  test.afterAll(async () => {
    await cleanupProjectionFixtures()
    await closePool()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 1：评价通过
  // ──────────────────────────────────────────────────────────
  test("评价通过：score、规则统计、complete evidence、无下一动作；不泄露 raw rule / prompt / evidence", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.evalPassed),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const evalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "evaluation_summary",
    )
    expect(evalBlocks).toBeDefined()
    expect(evalBlocks.length).toBeGreaterThanOrEqual(1)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.evalPassed}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const evalCard = messageArea.locator('[data-testid="evaluation-summary-card"]')
    await expect(evalCard).toBeVisible({ timeout: 15_000 })

    // 验证评价通过状态
    await expect(evalCard).toContainText("评估通过")
    // 验证评分显示
    await expect(evalCard).toContainText("92")
    // 验证规则统计
    await expect(evalCard).toContainText("评估 2")
    await expect(evalCard).toContainText("通过 2")
    await expect(evalCard).toContainText("失败 0")
    // 验证证据完整性
    await expect(evalCard).toContainText("证据完整")
    // 验证无下一动作
    await expect(evalCard).toContainText("无需额外动作")

    // 负向 DOM 扫描
    await assertNoEvalSentinels(page)

    await screenshot(page, "20-eval-passed")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 2：评价失败需提案
  // ──────────────────────────────────────────────────────────
  test("评价失败需提案：failed、规则失败计数、propose；不泄露模型推理、原始失败日志", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.evalFailedPropose),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.evalFailedPropose}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const evalCard = messageArea.locator('[data-testid="evaluation-summary-card"]')
    await expect(evalCard).toBeVisible({ timeout: 15_000 })

    // 验证评价失败状态
    await expect(evalCard).toContainText("评估失败")
    // 验证规则统计（2 error + 1 warning = 3 evaluated, 2 failed, 1 passed）
    await expect(evalCard).toContainText("评估 3")
    await expect(evalCard).toContainText("失败 2")
    // 验证需提出修正提案
    await expect(evalCard).toContainText("需提出修正提案")

    // 负向 DOM 扫描
    await assertNoEvalSentinels(page)

    await screenshot(page, "21-eval-failed-propose")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 3：证据不完整待人工复核
  // ──────────────────────────────────────────────────────────
  test("证据不完整待人工复核：needs_review、无证据、review；不显示'可交付'或'执行成功'", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.evalNeedsReview),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.evalNeedsReview}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const evalCard = messageArea.locator('[data-testid="evaluation-summary-card"]')
    await expect(evalCard).toBeVisible({ timeout: 15_000 })

    // 验证需人工复核状态
    await expect(evalCard).toContainText("需人工复核")
    // 验证无证据
    await expect(evalCard).toContainText("无证据")
    // 验证建议动作为人工复核
    await expect(evalCard).toContainText("需人工复核")

    // 负向扫描：不得显示"可交付"或"执行成功"
    await expect(evalCard).not.toContainText("可交付")
    await expect(evalCard).not.toContainText("执行成功")

    // 负向 DOM 扫描
    await assertNoEvalSentinels(page)

    await screenshot(page, "22-eval-needs-review")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 4：回滚建议
  // ──────────────────────────────────────────────────────────
  test("回滚建议：rollback 建议与人工控制入口；不泄露自动回滚、receipt payload", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.evalRollback),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.evalRollback}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const evalCard = messageArea.locator('[data-testid="evaluation-summary-card"]')
    await expect(evalCard).toBeVisible({ timeout: 15_000 })

    // 验证回滚建议
    await expect(evalCard).toContainText("建议回滚")
    // 验证规则全部失败（2 critical = 2 failed）
    await expect(evalCard).toContainText("评估 2")
    await expect(evalCard).toContainText("失败 2")

    // 负向扫描：不得显示"自动回滚"或"已回滚"
    await expect(evalCard).not.toContainText("自动回滚")
    await expect(evalCard).not.toContainText("已回滚")

    // 负向 DOM 扫描
    await assertNoEvalSentinels(page)

    await screenshot(page, "23-eval-rollback")
  })
})
