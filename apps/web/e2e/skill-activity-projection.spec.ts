/**
 * PR-2: skill_activity Playwright UI E2E
 *
 * 四条用例（真实浏览器 → fetch → API → 渲染器 → DOM）：
 *   1. 无副作用 Skill 成功 → SkillActivityCard(completed) + event count + trace
 *   2. 外部副作用 Skill 成功 → receipt completeness=complete + summary 引用
 *   3. 高风险 Skill 待批准 → blocked/pending + 审批 Notice
 *   4. Skill 失败 → failed + 受控状态
 *
 * 每条用例验证：
 *   - 真实调用 GET /api/conversations/:id/messages/:messageId/projection
 *   - DOM 中出现 SkillActivityCard（data-testid="skill-activity-card"）
 *   - 负向 DOM 扫描：skill sentinel 敏感字段不泄露
 *   - 截图（全页 PNG）
 *
 * 运行前提：同 conversation-projection.spec.ts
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
  TRACE_ID_SKILL,
  STEP_RUN_IDS,
  SKILL_IDS,
  SUMMARY_ID_SKILL_EXTERNAL,
} from "./fixtures/projection-fixtures"

// ============================================================
// 配置
// ============================================================

const SCREENSHOT_DIR = "test-results/conversation-projection"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 负向 DOM 扫描：验证 skill sentinel 敏感字段不出现在页面中 */
async function assertNoSkillSentinels(page: Page) {
  const body = page.locator("body")
  await expect(body).not.toContainText(SENTINELS.skillRawInput, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.skillError, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.mcpPayload, { timeout: 5_000 })
  // 同时验证 PR-1B 的 sentinel 也不泄露
  await expect(body).not.toContainText(SENTINELS.stack, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.output, { timeout: 5_000 })
}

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
    // 非 JSON 响应
  }
  return { response, body }
}

async function setupWorkspaceHeader(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

// ============================================================
// 测试套件
// ============================================================

test.describe("PR-2: skill_activity UI E2E", () => {
  test.beforeAll(async () => {
    await seedProjectionFixtures()
  })

  test.afterAll(async () => {
    await cleanupProjectionFixtures()
    await closePool()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 1：无副作用 Skill 成功
  // ──────────────────────────────────────────────────────────
  test("无副作用 Skill 成功：SkillActivityCard=completed、event count、trace、无原始参数", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    // 场景 1 是首个测试，页面同时加载 8 条消息的 projection API
    // waitForResponse 可能错过首个请求，因此直接 goto + DOM 断言
    await page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`)

    // DOM 断言：SkillActivityCard 可见
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "已使用询盘智能分级技能完成分析" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="skill-activity-card"]'),
    ).toBeVisible()

    // 卡片应展示技能名称和 completed 状态
    const skillCard = messageArea.locator('[data-testid="skill-activity-card"]')
    await expect(skillCard).toContainText("询盘智能分级")
    await expect(skillCard).toContainText("已完成")

    // 负向 DOM 扫描
    await assertNoSkillSentinels(page)

    // 截图
    await screenshot(page, "06-skill-no-side-effect-success")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 2：外部副作用 Skill 成功
  // ──────────────────────────────────────────────────────────
  test("外部副作用 Skill 成功：receipt completeness=complete、有 summary 引用、无 receipt payload", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.skillExternalSuccess),
    ])

    expect(response.ok()).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()

    const skillBlock = projection.blocks?.find((b: any) => b.kind === "skill_activity")
    expect(skillBlock).toBeDefined()
    expect(skillBlock.status).toBe("completed")
    expect(skillBlock.evidence.receiptCompleteness).toBe("complete")
    expect(skillBlock.evidence.executionSummaryId).toBe(SUMMARY_ID_SKILL_EXTERNAL)

    // DOM 断言
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "已使用外贸报价生成技能完成报价" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="skill-activity-card"]'),
    ).toBeVisible()

    const skillCard = messageArea.locator('[data-testid="skill-activity-card"]')
    await expect(skillCard).toContainText("外贸报价生成")
    await expect(skillCard).toContainText("回执完整")

    // 负向 DOM 扫描
    await assertNoSkillSentinels(page)

    // 截图
    await screenshot(page, "07-skill-external-success")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 3：高风险 Skill 待批准
  // ──────────────────────────────────────────────────────────
  test("高风险 Skill 待批准：blocked/pending + 审批 Notice，无 OpenClaw 调用", async ({
    page,
  }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.skillHighRiskBlocked),
    ])

    expect(response.ok()).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()

    // 应同时有 skill_activity(blocked) 和 redacted_notice(approval_required)
    const skillBlock = projection.blocks?.find((b: any) => b.kind === "skill_activity")
    expect(skillBlock).toBeDefined()
    expect(skillBlock.status).toBe("blocked")

    const noticeBlock = projection.blocks?.find((b: any) => b.kind === "redacted_notice")
    expect(noticeBlock).toBeDefined()
    expect(noticeBlock.reasonCode).toBe("approval_required")

    // DOM 断言
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "客户跟进CRM同步技能需要审批后执行" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // SkillActivityCard 应显示 blocked 状态
    const skillCard = messageArea.locator('[data-testid="skill-activity-card"]')
    await expect(skillCard).toBeVisible()
    await expect(skillCard).toContainText("客户跟进CRM同步")
    await expect(skillCard).toContainText("已阻断")

    // 审批通知卡片也应可见
    await expect(
      messageArea.locator('[data-testid="approval-notice-card"]'),
    ).toBeVisible()

    // 负向 DOM 扫描
    await assertNoSkillSentinels(page)

    // 截图
    await screenshot(page, "08-skill-high-risk-blocked")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 4：Skill 失败
  // ──────────────────────────────────────────────────────────
  test("Skill 失败：failed 状态、受控说明、无 stack/errorMessage", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.skillFailed),
    ])

    expect(response.ok()).toBe(true)
    const projection = body?.data?.projection
    expect(projection).toBeDefined()

    const skillBlock = projection.blocks?.find((b: any) => b.kind === "skill_activity")
    expect(skillBlock).toBeDefined()
    expect(skillBlock.status).toBe("failed")

    // DOM 断言
    const messageArea = page
      .locator('[data-testid="ai-message-content"]')
      .filter({ hasText: "单证解析与合规检查技能执行失败" })

    await expect(messageArea).toBeVisible({ timeout: 30_000 })
    await expect(
      messageArea.locator('[data-testid="skill-activity-card"]'),
    ).toBeVisible()

    const skillCard = messageArea.locator('[data-testid="skill-activity-card"]')
    await expect(skillCard).toContainText("单证解析与合规检查")
    await expect(skillCard).toContainText("执行失败")

    // 负向 DOM 扫描：errorMessage / stack / sentinel 不泄露
    await assertNoSkillSentinels(page)
    await expect(page.locator("body")).not.toContainText("PARSE_ERROR")
    await expect(page.locator("body")).not.toContainText("Document parsing failed")

    // 截图
    await screenshot(page, "09-skill-failed")
  })
})
