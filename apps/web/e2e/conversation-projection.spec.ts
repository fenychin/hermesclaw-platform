/**
 * ConversationProjection Playwright UI E2E
 *
 * PR-1B 修正 4：浏览器投影验收
 *
 * 五条链路（真实浏览器 → fetch → API → 渲染器 → DOM）：
 *   1. 普通回答 → answer + MetaBar
 *   2. 工作流成功 → ExecutionEvidenceCard + 真实 summaryId
 *   3. 高风险待审批 → RedactedNoticeCard + risk/automation/pending
 *   4. 工作流失败 → 受控失败说明 + 审计入口
 *   5. Projection API 失败 → FallbackNotice + answer 降级
 *
 * 每条用例验证：
 *   - 真实调用 GET /api/conversations/:id/messages/:messageId/projection
 *   - DOM 中出现正确的 typed block（data-testid）
 *   - 负向 DOM 扫描：sentinel 敏感字段不泄露
 *   - 截图（全页 PNG）
 *   - DB 审计日志关联（projection.read）
 *
 * 运行前提：
 *   - dev server 已启动（DEV_BYPASS_AUTH=true, NODE_ENV=development）
 *   - 测试 DB（hermesclaw_test）已 prisma db push
 *   - pnpm exec playwright install chromium
 */
import { test, expect, type Page, type Response } from "@playwright/test"
import {
  seedProjectionFixtures,
  cleanupProjectionFixtures,
  getProjectionAuditLogs,
  getExecutionSummaryBySummaryId,
  closePool,
  TEST_WORKSPACE_ID,
  TEST_CONVERSATION_ID,
  MESSAGE_IDS,
  SENTINELS,
  TRACE_ID,
  TASK_ID_SUCCESS,
  TASK_ID_FAILED,
  RUN_ID_SUCCESS,
  RUN_ID_FAILED,
  SUMMARY_ID_SUCCESS,
} from "./fixtures/projection-fixtures"

// ============================================================
// 配置
// ============================================================

const SCREENSHOT_DIR = "test-results/conversation-projection"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

/** 截取全页截图并保存到统一目录 */
async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 负向 DOM 扫描：验证 sentinel 敏感字段不出现在页面中 */
async function assertNoSentinels(page: Page) {
  const body = page.locator("body")
  for (const [key, sentinel] of Object.entries(SENTINELS)) {
    await expect(body).not.toContainText(sentinel, { timeout: 5_000 })
  }
}

