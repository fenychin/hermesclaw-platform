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
  // PR-2: skill_activity 专用 sentinel
  skillRawInput: "__SKILL_RAW_INPUT_NEVER_RENDER__",
  skillError: "__SKILL_ERROR_NEVER_RENDER__",
  mcpPayload: "__MCP_PAYLOAD_NEVER_RENDER__",
  // PR-3: agent_activity 专用 sentinel
  agentSystemPrompt: "__AGENT_SYSTEM_PROMPT_NEVER_RENDER__",
  agentHandoff: "__AGENT_HANDOFF_NEVER_RENDER__",
  agentMessage: "__AGENT_MESSAGE_NEVER_RENDER__",
  agentReasoning: "__AGENT_REASONING_NEVER_RENDER__",
  // PR-3B: evaluation_summary 专用 sentinel
  evalRulePrompt: "__EVAL_RULE_PROMPT_NEVER_RENDER__",
  evalRawEvidence: "__EVAL_RAW_EVIDENCE_NEVER_RENDER__",
  evalReasoning: "__EVAL_REASONING_NEVER_RENDER__",
} as const

// 4 条消息 ID（对应 4 个场景，第 5 个 fallback 复用已有消息 + API 拦截）
export const MESSAGE_IDS = {
  answer: "msg-playwright-answer",
  workflowSuccess: "msg-playwright-workflow-success",
  approvalPending: "msg-playwright-approval-pending",
  workflowFailed: "msg-playwright-workflow-failed",
  // PR-2: skill_activity 4 条新消息
  skillNoSideEffect: "msg-pw-skill-no-side-effect",
  skillExternalSuccess: "msg-pw-skill-external-success",
  skillHighRiskBlocked: "msg-pw-skill-high-risk-blocked",
  skillFailed: "msg-pw-skill-failed",
  // PR-3: agent_activity 4 条新消息
  agentSequential: "msg-pw-agent-sequential",
  agentParallel: "msg-pw-agent-parallel",
  agentBlocked: "msg-pw-agent-blocked",
  agentFailed: "msg-pw-agent-failed",
  // PR-3B: evaluation_summary 4 条新消息
  evalPassed: "msg-pw-eval-passed",
  evalFailedPropose: "msg-pw-eval-failed-propose",
  evalNeedsReview: "msg-pw-eval-needs-review",
  evalRollback: "msg-pw-eval-rollback",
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

// PR-2: skill_activity 相关常量
export const SKILL_IDS = {
  noSideEffect: "skill-pw-no-side-effect",
  externalSideEffect: "skill-pw-external-side-effect",
  highRisk: "skill-pw-high-risk",
  failed: "skill-pw-failed",
} as const
export const STEP_RUN_IDS = {
  noSideEffect: "step-pw-no-side-effect",
  externalSideEffect: "step-pw-external-side-effect",
  highRisk: "step-pw-high-risk",
  failed: "step-pw-failed",
} as const
export const TASK_ID_SKILL_SUCCESS = "task-pw-skill-success"
export const TASK_ID_SKILL_EXTERNAL = "task-pw-skill-external"
export const TASK_ID_SKILL_HIGH_RISK = "task-pw-skill-high-risk"
export const TASK_ID_SKILL_FAILED = "task-pw-skill-failed"
export const RUN_ID_SKILL_SUCCESS = "run-pw-skill-success"
export const RUN_ID_SKILL_EXTERNAL = "run-pw-skill-external"
export const RUN_ID_SKILL_HIGH_RISK = "run-pw-skill-high-risk"
export const RUN_ID_SKILL_FAILED = "run-pw-skill-failed"
export const TRACE_ID_SKILL = "trace-pw-skill-0002"
export const SUMMARY_ID_SKILL_EXTERNAL = "sum-pw-skill-external-20260716"

// PR-3: agent_activity 相关常量
export const AGENT_IDS = {
  analyst: "agent-pw-analyst",
  generator: "agent-pw-generator",
  reviewer: "agent-pw-reviewer",
  writer: "agent-pw-writer",
} as const
export const SESSION_IDS = {
  sequential: "session-pw-sequential",
  parallel: "session-pw-parallel",
  blocked: "session-pw-blocked",
  failed: "session-pw-failed",
} as const
export const SUBTASK_IDS = {
  seqAnalyst: "subtask-pw-seq-analyst",
  seqGenerator: "subtask-pw-seq-generator",
  parReviewer: "subtask-pw-par-reviewer",
  parWriter: "subtask-pw-par-writer",
  blockedWriter: "subtask-pw-blocked-writer",
  failedAnalyst: "subtask-pw-failed-analyst",
} as const
export const TASK_ID_AGENT_SEQ = "task-pw-agent-seq"
export const TASK_ID_AGENT_PAR = "task-pw-agent-par"
export const TASK_ID_AGENT_BLOCKED = "task-pw-agent-blocked"
export const TASK_ID_AGENT_FAILED = "task-pw-agent-failed"
export const RUN_ID_AGENT_SEQ = "run-pw-agent-seq"
export const RUN_ID_AGENT_PAR = "run-pw-agent-par"
export const RUN_ID_AGENT_BLOCKED = "run-pw-agent-blocked"
export const RUN_ID_AGENT_FAILED = "run-pw-agent-failed"
export const TRACE_ID_AGENT = "trace-pw-agent-0003"

// PR-3B: evaluation_summary 相关常量
export const EVAL_REPORT_IDS = {
  passed: "eval-pw-passed-001",
  failedPropose: "eval-pw-failed-propose-002",
  needsReview: "eval-pw-needs-review-003",
  rollback: "eval-pw-rollback-004",
} as const
export const TASK_ID_EVAL_PASSED = "task-pw-eval-passed"
export const TASK_ID_EVAL_FAILED = "task-pw-eval-failed"
export const TASK_ID_EVAL_REVIEW = "task-pw-eval-review"
export const TASK_ID_EVAL_ROLLBACK = "task-pw-eval-rollback"
export const RUN_ID_EVAL_PASSED = "run-pw-eval-passed"
export const RUN_ID_EVAL_FAILED = "run-pw-eval-failed"
export const RUN_ID_EVAL_REVIEW = "run-pw-eval-review"
export const RUN_ID_EVAL_ROLLBACK = "run-pw-eval-rollback"
export const TRACE_ID_EVAL = "trace-pw-eval-0004"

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

    // ── PR-2: skill_activity seed 数据 ──────────────────────────

    // 9. 创建 4 个 Skill 记录
    const skillRecords = [
      { id: SKILL_IDS.noSideEffect, name: "询盘智能分级", category: "analysis", automationLevel: "L1" },
      { id: SKILL_IDS.externalSideEffect, name: "外贸报价生成", category: "external", automationLevel: "L2" },
      { id: SKILL_IDS.highRisk, name: "客户跟进CRM同步", category: "external", automationLevel: "L3" },
      { id: SKILL_IDS.failed, name: "单证解析与合规检查", category: "analysis", automationLevel: "L2" },
    ]
    for (const s of skillRecords) {
      await client.query(
        `INSERT INTO "Skill" (id, "workspaceId", name, description, version, category, source, status, "inputSchema", "outputSchema", "usedByAgents", scenarios, "automationLevel", "isValid", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 'CUSTOM', 'active', '{}', '{}', '[]', '[]', $7, true, NOW(), NOW())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, "automationLevel" = EXCLUDED."automationLevel"`,
        [s.id, TEST_WORKSPACE_ID, s.name, `${s.name}测试技能`, "v1.0.0", s.category, s.automationLevel],
      )
    }

    // 10. 场景 5：无副作用 Skill 成功
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_SKILL_SUCCESS}`, RUN_ID_SKILL_SUCCESS, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    // StepRun: inputData 植入 sentinel，但投影服务不查询 inputData
    await client.query(
      `INSERT INTO "StepRun" (id, "stepId", "runId", "workspaceId", "nodeId", "nodeType", status, "inputData", "outputData", "capabilityId", "startedAt", "completedAt", "durationMs", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "srid-pw-skill-success", STEP_RUN_IDS.noSideEffect, RUN_ID_SKILL_SUCCESS, TEST_WORKSPACE_ID,
        "node-skill-1", "skill-call", "completed",
        JSON.stringify({ rawPrompt: SENTINELS.skillRawInput }),  // sentinel 植入 inputData
        JSON.stringify({ result: "graded" }),
        SKILL_IDS.noSideEffect,
        new Date(Date.now() - 5_000), new Date(), 5000,
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.skillNoSideEffect, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "已使用询盘智能分级技能完成分析。",
        TASK_ID_SKILL_SUCCESS, RUN_ID_SKILL_SUCCESS, TRACE_ID_SKILL,
      ],
    )

    // 11. 场景 6：外部副作用 Skill 成功（含 receipt + summary）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_SKILL_EXTERNAL}`, RUN_ID_SKILL_EXTERNAL, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "StepRun" (id, "stepId", "runId", "workspaceId", "nodeId", "nodeType", status, "inputData", "outputData", "capabilityId", "startedAt", "completedAt", "durationMs", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "srid-pw-skill-external", STEP_RUN_IDS.externalSideEffect, RUN_ID_SKILL_EXTERNAL, TEST_WORKSPACE_ID,
        "node-skill-2", "skill-call", "completed",
        JSON.stringify({ mcpPayload: SENTINELS.mcpPayload }),  // sentinel 植入
        JSON.stringify({ quote: "generated" }),
        SKILL_IDS.externalSideEffect,
        new Date(Date.now() - 8_000), new Date(), 8000,
      ],
    )
    await client.query(
      `INSERT INTO "ExecutionSummary" (id, "summaryId", "taskId", "workflowRunId", "workspaceId", "finalStatus", "startedAt", "completedAt", "eventCount", "receiptHashes", version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
      [
        `id-${SUMMARY_ID_SKILL_EXTERNAL}`, SUMMARY_ID_SKILL_EXTERNAL, TASK_ID_SKILL_EXTERNAL, RUN_ID_SKILL_EXTERNAL, TEST_WORKSPACE_ID,
        "completed", new Date(Date.now() - 10_000), new Date(),
        4, JSON.stringify(["hash-skill-1"]), "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ActionReceipt" (id, "receiptId", "taskId", "workflowRunId", "connectorId", "idempotencyKey", outcome, "executedAt", response, "workspaceId", "traceId", version, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        "id-rcpt-pw-skill-ext", "rcpt-pw-skill-ext-1", TASK_ID_SKILL_EXTERNAL, RUN_ID_SKILL_EXTERNAL,
        "conn-crm", "idem-pw-skill-ext-1", "success",
        new Date().toISOString(),
        JSON.stringify({ id: "crm-123", payload: SENTINELS.mcpPayload }),  // sentinel 植入 receipt response
        TEST_WORKSPACE_ID, TRACE_ID_SKILL, "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.skillExternalSuccess, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "已使用外贸报价生成技能完成报价。",
        TASK_ID_SKILL_EXTERNAL, RUN_ID_SKILL_EXTERNAL, TRACE_ID_SKILL,
      ],
    )

    // 12. 场景 7：高风险 Skill 待批准（status=waiting → blocked）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_SKILL_HIGH_RISK}`, RUN_ID_SKILL_HIGH_RISK, TEST_WORKSPACE_ID, "wf-playwright-projection", "waiting"],
    )
    await client.query(
      `INSERT INTO "StepRun" (id, "stepId", "runId", "workspaceId", "nodeId", "nodeType", status, "inputData", "outputData", "capabilityId", "startedAt", "completedAt", "durationMs", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "srid-pw-skill-highrisk", STEP_RUN_IDS.highRisk, RUN_ID_SKILL_HIGH_RISK, TEST_WORKSPACE_ID,
        "node-skill-3", "skill-call", "waiting",
        JSON.stringify({ crmAction: "write", rawPrompt: SENTINELS.skillRawInput }),
        null,
        SKILL_IDS.highRisk,
        new Date(Date.now() - 2_000), null, null,
      ],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "id-acp-pw-skill-hr", "acp-pw-skill-high-risk", TEST_WORKSPACE_ID, TASK_ID_SKILL_HIGH_RISK, RUN_ID_SKILL_HIGH_RISK,
        "pending", "risk.level.critical", "critical", "L3", "CRM 写入操作",
        JSON.stringify({ target: "crm-contact-123", policy: SENTINELS.policy }),
        "1.0.0", new Date(Date.now() + 24 * 60 * 60 * 1000),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.skillHighRiskBlocked, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "客户跟进CRM同步技能需要审批后执行。",
        TASK_ID_SKILL_HIGH_RISK, RUN_ID_SKILL_HIGH_RISK, TRACE_ID_SKILL,
      ],
    )

    // 13. 场景 8：Skill 失败
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "errorMessage", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())`,
      [
        `id-${RUN_ID_SKILL_FAILED}`, RUN_ID_SKILL_FAILED, TEST_WORKSPACE_ID, "wf-playwright-projection", "failed",
        `Skill execution error: ${SENTINELS.skillError}`,
      ],
    )
    await client.query(
      `INSERT INTO "StepRun" (id, "stepId", "runId", "workspaceId", "nodeId", "nodeType", status, "inputData", "outputData", "errorCode", "errorMessage", "capabilityId", "startedAt", "completedAt", "durationMs", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())`,
      [
        "srid-pw-skill-failed", STEP_RUN_IDS.failed, RUN_ID_SKILL_FAILED, TEST_WORKSPACE_ID,
        "node-skill-4", "skill-call", "failed",
        JSON.stringify({ rawPrompt: SENTINELS.skillRawInput }),
        null,
        "PARSE_ERROR",
        `Document parsing failed: ${SENTINELS.skillError}`,
        SKILL_IDS.failed,
        new Date(Date.now() - 3_000), new Date(), 3000,
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.skillFailed, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "单证解析与合规检查技能执行失败。",
        TASK_ID_SKILL_FAILED, RUN_ID_SKILL_FAILED, TRACE_ID_SKILL,
      ],
    )

    // ── PR-3: agent_activity seed 数据 ──────────────────────────

    // 14. 创建 4 个 Agent 记录
    const agentRecords = [
      { id: AGENT_IDS.analyst, name: "市场分析师", role: "analyst" },
      { id: AGENT_IDS.generator, name: "报价生成器", role: "generator" },
      { id: AGENT_IDS.reviewer, name: "质量审核员", role: "reviewer" },
      { id: AGENT_IDS.writer, name: "文档撰写员", role: "writer" },
    ]
    for (const a of agentRecords) {
      await client.query(
        `INSERT INTO "Agent" (id, "workspaceId", name, role, description, status, source, category, "bindSkills", "bindConnectors", "memoryPermission", "harnessVersion", "automationLevel", "canDo", "cannotDo", "statsJson", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 'idle', 'custom', '[]', '[]', '[]', 'read', 'v1.0.0', 'L2', '[]', '[]', '{}', NOW(), NOW())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role`,
        [a.id, TEST_WORKSPACE_ID, a.name, a.role, `${a.name}测试Agent`],
      )
    }

    // 15. 场景 9：串行协作完成（分析师 → 生成器）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_AGENT_SEQ}`, RUN_ID_AGENT_SEQ, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "OrchestrationSession" (id, "sessionId", "workspaceId", "workflowRunId", "orchestratorAgentId", "subAgentIds", mode, status, goal, "inputContext", "startedAt", "completedAt", "createdBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'system', NOW(), NOW())`,
      [
        "id-os-pw-seq", SESSION_IDS.sequential, TEST_WORKSPACE_ID, RUN_ID_AGENT_SEQ,
        AGENT_IDS.analyst, JSON.stringify([AGENT_IDS.analyst, AGENT_IDS.generator]),
        "sequential", "completed", "分析市场并生成报价",
        JSON.stringify({ systemPrompt: SENTINELS.agentSystemPrompt }),  // sentinel 植入 inputContext
        new Date(Date.now() - 15_000), new Date(Date.now() - 5_000),
      ],
    )
    // 子任务 1：分析师已完成
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "output", "startedAt", "completedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())`,
      [
        "id-sat-pw-seq-1", SUBTASK_IDS.seqAnalyst, SESSION_IDS.sequential, TEST_WORKSPACE_ID,
        AGENT_IDS.analyst,
        `Analyze market: ${SENTINELS.agentSystemPrompt}`,  // sentinel 植入 instruction
        JSON.stringify({ handoffPrompt: SENTINELS.agentHandoff }),  // sentinel 植入 inputData
        "completed",
        JSON.stringify({ analysis: "done", agentMessage: SENTINELS.agentMessage }),  // sentinel 植入 output
        new Date(Date.now() - 15_000), new Date(Date.now() - 10_000),
      ],
    )
    // 子任务 2：生成器已完成
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "output", "startedAt", "completedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())`,
      [
        "id-sat-pw-seq-2", SUBTASK_IDS.seqGenerator, SESSION_IDS.sequential, TEST_WORKSPACE_ID,
        AGENT_IDS.generator,
        "Generate quote based on analysis",
        JSON.stringify({ modelReasoning: SENTINELS.agentReasoning }),  // sentinel 植入
        "completed",
        JSON.stringify({ quote: "generated" }),
        new Date(Date.now() - 10_000), new Date(Date.now() - 5_000),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.agentSequential, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "市场分析师和报价生成器已完成串行协作。",
        TASK_ID_AGENT_SEQ, RUN_ID_AGENT_SEQ, TRACE_ID_AGENT,
      ],
    )

    // 16. 场景 10：并行协作中（审核员 + 撰写员 running）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_AGENT_PAR}`, RUN_ID_AGENT_PAR, TEST_WORKSPACE_ID, "wf-playwright-projection", "running"],
    )
    await client.query(
      `INSERT INTO "OrchestrationSession" (id, "sessionId", "workspaceId", "workflowRunId", "orchestratorAgentId", "subAgentIds", mode, status, goal, "inputContext", "startedAt", "createdBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'system', NOW(), NOW())`,
      [
        "id-os-pw-par", SESSION_IDS.parallel, TEST_WORKSPACE_ID, RUN_ID_AGENT_PAR,
        AGENT_IDS.reviewer, JSON.stringify([AGENT_IDS.reviewer, AGENT_IDS.writer]),
        "parallel", "running", "并行审核与撰写",
        JSON.stringify({ systemPrompt: SENTINELS.agentSystemPrompt }),
        new Date(Date.now() - 3_000),
      ],
    )
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "startedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        "id-sat-pw-par-1", SUBTASK_IDS.parReviewer, SESSION_IDS.parallel, TEST_WORKSPACE_ID,
        AGENT_IDS.reviewer,
        `Review document: ${SENTINELS.agentSystemPrompt}`,
        JSON.stringify({ handoffPrompt: SENTINELS.agentHandoff }),
        "running",
        new Date(Date.now() - 3_000),
      ],
    )
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "startedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        "id-sat-pw-par-2", SUBTASK_IDS.parWriter, SESSION_IDS.parallel, TEST_WORKSPACE_ID,
        AGENT_IDS.writer,
        "Write document section",
        JSON.stringify({ modelReasoning: SENTINELS.agentReasoning }),
        "running",
        new Date(Date.now() - 3_000),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.agentParallel, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "质量审核员和文档撰写员正在并行协作中。",
        TASK_ID_AGENT_PAR, RUN_ID_AGENT_PAR, TRACE_ID_AGENT,
      ],
    )

    // 17. 场景 11：高风险子任务阻断
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_AGENT_BLOCKED}`, RUN_ID_AGENT_BLOCKED, TEST_WORKSPACE_ID, "wf-playwright-projection", "waiting"],
    )
    await client.query(
      `INSERT INTO "OrchestrationSession" (id, "sessionId", "workspaceId", "workflowRunId", "orchestratorAgentId", "subAgentIds", mode, status, goal, "inputContext", "startedAt", "createdBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'system', NOW(), NOW())`,
      [
        "id-os-pw-blocked", SESSION_IDS.blocked, TEST_WORKSPACE_ID, RUN_ID_AGENT_BLOCKED,
        AGENT_IDS.writer, JSON.stringify([AGENT_IDS.writer]),
        "sequential", "waiting", "高风险写入操作",
        JSON.stringify({ systemPrompt: SENTINELS.agentSystemPrompt }),
        new Date(Date.now() - 2_000),
      ],
    )
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "startedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        "id-sat-pw-blocked-1", SUBTASK_IDS.blockedWriter, SESSION_IDS.blocked, TEST_WORKSPACE_ID,
        AGENT_IDS.writer,
        `Write to CRM: ${SENTINELS.agentSystemPrompt}`,
        JSON.stringify({ handoffPrompt: SENTINELS.agentHandoff }),
        "waiting",
        new Date(Date.now() - 2_000),
      ],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "id-acp-pw-agent-bl", "acp-pw-agent-blocked", TEST_WORKSPACE_ID, TASK_ID_AGENT_BLOCKED, RUN_ID_AGENT_BLOCKED,
        "pending", "risk.level.critical", "critical", "L3", "Agent CRM 写入操作",
        JSON.stringify({ policy: SENTINELS.policy }),
        "1.0.0", new Date(Date.now() + 24 * 60 * 60 * 1000),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.agentBlocked, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "文档撰写员的高风险操作需要审批后执行。",
        TASK_ID_AGENT_BLOCKED, RUN_ID_AGENT_BLOCKED, TRACE_ID_AGENT,
      ],
    )

    // 18. 场景 12：子 Agent 失败降级
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "errorMessage", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())`,
      [
        `id-${RUN_ID_AGENT_FAILED}`, RUN_ID_AGENT_FAILED, TEST_WORKSPACE_ID, "wf-playwright-projection", "failed",
        `Agent execution error: ${SENTINELS.skillError}`,
      ],
    )
    await client.query(
      `INSERT INTO "OrchestrationSession" (id, "sessionId", "workspaceId", "workflowRunId", "orchestratorAgentId", "subAgentIds", mode, status, goal, "inputContext", "startedAt", "failedAt", "failureReason", "createdBy", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'system', NOW(), NOW())`,
      [
        "id-os-pw-failed", SESSION_IDS.failed, TEST_WORKSPACE_ID, RUN_ID_AGENT_FAILED,
        AGENT_IDS.analyst, JSON.stringify([AGENT_IDS.analyst]),
        "sequential", "failed", "分析任务失败",
        JSON.stringify({ systemPrompt: SENTINELS.agentSystemPrompt }),
        new Date(Date.now() - 5_000), new Date(Date.now() - 2_000),
        `SubAgent failed: ${SENTINELS.skillError}`,
      ],
    )
    await client.query(
      `INSERT INTO "SubAgentTask" (id, "taskId", "sessionId", "workspaceId", "agentId", "instruction", "inputData", "status", "errorCode", "errorMessage", "startedAt", "completedAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        "id-sat-pw-failed-1", SUBTASK_IDS.failedAnalyst, SESSION_IDS.failed, TEST_WORKSPACE_ID,
        AGENT_IDS.analyst,
        `Analyze data: ${SENTINELS.agentSystemPrompt}`,
        JSON.stringify({ handoffPrompt: SENTINELS.agentHandoff }),
        "failed",
        "ANALYSIS_ERROR",
        `Data analysis failed: ${SENTINELS.skillError}`,
        new Date(Date.now() - 5_000), new Date(Date.now() - 2_000),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.agentFailed, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "市场分析师执行失败，部分结果可能不可用。",
        TASK_ID_AGENT_FAILED, RUN_ID_AGENT_FAILED, TRACE_ID_AGENT,
      ],
    )

    // ─── PR-3B: evaluation_summary 4 个场景 ───

    // 场景1：评价通过（passed, score=92, all rules passed, evidence complete）
    // WorkflowRun 必须存在：projectConversation() 中 if (workflowRun) 是应用层门禁，
    // 不存在则跳过 EvaluationReport 查询，evaluation_summary block 不会生成。
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_EVAL_PASSED}`, RUN_ID_EVAL_PASSED, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "EvaluationReport" (id, "reportId", "taskId", "workflowRunId", "workspaceId", score, status, issues, "summaryMd", analysis, "evidencePackId", version, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        `id-${EVAL_REPORT_IDS.passed}`, EVAL_REPORT_IDS.passed, TASK_ID_EVAL_PASSED, RUN_ID_EVAL_PASSED, TEST_WORKSPACE_ID,
        92, "passed",
        JSON.stringify([
          { code: "completeness", severity: "info", detail: "All sections complete" },
          { code: "accuracy", severity: "info", detail: "Data verified" },
        ]),
        `Evaluation report: ${SENTINELS.evalRulePrompt}`,  // sentinel 植入 summaryMd
        JSON.stringify({ provider: "anthropic", model: SENTINELS.evalReasoning, durationSeconds: 12 }),  // sentinel 植入 analysis.model
        "evidence-pack-pw-passed", "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.evalPassed, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "质量评估已完成，结果通过。",
        TASK_ID_EVAL_PASSED, RUN_ID_EVAL_PASSED, TRACE_ID_EVAL,
      ],
    )

    // 场景2：评价失败需提案（needs-rewrite→failed, score=45, 2 rules failed, evidence partial）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_EVAL_FAILED}`, RUN_ID_EVAL_FAILED, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "EvaluationReport" (id, "reportId", "taskId", "workflowRunId", "workspaceId", score, status, issues, "summaryMd", analysis, "evidencePackId", version, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        `id-${EVAL_REPORT_IDS.failedPropose}`, EVAL_REPORT_IDS.failedPropose, TASK_ID_EVAL_FAILED, RUN_ID_EVAL_FAILED, TEST_WORKSPACE_ID,
        45, "needs-rewrite",
        JSON.stringify([
          { code: "accuracy", severity: "error", detail: SENTINELS.evalRawEvidence },  // sentinel 植入 issues[].detail
          { code: "completeness", severity: "error", detail: "Missing 3 sections" },
          { code: "format", severity: "warning", detail: "Table formatting issue" },
        ]),
        `Failed evaluation: ${SENTINELS.evalRulePrompt}`,
        JSON.stringify({ provider: "deepseek", model: SENTINELS.evalReasoning, durationSeconds: 8 }),
        null,  // evidencePackId = null → evidenceCompleteness = none
        "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.evalFailedPropose, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "质量评估未通过，需要修正后重新提交。",
        TASK_ID_EVAL_FAILED, RUN_ID_EVAL_FAILED, TRACE_ID_EVAL,
      ],
    )

    // 场景3：证据不完整待人工复核（needs-review→needs_review, score=70, evidence none）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_EVAL_REVIEW}`, RUN_ID_EVAL_REVIEW, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "EvaluationReport" (id, "reportId", "taskId", "workflowRunId", "workspaceId", score, status, issues, "summaryMd", analysis, "evidencePackId", version, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        `id-${EVAL_REPORT_IDS.needsReview}`, EVAL_REPORT_IDS.needsReview, TASK_ID_EVAL_REVIEW, RUN_ID_EVAL_REVIEW, TEST_WORKSPACE_ID,
        70, "needs-review",
        JSON.stringify([
          { code: "evidence", severity: "warning", detail: SENTINELS.evalRawEvidence },
        ]),
        `Needs review: ${SENTINELS.evalRulePrompt}`,
        JSON.stringify({ provider: "openai", model: SENTINELS.evalReasoning, durationSeconds: 10 }),
        null,
        "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.evalNeedsReview, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "评估结果需要人工复核，证据不完整。",
        TASK_ID_EVAL_REVIEW, RUN_ID_EVAL_REVIEW, TRACE_ID_EVAL,
      ],
    )

    // 场景4：回滚建议（blocked→rollback, score=25, all rules failed, evidence none）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_EVAL_ROLLBACK}`, RUN_ID_EVAL_ROLLBACK, TEST_WORKSPACE_ID, "wf-playwright-projection", "failed"],
    )
    await client.query(
      `INSERT INTO "EvaluationReport" (id, "reportId", "taskId", "workflowRunId", "workspaceId", score, status, issues, "summaryMd", analysis, "evidencePackId", version, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        `id-${EVAL_REPORT_IDS.rollback}`, EVAL_REPORT_IDS.rollback, TASK_ID_EVAL_ROLLBACK, RUN_ID_EVAL_ROLLBACK, TEST_WORKSPACE_ID,
        25, "blocked",
        JSON.stringify([
          { code: "critical_failure", severity: "critical", detail: SENTINELS.evalRawEvidence },
          { code: "data_loss", severity: "critical", detail: "Data corruption detected" },
        ]),
        `Rollback recommended: ${SENTINELS.evalRulePrompt}`,
        JSON.stringify({ provider: "anthropic", model: SENTINELS.evalReasoning, durationSeconds: 15 }),
        null,
        "1.0.0",
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.evalRollback, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "评估建议回滚，存在严重问题。",
        TASK_ID_EVAL_ROLLBACK, RUN_ID_EVAL_ROLLBACK, TRACE_ID_EVAL,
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
    await client.query(`DELETE FROM "SubAgentTask" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "AgentMessage" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "OrchestrationSession" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "StepRun" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ExecutionSummary" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "EvaluationReport" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ActionReceipt" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ApprovalCheckpoint" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "WorkflowRun" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Conversation" WHERE id = $1`, [TEST_CONVERSATION_ID])
    await client.query(`DELETE FROM "Workflow" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Skill" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Agent" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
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
