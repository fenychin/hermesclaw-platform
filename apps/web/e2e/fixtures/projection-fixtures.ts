/**
 * Playwright E2E fixtures：ConversationProjection 测试数据 seed
 *
 * 使用 pg 模块直连 PostgreSQL 执行原始 SQL（绕过 Prisma TS 编译问题）。
 * 通过真实持久化数据验证浏览器 → API → 渲染器 → DOM 全链路。
 *
 * Sentinel 植入策略：
 *   在 DB 中故意写入敏感字段（errorMessage / output / checkpoint inputSnapshot），
 *   验证这些字段不出现在浏览器 DOM 中。
 */
import { Pool } from "pg"

// ============================================================
// Prisma 连接
// ============================================================

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw"

const pool = new Pool({ connectionString, max: 5 })

// ============================================================
// 测试常量
// ============================================================

export const TEST_WORKSPACE_ID = "ws-playwright-projection"
export const TEST_CONVERSATION_ID = "conv-playwright-projection"
/**
 * Dev bypass 模式下 buildWorkspaceContext 返回的固定 userId。
 * seed 中 Conversation.userId 必须设为此值，否则 getConversation 的
 * 用户级隔离检查（conversation.userId !== userId）会返回 403。
 */
export const DEV_BYPASS_USER_ID = "dev-bypass-user"

// Sentinel：故意植入 DB 的敏感字段，验证不出现在 DOM
export const SENTINELS = {
  stack: "__DO_NOT_RENDER_STACK_42__",
  output: "__DO_NOT_RENDER_OUTPUT_42__",
  policy: "__DO_NOT_RENDER_POLICY_42__",
  reasoning: "__DO_NOT_RENDER_REASONING_42__",
  connectorParam: "__DO_NOT_RENDER_CONNECTOR_PARAM_42__",
} as const

// 4 条消息 ID（对应 4 个场景，第 5 个 fallback 复用已有消息 + API 拦截）
export const MESSAGE_IDS = {
  answer: "msg-playwright-answer",
  workflowSuccess: "msg-playwright-workflow-success",
  approvalPending: "msg-playwright-approval-pending",
  workflowFailed: "msg-playwright-workflow-failed",
} as const

// 关联 ID（用于闭环验证）
export const TRACE_ID = "trace-playwright-projection-0001"
export const TASK_ID_SUCCESS = "task-playwright-success"
export const TASK_ID_FAILED = "task-playwright-failed"
export const TASK_ID_APPROVAL = "task-playwright-approval"
export const RUN_ID_SUCCESS = "run-playwright-success"
export const RUN_ID_FAILED = "run-playwright-failed"
export const RUN_ID_APPROVAL = "run-playwright-approval"
export const SUMMARY_ID_SUCCESS = "sum-playwright-success-20260716"
export const SUMMARY_ID_FAILED = "sum-playwright-failed-20260716"

// ============================================================
// Seed：创建全部测试数据
// ============================================================