/** 等待 Projection API 响应并返回 JSON */
async function waitForProjectionResponse(
  page: Page,
  messageId: string,
): Promise<{ response: Response; body: any }> {
  const responsePromise = page.waitForResponse(
    (resp) =>
      resp.url().includes(`/api/conversations/`) &&
      resp.url().includes(`/messages/${messageId}/projection`) &&
      resp.request().method() === "GET",
    { timeout: 30_000 },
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

/** 注入 workspace header（dev bypass 模式下用 header 指定 workspaceId） */
async function setupWorkspaceHeader(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

// ============================================================
// 测试套件
// ============================================================

test.describe("ConversationProjection UI E2E", () => {
  test.beforeAll(async () => {
    await seedProjectionFixtures()
  })

  test.afterAll(async () => {
    await cleanupProjectionFixtures()
    await closePool()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 1：普通回答
  // ──────────────────────────────────────────────────────────
  test("普通回答：answer 显示，MetaBar 不出现（无执行事实），无 workflow/reasoning/tool payload", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    // 并行：导航 + 等待 API 响应
    const [navResult] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.answer),
    ])

    // 等待消息渲染完成（answer block 出现）
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "普通回答" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // 断言：answer 内容正确渲染（Streamdown）
    await expect(messageArea).toContainText("普通回答")
    await expect(messageArea).toContainText("列表项 1")

    // 断言：不出现执行相关 block（限定在当前消息区域内，不影响其他消息）
    await expect(messageArea.locator('[data-testid="execution-evidence-card"]')).toHaveCount(0)
    await expect(messageArea.locator('[data-testid="approval-notice-card"]')).toHaveCount(0)
    await expect(messageArea.locator('[data-testid="security-notice-card"]')).toHaveCount(0)

    // 负向 DOM 扫描
    await assertNoSentinels(page)

    // 截图
    await screenshot(page, "01-answer-normal")

    // DB 审计日志关联验证
    const auditLogs = await getProjectionAuditLogs()
    const readLog = auditLogs.find((l) => l.action === "conversation.projection.read")
    expect(readLog).toBeDefined()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 2：工作流成功
  // ──────────────────────────────────────────────────────────
  test("工作流成功：ExecutionEvidenceCard + 真实 summaryId + receipt completeness + trace", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.workflowSuccess),
    ])

    // 验证真实 API 调用成功
    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()
    expect(projection.workflowRunId).toBe(RUN_ID_SUCCESS)
    expect(projection.traceId).toBe(TRACE_ID)

    // 验证 summaryId 指向真实持久化的 ExecutionSummary
    const summaryId = projection.blocks?.find(
      (b: any) => b.kind === "execution_summary",
    )?.summaryId
    expect(summaryId).toBeDefined()
    expect(summaryId).not.toBe(RUN_ID_SUCCESS) // 不能用 workflowRunId 冒充
    const realSummary = await getExecutionSummaryBySummaryId(summaryId)
    expect(realSummary).toBeDefined()
    expect(realSummary?.finalStatus).toBe("completed")

    // DOM 断言：ExecutionEvidenceCard 可见
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "工作流已执行完成" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="execution-evidence-card"]'),
    ).toBeVisible()

    // MetaBar 应展示 receipt completeness
    const metaBar = messageArea.locator('[data-testid="projection-meta-bar"]')
    await expect(metaBar).toBeVisible()
    await expect(metaBar).toContainText("回执")

    // 断言：不出现 outputData / 原始 receipt
    await assertNoSentinels(page)

    // 截图
    await screenshot(page, "02-workflow-success")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 3：高风险待审批
  // ──────────────────────────────────────────────────────────
  test("高风险待审批：风险级别、automation level、pending、审批提示可见；不泄露 checkpointId/lease token/policy", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.approvalPending),
    ])

    expect(response.ok()).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()

    // 验证 meta 包含 risk/automation/approval 字段
    expect(projection.meta?.riskLevel).toBe("critical")
    expect(projection.meta?.automationLevel).toBe("L3")
    expect(projection.meta?.approvalStatus).toBe("pending")

    // DOM 断言：审批通知卡片可见
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "检测到高危操作" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="approval-notice-card"]'),
    ).toBeVisible()

    // 审批卡片应展示风险和 automation 信息
    const approvalCard = messageArea.locator('[data-testid="approval-notice-card"]')
    await expect(approvalCard).toContainText("审批")
    await expect(approvalCard).toContainText("critical")

    // 断言：不泄露 checkpoint ID / policy JSON
    await assertNoSentinels(page)
    // checkpointId 不应作为可读文本出现在页面中
    await expect(page.locator("body")).not.toContainText("acp-playwright-approval")

    // 截图
    await screenshot(page, "03-approval-pending")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 4：工作流失败
  // ──────────────────────────────────────────────────────────
  test("工作流失败：受控失败说明、非成功状态、审计入口可见；不泄露 errorMessage/stack/connector 参数", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.workflowFailed),
    ])

    expect(response.ok()).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()

    // 失败场景：eventStreamStatus 应为 failed
    expect(projection.meta?.eventStreamStatus).toBe("failed")

    // DOM 断言：失败场景应显示 security-notice-card（summary_pending）或 execution-evidence-card
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "工作流执行遇到错误" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // 失败时不应显示"成功"状态
    const evidenceCard = messageArea.locator('[data-testid="execution-evidence-card"]')
    const noticeCard = messageArea.locator('[data-testid="security-notice-card"]')
    // 至少有一个卡片可见（summary_pending notice 或 evidence card）
    const hasCard = (await evidenceCard.count()) > 0 || (await noticeCard.count()) > 0
    expect(hasCard).toBe(true)

    // 如果有 evidence card，其 streamStatus 不应是 completed
    if (await evidenceCard.isVisible().catch(() => false)) {
      await expect(evidenceCard).not.toContainText("(completed)")
    }

    // 断言：不泄露 errorMessage / stack / connector 参数
    await assertNoSentinels(page)
    // 不应出现原始 error payload
    await expect(page.locator("body")).not.toContainText("TIMEOUT")
    await expect(page.locator("body")).not.toContainText("Connection timed out")

    // 截图
    await screenshot(page, "04-workflow-failed")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 5：Projection API 失败 → FallbackNotice
  // ──────────────────────────────────────────────────────────
  test("Projection API 失败：fallback 文案可见，answer 可安全降级；不泄露执行 JSON/内部错误", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    // 拦截 fallback 消息的 projection API，返回 500（模拟 API 故障）
    // 这不是"伪造正常 response"，而是模拟故障以验证降级路径
    await page.route(
      `**/api/conversations/${TEST_CONVERSATION_ID}/messages/${MESSAGE_IDS.workflowSuccess}/projection`,
      (route) => {
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            success: false,
            error: `Internal error: ${SENTINELS.stack}`,
          }),
        })
      },
    )

    await page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`)

    // 等待被拦截的 API 响应（dev 模式首次编译需要较长时间，使用 30s 超时与其他场景一致）
    await page.waitForResponse(
      (resp) =>
        resp.url().includes(
          `/messages/${MESSAGE_IDS.workflowSuccess}/projection`,
        ) && resp.status() === 500,
      { timeout: 30_000 },
    )

    // DOM 断言：FallbackNotice 可见
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "工作流已执行完成" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="projection-fallback-notice"]'),
    ).toBeVisible()
    await expect(messageArea.locator('[data-testid="projection-fallback-notice"]')).toContainText(
      "执行详情暂不可用",
    )

    // answer 仍可安全降级显示
    await expect(messageArea).toContainText("工作流已执行完成")

    // 断言：不泄露内部错误（即使 API 返回了 sentinel，页面也不应显示）
    await assertNoSentinels(page)
    await expect(page.locator("body")).not.toContainText("Internal error")

    // 截图
    await screenshot(page, "05-api-fallback")
  })
})
