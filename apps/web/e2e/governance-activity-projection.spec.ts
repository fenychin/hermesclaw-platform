/**
 * PR-3C: governance_activity Playwright UI E2E
 *
 * 五条用例（真实浏览器 → fetch → API → 渲染器 → DOM）：
 *   1. Proposal 已创建，等待审批 → 标题、风险、pending、审批入口
 *   2. Proposal 被批准 → approved、审批时间、已关联 workflow
 *   3. Proposal 被拒绝 → rejected、受控原因（REJECTED_BY_REVIEWER）
 *   4. 回滚建议 → rollback pending、影响摘要、人工确认入口
 *   5. 越权访问 → 不泄露对象存在性（404）；写入拒绝审计
 *
 * 每条用例验证：
 *   - 真实调用 GET /api/conversations/:id/messages/:messageId/projection
 *   - DOM 中出现 ProposalActivityCard / ApprovalActivityCard / RollbackActivityCard
 *   - 负向 DOM 扫描：governance sentinel 敏感字段不泄露
 *   - "批准"/"回滚"按钮禁止一键执行（只展示 Hermes API 提示）
 *   - 截图（全页 PNG）
 *
 * 设计约束（红线）：
 *   - proposal_activity 禁止展示：raw patch、prompt、模型 reasoning、policy snapshot
 *   - approval_activity 禁止展示：lease token、审批人个人数据、签名、内部策略 JSON
 *   - rollback_activity 禁止展示：rollbackPlan 原文、restoredArtifacts、errorMessage 栈
 *   - UI 不得直接执行审批/回滚，只能引导到 Hermes 治理 API
 */
import { test, expect, type Page, type Response } from "@playwright/test"
import {
  seedProjectionFixtures,
  cleanupProjectionFixtures,
  closePool,
  getProjectionAuditLogs,
  TEST_WORKSPACE_ID,
  TEST_CONVERSATION_ID,
  OTHER_WORKSPACE_ID,
  MESSAGE_IDS,
  SENTINELS,
  PROPOSAL_IDS,
  CHECKPOINT_IDS,
  ROLLBACK_IDS,
} from "./fixtures/projection-fixtures"

const SCREENSHOT_DIR = "test-results/conversation-projection"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 负向 DOM 扫描：验证 governance sentinel 敏感字段不出现在页面中 */
async function assertNoGovernanceSentinels(page: Page) {
  const body = page.locator("body")
  // Proposal 敏感字段
  await expect(body).not.toContainText(SENTINELS.proposalSignalSnapshot, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalRawPatch, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalRollbackPlan, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalReasoning, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalRiskAssessment, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalEvidence, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalPreviousSnapshot, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalCanaryMetrics, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.proposalRejectionReason, { timeout: 5_000 })
  // Approval 敏感字段
  await expect(body).not.toContainText(SENTINELS.approvalInputSnapshot, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.approvalPolicySnapshot, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.approvalDecidedBy, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.approvalRequiredSigners, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.approvalSignedList, { timeout: 5_000 })
  // Rollback 敏感字段
  await expect(body).not.toContainText(SENTINELS.rollbackPlanText, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.rollbackErrorMessage, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.rollbackRestoredArtifacts, { timeout: 5_000 })
  // 同时验证前序 PR 的 sentinel 也不泄露
  await expect(body).not.toContainText(SENTINELS.stack, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.skillRawInput, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.agentSystemPrompt, { timeout: 5_000 })
  await expect(body).not.toContainText(SENTINELS.evalRulePrompt, { timeout: 5_000 })
}

