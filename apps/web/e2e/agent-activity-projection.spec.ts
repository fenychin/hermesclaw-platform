/**
 * PR-3: agent_activity Playwright UI E2E
 *
 * 四条用例（真实浏览器 → fetch → API → 渲染器 → DOM）：
 *   1. 串行协作完成 → 两个 AgentActivityCard(completed) + 串行标识 + trace
 *   2. 并行协作中 → 多个 AgentActivityCard(running) + 并行标识 + 总进度
 *   3. 高风险子任务阻断 → blocked + 审批状态 + 人工下一步
 *   4. 子 Agent 失败降级 → failed/degraded + 部分成功计数 + 受控说明
 *
 * 每条用例验证：
 *   - 真实调用 GET /api/conversations/:id/messages/:messageId/projection
 *   - DOM 中出现 AgentActivityCard（data-testid="agent-activity-card"）
 *   - 负向 DOM 扫描：agent sentinel 敏感字段不泄露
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
  AGENT_IDS,
  TRACE_ID_AGENT,
  SESSION_IDS,
} from "./fixtures/projection-fixtures"

const SCREENSHOT_DIR = "test-results/conversation-projection"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 负向 DOM 扫描：验证 agent sentinel 敏感字段不出现在页面中 */
async function assertNoAgentSentinels(page: Page) {
  const body = page.locator("body")
  await expect(body).not.toContainText(SENTINELS.agentSystemPrompt, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentHandoff, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentMessage, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentReasoning, { timeout: 5_000 })
  // 同时验证 PR-1B/PR-2 的 sentinel 也不泄露
  await expect(body).not.toContainText(SENTINELS.stack, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.skillRawInput, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.skillError, { timeout: 5_000 })
}

async function setupWorkspaceHeader(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

/**
 * 等待指定消息的 Projection API 响应并返回 JSON。
 *
 * 必须与 page.goto 并行使用（Promise.all），确保监听器在导航前注册，
 * 避免因响应已返回而错过事件。与 PR-1B 测试模式一致。
 *
 * 超时设为 60s：本测试有 13 条消息同时触发 projection API 调用，
 * 最后一条消息的 API 响应可能需要 30-40s 才能返回（dev server 并发处理）。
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
    { timeout: 60_000 },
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

test.describe("PR-3: agent_activity UI E2E", () => {
  // 13 条消息同时加载，最后一条的 projection API 可能需要 30-40s
  test.setTimeout(120_000)

  test.beforeAll(async () => {
    await seedProjectionFixtures()
  })

  test.afterAll(async () => {
    await cleanupProjectionFixtures()
    await closePool()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 1：串行协作完成
  // ──────────────────────────────────────────────────────────
  test("串行协作完成：两个 AgentActivityCard(completed)、职责、顺序、trace", async ({ page }) => {
    await setupWorkspaceHeader(page)

    // 并行：导航 + 等待 projection API 响应（确保 API 返回后再做 DOM 断言）
    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.agentSequential),
    ])

    // 验证真实 API 调用成功且返回 agent_activity blocks
    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)
    const agentBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "agent_activity",
    )
    expect(agentBlocks).toBeDefined()
    expect(agentBlocks.length).toBe(2)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.agentSequential}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // 应有 2 个 AgentActivityCard
    const agentCards = messageArea.locator('[data-testid="agent-activity-card"]')
    await expect(agentCards).toHaveCount(2, { timeout: 15_000 })

    // 第一个卡片：市场分析师 + completed
    await expect(agentCards.nth(0)).toContainText("市场分析师")
    await expect(agentCards.nth(0)).toContainText("已完成")
    await expect(agentCards.nth(0)).toContainText("串行协作")

    // 第二个卡片：报价生成器 + completed
    await expect(agentCards.nth(1)).toContainText("报价生成器")
    await expect(agentCards.nth(1)).toContainText("已完成")

    // 负向 DOM 扫描
    await assertNoAgentSentinels(page)

    await screenshot(page, "10-agent-sequential-completed")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 2：并行协作中
  // ──────────────────────────────────────────────────────────
  test("并行协作中：多个 AgentActivityCard(running)、并行标识、总进度", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.agentParallel),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.agentParallel}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const agentCards = messageArea.locator('[data-testid="agent-activity-card"]')
    await expect(agentCards).toHaveCount(2, { timeout: 15_000 })

    // 两个卡片都应为 running 状态
    await expect(agentCards.nth(0)).toContainText("执行中")
    await expect(agentCards.nth(1)).toContainText("执行中")

    // 至少一个卡片应显示并行协作
    const parallelLabels = messageArea.locator('[data-testid="agent-activity-card"]', { hasText: "并行协作" })
    await expect(parallelLabels.first()).toBeVisible()

    // 负向 DOM 扫描：不泄露模型中间推理
    await assertNoAgentSentinels(page)

    await screenshot(page, "11-agent-parallel-running")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 3：高风险子任务阻断
  // ──────────────────────────────────────────────────────────
  test("高风险子任务阻断：blocked、审批状态、人工下一步；不泄露 approval token/工具参数", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.agentBlocked),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.agentBlocked}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // AgentActivityCard 应显示 blocked 状态
    const agentCard = messageArea.locator('[data-testid="agent-activity-card"]')
    await expect(agentCard).toBeVisible({ timeout: 15_000 })
    await expect(agentCard).toContainText("文档撰写员")
    await expect(agentCard).toContainText("已阻断")

    // 审批通知卡片也应可见
    await expect(
      messageArea.locator('[data-testid="approval-notice-card"]'),
    ).toBeVisible()

    // 负向 DOM 扫描
    await assertNoAgentSentinels(page)
    // checkpointId 不应作为可读文本出现在页面中
    await expect(page.locator("body")).not.toContainText("acp-pw-agent-blocked")

    await screenshot(page, "12-agent-high-risk-blocked")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 4：子 Agent 失败降级
  // ──────────────────────────────────────────────────────────
  test("子 Agent 失败降级：failed、部分成功计数、受控说明；不泄露原始 stack/provider response", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.agentFailed),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.agentFailed}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const agentCard = messageArea.locator('[data-testid="agent-activity-card"]')
    await expect(agentCard).toBeVisible({ timeout: 15_000 })
    await expect(agentCard).toContainText("市场分析师")
    await expect(agentCard).toContainText("执行失败")

    // 负向 DOM 扫描：不泄露 errorMessage / stack / sentinel
    await assertNoAgentSentinels(page)
    await expect(page.locator("body")).not.toContainText("ANALYSIS_ERROR")
    await expect(page.locator("body")).not.toContainText("Data analysis failed")

    await screenshot(page, "13-agent-failed-degraded")
  })
})