export async function seedProjectionFixtures(): Promise<void> {
  await cleanupProjectionFixtures()

  const client = await pool.connect()
  try {
    // 1. Workspace（注意：Workspace 表无 updatedAt 字段）
    await client.query(
      `INSERT INTO "Workspace" (id, name, "automationLevel", plan, "createdAt")
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, "automationLevel" = EXCLUDED."automationLevel"`,
      [TEST_WORKSPACE_ID, "Playwright Projection E2E", "L2", "free"],
    )

    // 2. WorkspaceSettings（updatedAt 是 NOT NULL，需显式提供）
    await client.query(
      `INSERT INTO "WorkspaceSettings" ("workspaceId", "defaultModel", "taskProviderMap", "workflowEngine", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT ("workspaceId") DO NOTHING`,
      [
        TEST_WORKSPACE_ID,
        "deepseek-chat",
        JSON.stringify({ chat: "deepseek", workflow: "deepseek" }),
        "local",
      ],
    )

    // 3. Conversation（userId 必须匹配 dev bypass 用户，否则 getConversation 返回 403）
    await client.query(
      `INSERT INTO "Conversation" (id, "workspaceId", "userId", title, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, "userId" = EXCLUDED."userId"`,
      [TEST_CONVERSATION_ID, TEST_WORKSPACE_ID, DEV_BYPASS_USER_ID, "Playwright Projection Test"],
    )

    // 4. Workflow
    await client.query(
      `INSERT INTO "Workflow" (id, "workspaceId", name, status, nodes, edges, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`,
      ["wf-playwright-projection", TEST_WORKSPACE_ID, "Playwright Test Workflow", "active", "[]", "[]"],
    )

    // 5. 场景 1：普通回答
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "createdAt")
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [
        MESSAGE_IDS.answer,
        TEST_WORKSPACE_ID,
        TEST_CONVERSATION_ID,
        "assistant",
        "## 普通回答\n\n这是一个**普通回答**测试，不涉及工作流执行。\n\n- 列表项 1\n- 列表项 2",
      ],
    )

    // 6. 场景 2：工作流成功（id 字段 NOT NULL，Prisma @default(cuid()) 只在 Prisma 层，DB 层无 DEFAULT）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, output, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())`,
      [
        `id-${RUN_ID_SUCCESS}`,
        RUN_ID_SUCCESS,
        TEST_WORKSPACE_ID,
        "wf-playwright-projection",
        "completed",
        JSON.stringify({ result: SENTINELS.output }),
      ],
    )

    await client.query(
      `INSERT INTO "ExecutionSummary" (id, "summaryId", "taskId", "workflowRunId", "workspaceId", "finalStatus", "startedAt", "completedAt", "eventCount", "receiptHashes", version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
      [
        `id-${SUMMARY_ID_SUCCESS}`, SUMMARY_ID_SUCCESS, TASK_ID_SUCCESS, RUN_ID_SUCCESS, TEST_WORKSPACE_ID,
        "completed", new Date(Date.now() - 60_000), new Date(),
        3, JSON.stringify(["hash-1", "hash-2"]), "1.0.0",
      ],
    )

    await client.query(
      `INSERT INTO "ActionReceipt" (id, "receiptId", "taskId", "workflowRunId", "connectorId", "idempotencyKey", outcome, "executedAt", response, "workspaceId", "traceId", version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        "id-rcpt-pw-success", "rcpt-playwright-success-1", TASK_ID_SUCCESS, RUN_ID_SUCCESS,
        "conn-email", "idem-playwright-success-1", "success",
        new Date().toISOString(),
        JSON.stringify({ messageId: "out-123", raw: SENTINELS.connectorParam }),
        TEST_WORKSPACE_ID, TRACE_ID, "1.0.0",
      ],
    )

    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.workflowSuccess, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "工作流已执行完成，结果如下：",
        TASK_ID_SUCCESS, RUN_ID_SUCCESS, TRACE_ID,
      ],
    )

    // 7. 场景 3：高风险待审批
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_APPROVAL}`, RUN_ID_APPROVAL, TEST_WORKSPACE_ID, "wf-playwright-projection", "waiting"],
    )

    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "id-acp-pw-approval", "acp-playwright-approval", TEST_WORKSPACE_ID, TASK_ID_APPROVAL, RUN_ID_APPROVAL,
        "pending", "risk.level.critical", "critical", "L3", "删除生产数据库",
        JSON.stringify({ target: "prod-db", policy: SENTINELS.policy }),
        "1.0.0", new Date(Date.now() + 24 * 60 * 60 * 1000),
      ],
    )

    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.approvalPending, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "检测到高危操作，已触发审批流程。",
        TASK_ID_APPROVAL, RUN_ID_APPROVAL, TRACE_ID,
      ],
    )

    // 8. 场景 4：工作流失败
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "errorMessage", output, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())`,
      [
        `id-${RUN_ID_FAILED}`, RUN_ID_FAILED, TEST_WORKSPACE_ID, "wf-playwright-projection", "failed",
        `Connector TIMEOUT: ${SENTINELS.stack}`,
        JSON.stringify({ error: SENTINELS.output }),
      ],
    )

    await client.query(
      `INSERT INTO "ExecutionSummary" (id, "summaryId", "taskId", "workflowRunId", "workspaceId", "finalStatus", "startedAt", "completedAt", "eventCount", "receiptHashes", error, version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        `id-${SUMMARY_ID_FAILED}`, SUMMARY_ID_FAILED, TASK_ID_FAILED, RUN_ID_FAILED, TEST_WORKSPACE_ID,
        "failed", new Date(Date.now() - 30_000), new Date(),
        2, JSON.stringify([]), SENTINELS.stack, "1.0.0",
      ],
    )

    await client.query(
      `INSERT INTO "ActionReceipt" (id, "receiptId", "taskId", "workflowRunId", "connectorId", "idempotencyKey", outcome, "executedAt", "errorCode", "failureReason", "workspaceId", "traceId", version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())`,
      [
        "id-rcpt-pw-failed", "rcpt-playwright-failed-1", TASK_ID_FAILED, RUN_ID_FAILED,
        "conn-email", "idem-playwright-failed-1", "failure",
        new Date().toISOString(), "TIMEOUT",
        `Connection timed out: ${SENTINELS.stack}`,
        TEST_WORKSPACE_ID, TRACE_ID, "1.0.0",
      ],
    )

    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.workflowFailed, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "工作流执行遇到错误，请查看执行详情。",
        TASK_ID_FAILED, RUN_ID_FAILED, TRACE_ID,
      ],
    )
  } finally {
    client.release()
  }
}

// ============================================================
// Cleanup：清理全部测试数据
// ============================================================

export async function cleanupProjectionFixtures(): Promise<void> {
  const client = await pool.connect()
  try {
    // 按外键逆序删除
    await client.query(`DELETE FROM "ConversationMessage" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ExecutionSummary" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ActionReceipt" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ApprovalCheckpoint" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "WorkflowRun" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Conversation" WHERE id = $1`, [TEST_CONVERSATION_ID])
    await client.query(`DELETE FROM "Workflow" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "WorkspaceSettings" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "AuditLog" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Workspace" WHERE id = $1`, [TEST_WORKSPACE_ID])
  } catch (error) {
    console.error("[cleanupProjectionFixtures] error:", error)
  } finally {
    client.release()
  }
}

// ============================================================
// 查询辅助：用于测试中验证审计日志与 DB 关联
// ============================================================

export async function getProjectionAuditLogs(): Promise<any[]> {
  const res = await pool.query(
    `SELECT * FROM "AuditLog"
     WHERE "workspaceId" = $1 AND action LIKE 'conversation.projection%'
     ORDER BY "createdAt" DESC LIMIT 20`,
    [TEST_WORKSPACE_ID],
  )
  return res.rows
}

export async function getExecutionSummaryBySummaryId(summaryId: string): Promise<any | null> {
  const res = await pool.query(
    `SELECT * FROM "ExecutionSummary" WHERE "summaryId" = $1`,
    [summaryId],
  )
  return res.rows[0] ?? null
}

export async function closePool(): Promise<void> {
  await pool.end()
}