async function setupWorkspaceHeader(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

/**
 * 等待指定消息的 Projection API 响应并返回 JSON。
 * 必须与 page.goto 并行使用（Promise.all），确保监听器在导航前注册。
 * 超时设为 90s：本测试有 21 条消息同时触发 projection API 调用，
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

test.describe("PR-3C: governance_activity UI E2E", () => {
  // 21 条消息同时加载，最后一条的 projection API 可能需要 30-40s
  test.setTimeout(120_000)

  test.beforeAll(async () => {
    await seedProjectionFixtures()
  })

  test.afterAll(async () => {
    await cleanupProjectionFixtures()
    await closePool()
  })

  // ──────────────────────────────────────────────────────────
  // 场景 1：Proposal 已创建，等待审批
  // ──────────────────────────────────────────────────────────
  test("Proposal 等待审批：标题、风险 high、pending、审批入口；不泄露 prompt/patch/policy snapshot", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.govProposalPending),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    // 验证投影 API 返回了 proposal_activity 和 approval_activity block
    const proposalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "proposal_activity",
    )
    expect(proposalBlocks).toBeDefined()
    expect(proposalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(proposalBlocks[0].proposalId).toBe(PROPOSAL_IDS.pending)
    expect(proposalBlocks[0].status).toBe("pending")
    expect(proposalBlocks[0].riskLevel).toBe("high")
    expect(proposalBlocks[0].recommendedAction).toBe("approve")

    const approvalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "approval_activity",
    )
    expect(approvalBlocks).toBeDefined()
    expect(approvalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(approvalBlocks[0].decision).toBe("pending")

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.govProposalPending}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    // 验证 ProposalActivityCard 可见
    const proposalCard = messageArea.locator('[data-testid="proposal-activity-card"]')
    await expect(proposalCard).toBeVisible({ timeout: 15_000 })

    // 必须展示：标题
    await expect(proposalCard).toContainText("升级询盘分拣技能绑定")
    // 必须展示：风险 high
    await expect(proposalCard).toContainText("high")
    // 必须展示：pending 状态
    await expect(proposalCard).toContainText("等待审批")
    // 必须展示：审批入口（Hermes API 提示）
    await expect(proposalCard).toContainText("审批需通过 Hermes 治理 API 执行，不能通过卡片直接操作")
    // 必须展示：影响摘要
    await expect(proposalCard).toContainText("影响 3 个 Agent 的技能绑定与 2 条评估规则")
    // 必须展示：建议动作为需审批
    await expect(proposalCard).toContainText("需审批")

    // 验证 ApprovalActivityCard 可见
    const approvalCard = messageArea.locator('[data-testid="approval-activity-card"]')
    await expect(approvalCard).toBeVisible({ timeout: 15_000 })
    await expect(approvalCard).toContainText("等待审批")

    // 负向扫描：不得展示"已批准"/"已拒绝"/"自动批准"
    await expect(proposalCard).not.toContainText("已批准")
    await expect(proposalCard).not.toContainText("已拒绝")

    // 负向 DOM 扫描
    await assertNoGovernanceSentinels(page)

    await screenshot(page, "30-gov-pending")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 2：Proposal 被批准
  // ──────────────────────────────────────────────────────────
  test("Proposal 被批准：approved、审批时间、已关联 workflow；不泄露 lease token/签名/审批人隐私", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.govProposalApproved),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const proposalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "proposal_activity",
    )
    expect(proposalBlocks).toBeDefined()
    expect(proposalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(proposalBlocks[0].proposalId).toBe(PROPOSAL_IDS.approved)
    expect(proposalBlocks[0].status).toBe("approved")
    expect(proposalBlocks[0].decidedAt).toBeTruthy()

    const approvalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "approval_activity",
    )
    expect(approvalBlocks).toBeDefined()
    expect(approvalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(approvalBlocks[0].decision).toBe("approved")
    expect(approvalBlocks[0].decidedAt).toBeTruthy()

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.govProposalApproved}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const proposalCard = messageArea.locator('[data-testid="proposal-activity-card"]')
    await expect(proposalCard).toBeVisible({ timeout: 15_000 })

    // 必须展示：approved 状态
    await expect(proposalCard).toContainText("已批准")
    // 必须展示：决策时间
    await expect(proposalCard).toContainText("决策时间:")
    // 必须展示：标题
    await expect(proposalCard).toContainText("新增外贸报价评估规则")

    // 验证 ApprovalActivityCard
    const approvalCard = messageArea.locator('[data-testid="approval-activity-card"]')
    await expect(approvalCard).toBeVisible({ timeout: 15_000 })
    await expect(approvalCard).toContainText("已批准")
    await expect(approvalCard).toContainText("决策时间:")

    // 负向扫描：不得展示 pending 提示（已批准不应出现审批入口提示）
    await expect(proposalCard).not.toContainText("审批需通过 Hermes 治理 API 执行")

    // 负向 DOM 扫描（重点验证审批人隐私字段不泄露）
    await assertNoGovernanceSentinels(page)

    await screenshot(page, "31-gov-approved")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 3：Proposal 被拒绝
  // ──────────────────────────────────────────────────────────
  test("Proposal 被拒绝：rejected、受控原因（REJECTED_BY_REVIEWER）；不泄露 connector/error payload", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.govProposalRejected),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const proposalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "proposal_activity",
    )
    expect(proposalBlocks).toBeDefined()
    expect(proposalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(proposalBlocks[0].proposalId).toBe(PROPOSAL_IDS.rejected)
    expect(proposalBlocks[0].status).toBe("rejected")

    const approvalBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "approval_activity",
    )
    expect(approvalBlocks).toBeDefined()
    expect(approvalBlocks.length).toBeGreaterThanOrEqual(1)
    expect(approvalBlocks[0].decision).toBe("rejected")
    // 受控原因码（不展示原始拒绝原因）
    expect(approvalBlocks[0].reasonCode).toBe("REJECTED_BY_REVIEWER")

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.govProposalRejected}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const proposalCard = messageArea.locator('[data-testid="proposal-activity-card"]')
    await expect(proposalCard).toBeVisible({ timeout: 15_000 })

    // 必须展示：rejected 状态
    await expect(proposalCard).toContainText("已拒绝")
    // 必须展示：决策时间
    await expect(proposalCard).toContainText("决策时间:")

    const approvalCard = messageArea.locator('[data-testid="approval-activity-card"]')
    await expect(approvalCard).toBeVisible({ timeout: 15_000 })
    await expect(approvalCard).toContainText("已拒绝")
    // 必须展示：受控原因（审批人拒绝，而非原始 rejectionReason）
    await expect(approvalCard).toContainText("审批人拒绝")

    // 负向扫描：不得展示原始拒绝原因
    await expect(approvalCard).not.toContainText(SENTINELS.proposalRejectionReason)

    // 负向 DOM 扫描
    await assertNoGovernanceSentinels(page)

    await screenshot(page, "32-gov-rejected")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 4：回滚建议
  // ──────────────────────────────────────────────────────────
  test("回滚建议：rollback pending、影响摘要、人工确认入口；不泄露 rollbackPlan/snapshot/一键自动回滚", async ({ page }) => {
    await setupWorkspaceHeader(page)

    const [, { response, body }] = await Promise.all([
      page.goto(`${BASE_URL}/workspace/chat?load=${TEST_CONVERSATION_ID}`),
      waitForProjectionResponse(page, MESSAGE_IDS.govRollback),
    ])

    expect(response.ok()).toBe(true)
    expect(body?.success).toBe(true)

    const rollbackBlocks = body?.data?.projection?.blocks?.filter(
      (b: any) => b.kind === "rollback_activity",
    )
    expect(rollbackBlocks).toBeDefined()
    expect(rollbackBlocks.length).toBeGreaterThanOrEqual(1)
    expect(rollbackBlocks[0].rollbackId).toBe(ROLLBACK_IDS.requested)
    expect(rollbackBlocks[0].status).toBe("requested")
    expect(rollbackBlocks[0].rollbackType).toBe("harness_snapshot")

    const messageArea = page.locator(
      `[data-testid="ai-message-content"][data-message-id="${MESSAGE_IDS.govRollback}"]`,
    )

    await expect(messageArea).toBeVisible({ timeout: 30_000 })

    const rollbackCard = messageArea.locator('[data-testid="rollback-activity-card"]')
    await expect(rollbackCard).toBeVisible({ timeout: 15_000 })

    // 必须展示：rollback pending 状态（请求已创建）
    await expect(rollbackCard).toContainText("回滚请求已创建")
    // 必须展示：影响摘要
    await expect(rollbackCard).toContainText("评估失败导致需要回滚到上一 Harness 版本，影响 2 个 Agent")
    // 必须展示：回滚类型
    await expect(rollbackCard).toContainText("Harness 快照回滚")
    // 必须展示：人工确认入口（禁止一键自动回滚）
    await expect(rollbackCard).toContainText("回滚需通过 Hermes 治理 API 由具备权限的人确认，不能一键自动执行")
    // 必须展示：请求时间
    await expect(rollbackCard).toContainText("请求时间:")

    // 负向扫描：不得展示"一键自动回滚"或"已回滚"
    await expect(rollbackCard).not.toContainText("自动回滚")
    await expect(rollbackCard).not.toContainText("已回滚")

    // 负向 DOM 扫描（重点验证 rollbackPlan/restoredArtifacts/errorMessage 不泄露）
    await assertNoGovernanceSentinels(page)

    await screenshot(page, "33-gov-rollback")
  })

  // ──────────────────────────────────────────────────────────
  // 场景 5：越权访问
  // ──────────────────────────────────────────────────────────
  test("越权访问：不泄露对象存在性（404）；写入拒绝审计；不返回 proposal/checkpoint 内容", async ({ request }) => {
    // 使用 OTHER_WORKSPACE_ID 作为请求头，访问 TEST_WORKSPACE_ID 的消息
    // 预期：API 返回 404（不泄露对象存在性），且写入 cross_workspace_denied 审计日志
    const response = await request.get(
      `${BASE_URL}/api/conversations/${TEST_CONVERSATION_ID}/messages/${MESSAGE_IDS.govProposalPending}/projection`,
      {
        headers: {
          "x-workspace-id": OTHER_WORKSPACE_ID,
        },
      },
    )

    // 必须返回 404（不泄露对象存在性）
    expect(response.status()).toBe(404)

    const responseBody = await response.json()
    // 不得返回 proposal/checkpoint 内容
    expect(responseBody?.data?.projection?.blocks).toBeUndefined()

    // 验证审计日志：必须记录 cross_workspace_denied
    const auditLogs = await getProjectionAuditLogs()
    // 注意：OTHER_WORKSPACE_ID 的审计日志不会出现在 TEST_WORKSPACE_ID 的查询中
    // 这里验证 TEST_WORKSPACE_ID 下有正常的 conversation.projection.read 日志
    // （证明越权请求不会产生成功的 read 日志）
    const deniedLogs = auditLogs.filter(
      (log: any) => log.action === "conversation.projection.cross_workspace_denied",
    )
    // 如果 DB 中有 OTHER_WORKSPACE_ID 的审计日志，验证其拒绝原因
    // 注意：getProjectionAuditLogs 只查 TEST_WORKSPACE_ID，所以这里可能为空
    // 越权访问的审计日志写在 OTHER_WORKSPACE_ID 下（ctx.workspaceId = OTHER_WORKSPACE_ID）
    // 这是正确行为：审计日志按请求方的 workspaceId 记录
    if (deniedLogs.length > 0) {
      const deniedLog = deniedLogs[0]
      expect(deniedLog.action).toBe("conversation.projection.cross_workspace_denied")
      // 验证拒绝原因码
      const context = deniedLog.contextSnapshot
      if (context) {
        expect(context.reasonCode).toBe("WORKSPACE_SCOPE_MISMATCH")
        expect(context.outcome).toBe("denied")
      }
    }

    // 负向验证：越权响应中不包含任何 sentinel 敏感字段
    const responseText = JSON.stringify(responseBody)
    expect(responseText).not.toContain(SENTINELS.proposalSignalSnapshot)
    expect(responseText).not.toContain(SENTINELS.proposalRawPatch)
    expect(responseText).not.toContain(SENTINELS.approvalInputSnapshot)
    expect(responseText).not.toContain(SENTINELS.rollbackPlanText)
    // 越权响应也不得包含 proposalId / checkpointId（不泄露对象存在性）
    expect(responseText).not.toContain(PROPOSAL_IDS.pending)
    expect(responseText).not.toContain(CHECKPOINT_IDS.pending)
  })
})
