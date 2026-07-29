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
import { createHash } from "node:crypto"
import { mkdir, writeFile, unlink, rm } from "node:fs/promises"
import { join, resolve } from "node:path"

// ============================================================
// Prisma 连接
// ============================================================

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw"

// 修复：Playwright 单 worker 串行运行多个 spec 文件，每个 spec 在 afterAll
// 中调用 closePool() → pool.end()。下一个 spec 复用此 module 时 pool 已关闭，
// 抛 "Cannot use a pool after calling end on the pool"。
// 解决：用 lazy getter + ended 标记，每次使用前检查 pool 是否已关闭，若是则重建。
let pool: Pool = new Pool({ connectionString, max: 5 })
let poolEnded = false

/** 获取当前可用的 pool（若已 end 则重建） */
function getPool(): Pool {
  if (poolEnded) {
    pool = new Pool({ connectionString, max: 5 })
    poolEnded = false
  }
  return pool
}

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
  // PR-3C: governance_activity 专用 sentinel
  // Proposal 敏感字段（禁止投影）
  proposalSignalSnapshot: "__PROPOSAL_SIGNAL_SNAPSHOT_NEVER_RENDER__",
  proposalRawPatch: "__PROPOSAL_RAW_PATCH_NEVER_RENDER__",
  proposalRollbackPlan: "__PROPOSAL_ROLLBACK_PLAN_NEVER_RENDER__",
  proposalReasoning: "__PROPOSAL_REASONING_NEVER_RENDER__",
  proposalRiskAssessment: "__PROPOSAL_RISK_ASSESSMENT_NEVER_RENDER__",
  proposalEvidence: "__PROPOSAL_EVIDENCE_NEVER_RENDER__",
  proposalPreviousSnapshot: "__PROPOSAL_PREVIOUS_SNAPSHOT_NEVER_RENDER__",
  proposalCanaryMetrics: "__PROPOSAL_CANARY_METRICS_NEVER_RENDER__",
  proposalRejectionReason: "__PROPOSAL_REJECTION_REASON_NEVER_RENDER__",
  // Approval 敏感字段（禁止投影）
  approvalInputSnapshot: "__APPROVAL_INPUT_SNAPSHOT_NEVER_RENDER__",
  approvalPolicySnapshot: "__APPROVAL_POLICY_SNAPSHOT_NEVER_RENDER__",
  approvalDecidedBy: "__APPROVAL_DECIDED_BY_NEVER_RENDER__",
  approvalRequiredSigners: "__APPROVAL_REQUIRED_SIGNERS_NEVER_RENDER__",
  approvalSignedList: "__APPROVAL_SIGNED_LIST_NEVER_RENDER__",
  // Rollback 敏感字段（禁止投影）
  rollbackPlanText: "__ROLLBACK_PLAN_TEXT_NEVER_RENDER__",
  rollbackErrorMessage: "__ROLLBACK_ERROR_MESSAGE_NEVER_RENDER__",
  rollbackRestoredArtifacts: "__ROLLBACK_RESTORED_ARTIFACTS_NEVER_RENDER__",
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
  // PR-3C: governance_activity 4 条新消息（第 5 场景越权访问复用 pending 消息）
  govProposalPending: "msg-pw-gov-pending",
  govProposalApproved: "msg-pw-gov-approved",
  govProposalRejected: "msg-pw-gov-rejected",
  govRollback: "msg-pw-gov-rollback",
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

// PR-3C: governance_activity 相关常量
export const PROPOSAL_IDS = {
  pending: "HEP-pw-pending-001",
  approved: "HEP-pw-approved-002",
  rejected: "HEP-pw-rejected-003",
} as const
export const CHECKPOINT_IDS = {
  pending: "acp-pw-gov-pending",
  approved: "acp-pw-gov-approved",
  rejected: "acp-pw-gov-rejected",
  rollback: "acp-pw-gov-rollback",
} as const
export const ROLLBACK_IDS = {
  requested: "droll-pw-rollback-004",
} as const
export const TASK_ID_GOV_PENDING = "task-pw-gov-pending"
export const TASK_ID_GOV_APPROVED = "task-pw-gov-approved"
export const TASK_ID_GOV_REJECTED = "task-pw-gov-rejected"
export const TASK_ID_GOV_ROLLBACK = "task-pw-gov-rollback"
export const RUN_ID_GOV_PENDING = "run-pw-gov-pending"
export const RUN_ID_GOV_APPROVED = "run-pw-gov-approved"
export const RUN_ID_GOV_REJECTED = "run-pw-gov-rejected"
export const RUN_ID_GOV_ROLLBACK = "run-pw-gov-rollback"
export const TRACE_ID_GOV = "trace-pw-gov-0005"
// 越权访问测试用 workspace（与 TEST_WORKSPACE_ID 隔离）
export const OTHER_WORKSPACE_ID = "ws-playwright-projection-other"

// ============================================================
// PR-4C: Artifact Preview 相关常量
// ============================================================

/**
 * Storage root（与 preview-content / access route 保持一致）
 *
 * 注意：Playwright 测试运行时不加载 Next.js 的 `.env.local`，因此
 * `process.env.OPENCLAW_ARTIFACT_STORAGE_ROOT` 在测试中为 undefined。
 * 这里默认值与 `.env.local` 中的值保持一致（`./.tmp/artifacts`），
 * 确保 fixture 写入路径与 dev server 读取路径相同。
 * resolve() 会相对于 Playwright 的 cwd（apps/web）解析为绝对路径。
 */
export const ARTIFACT_STORAGE_ROOT =
  process.env.OPENCLAW_ARTIFACT_STORAGE_ROOT ?? "./.tmp/artifacts"

/** PR-4C artifact ID（对应 8 条 E2E 场景） */
export const ARTIFACT_IDS = {
  /** 场景 1 + 场景 7：图片 preview + grant 一次性消费 */
  imageReady: "art-pw-image-001",
  /** 场景 2：CSV preview */
  csvReady: "art-pw-csv-001",
  /** 场景 3 + 场景 4：HTML sandbox + CSP */
  htmlReady: "art-pw-html-001",
  /** 场景 5：PDF preview */
  pdfReady: "art-pw-pdf-001",
  /** 场景 6：不支持格式（Office） */
  officeReady: "art-pw-office-001",
  /** 补充：pending artifact（pending 禁止预览） */
  pending: "art-pw-pending-001",
  /** 补充：quarantined artifact（隔离禁止预览/下载） */
  quarantined: "art-pw-quarantined-001",
} as const

/** Storage opaqueId（文件名，只允许字母数字和连字符） */
export const ARTIFACT_OPAQUE_IDS = {
  imageReady: "opaque-pw-image-001",
  csvReady: "opaque-pw-csv-001",
  htmlReady: "opaque-pw-html-001",
  pdfReady: "opaque-pw-pdf-001",
  officeReady: "opaque-pw-office-001",
  pending: "opaque-pw-pending-001",
  quarantined: "opaque-pw-quarantined-001",
} as const

/** StorageRef（local:fs:{opaqueId}） */
export const ARTIFACT_STORAGE_REFS = {
  imageReady: `local:fs:${ARTIFACT_OPAQUE_IDS.imageReady}`,
  csvReady: `local:fs:${ARTIFACT_OPAQUE_IDS.csvReady}`,
  htmlReady: `local:fs:${ARTIFACT_OPAQUE_IDS.htmlReady}`,
  pdfReady: `local:fs:${ARTIFACT_OPAQUE_IDS.pdfReady}`,
  officeReady: `local:fs:${ARTIFACT_OPAQUE_IDS.officeReady}`,
  pending: `local:fs:${ARTIFACT_OPAQUE_IDS.pending}`,
  quarantined: `local:fs:${ARTIFACT_OPAQUE_IDS.quarantined}`,
} as const

/**
 * PR-4C 负向 sentinel（6 个，用户规范 §C PR-4C）
 *
 * 使用方式：
 * - storageRefPrefix / grantTokenPrefix：验证前缀不出现在 DOM 中
 * - fullSha256：运行时由 seedArtifactPreviewFixtures 填充
 * - rawReceipt：植入 DB receiptHash 字段，验证不泄露
 * - htmlScript / externalFetch：植入 HTML 文件内容，验证不执行/不成功
 */
export const ARTIFACT_SENTINELS = {
  /** storageRef 前缀（验证 storageRef 不出现在 DOM 中） */
  storageRefPrefix: "local:fs:",
  /** 完整 SHA-256（运行时填充，验证 64 字符完整 hash 不出现在 DOM 中） */
  fullSha256: "",
  /** grant token 前缀（验证 grant token 不出现在 DOM 中） */
  grantTokenPrefix: "grant-",
  /** receiptHash sentinel（植入 DB，验证不泄露） */
  rawReceipt: "__ARTIFACT_RAW_RECEIPT_NEVER_RENDER__",
  /** HTML script sentinel（植入 HTML 文件，验证不执行/不泄露到父页面 DOM） */
  htmlScript: "__ARTIFACT_HTML_SCRIPT_NEVER_EXECUTES__",
  /** 外部 fetch sentinel（植入 HTML 文件，验证请求不成功） */
  externalFetch: "__ARTIFACT_EXTERNAL_FETCH_NEVER_SUCCEEDS__",
}

/** PR-4C artifact 关联 ID */
export const TASK_ID_ARTIFACT = "task-pw-artifact-preview"
export const RUN_ID_ARTIFACT = "run-pw-artifact-preview"
export const TRACE_ID_ARTIFACT = "trace-pw-artifact-0006"
export const RECEIPT_ID_ARTIFACT = "rcpt-pw-artifact-001"
export const RECEIPT_HASH_ARTIFACT = "rhash-pw-artifact-001"
export const EVENT_ID_ARTIFACT = "evt-pw-artifact-001"
export const IDEMPOTENCY_KEY_ARTIFACT = "idem-pw-artifact-001"

/** PR-4C: artifact preview 消息 ID（关联 RUN_ID_ARTIFACT，触发 artifact block 投影） */
export const MESSAGE_ID_ARTIFACT_PREVIEW = "msg-pw-artifact-preview"

// ============================================================
// Seed：创建全部测试数据
// ============================================================

export async function seedProjectionFixtures(): Promise<void> {
  await cleanupProjectionFixtures()

  const client = await getPool().connect()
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

    // ─── PR-3C: governance_activity 4 个场景 ───
    //
    // 关联链：WorkflowRun → ApprovalCheckpoint → (proposalId) → HarnessProposal
    //         WorkflowRun → RollbackRecord
    // Sentinel 植入策略：在 DB 中故意写入敏感字段（proposedChange / signalSnapshot /
    //   reasoning / rollbackPlan / inputSnapshot / decidedBy / requiredSigners /
    //   signedList / restoredArtifacts / errorMessage），验证这些字段不出现在浏览器 DOM 中。

    // 场景1：Proposal 已创建，等待审批
    //   Proposal.status=pending, ApprovalCheckpoint.decision=pending
    //   必须展示：标题、风险 high、pending、审批入口（Hermes API 提示）
    //   禁止展示：prompt、patch、policy snapshot、signalSnapshot、reasoning
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_GOV_PENDING}`, RUN_ID_GOV_PENDING, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "HarnessProposal" (id, "proposalId", "workspaceId", title, severity, "proposalType", "signalSnapshot", "estimatedImpact", "rollbackPlan", status, reasoning, "riskAssessment", evidence, "previousSnapshot", "canaryMetrics", "proposedChanges", "rejectionReason", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NULL, NOW(), NOW())`,
      [
        "id-hp-pw-pending", PROPOSAL_IDS.pending, TEST_WORKSPACE_ID,
        "升级询盘分拣技能绑定", "high", "skill_binding",
        SENTINELS.proposalSignalSnapshot,  // sentinel: signalSnapshot
        "影响 3 个 Agent 的技能绑定与 2 条评估规则",
        SENTINELS.proposalRollbackPlan,    // sentinel: rollbackPlan
        "pending",
        SENTINELS.proposalReasoning,       // sentinel: reasoning
        SENTINELS.proposalRiskAssessment,  // sentinel: riskAssessment
        JSON.stringify([{ raw: SENTINELS.proposalEvidence }]),  // sentinel: evidence
        JSON.stringify({ snapshot: SENTINELS.proposalPreviousSnapshot }),  // sentinel: previousSnapshot
        JSON.stringify({ metrics: SENTINELS.proposalCanaryMetrics }),     // sentinel: canaryMetrics
        JSON.stringify({ patch: SENTINELS.proposalRawPatch }),            // sentinel: proposedChanges (raw patch)
      ],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", "proposalId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "requiredSigners", "signedList", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW())`,
      [
        "id-acp-pw-gov-pending", CHECKPOINT_IDS.pending, TEST_WORKSPACE_ID,
        TASK_ID_GOV_PENDING, RUN_ID_GOV_PENDING, PROPOSAL_IDS.pending,
        "pending", "risk.level.high", "high", "L3", "升级技能绑定并重新分发给 3 个 Agent",
        JSON.stringify({ target: "skill-001", policy: SENTINELS.approvalInputSnapshot }),  // sentinel: inputSnapshot
        SENTINELS.approvalPolicySnapshot,  // sentinel: policySnapshotVersion
        new Date(Date.now() + 24 * 60 * 60 * 1000),
        JSON.stringify([SENTINELS.approvalRequiredSigners]),  // sentinel: requiredSigners
        JSON.stringify([SENTINELS.approvalSignedList]),       // sentinel: signedList
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.govProposalPending, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "Hermes 已提出技能绑定升级提案，等待人工审批。",
        TASK_ID_GOV_PENDING, RUN_ID_GOV_PENDING, TRACE_ID_GOV,
      ],
    )

    // 场景2：Proposal 被批准
    //   Proposal.status=approved, approvedAt 已设置, ApprovalCheckpoint.decision=approved
    //   必须展示：approved、审批时间、已关联 workflow
    //   禁止展示：lease token、签名、审批人隐私字段（decidedBy / requiredSigners / signedList）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_GOV_APPROVED}`, RUN_ID_GOV_APPROVED, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "HarnessProposal" (id, "proposalId", "workspaceId", title, severity, "proposalType", "signalSnapshot", "estimatedImpact", "rollbackPlan", status, "approvedAt", "approvedBy", reasoning, "riskAssessment", evidence, "previousSnapshot", "canaryMetrics", "proposedChanges", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW())`,
      [
        "id-hp-pw-approved", PROPOSAL_IDS.approved, TEST_WORKSPACE_ID,
        "新增外贸报价评估规则", "medium", "eval_rule",
        SENTINELS.proposalSignalSnapshot,
        "新增 1 条评估规则，影响报价质量评估流程",
        SENTINELS.proposalRollbackPlan,
        "approved",
        new Date(Date.now() - 60 * 60 * 1000),  // approvedAt = 1h ago
        SENTINELS.approvalDecidedBy,  // sentinel: approvedBy (审批人隐私字段)
        SENTINELS.proposalReasoning,
        SENTINELS.proposalRiskAssessment,
        JSON.stringify([{ raw: SENTINELS.proposalEvidence }]),
        JSON.stringify({ snapshot: SENTINELS.proposalPreviousSnapshot }),
        JSON.stringify({ metrics: SENTINELS.proposalCanaryMetrics }),
        JSON.stringify({ patch: SENTINELS.proposalRawPatch }),
      ],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", "proposalId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "decidedAt", "decidedBy", "expiresAt", "requiredSigners", "signedList", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW())`,
      [
        "id-acp-pw-gov-approved", CHECKPOINT_IDS.approved, TEST_WORKSPACE_ID,
        TASK_ID_GOV_APPROVED, RUN_ID_GOV_APPROVED, PROPOSAL_IDS.approved,
        "approved", "risk.level.medium", "medium", "L2", "新增评估规则并激活",
        JSON.stringify({ target: "eval-rule-001", policy: SENTINELS.approvalInputSnapshot }),
        SENTINELS.approvalPolicySnapshot,
        new Date(Date.now() - 60 * 60 * 1000),  // decidedAt = 1h ago
        SENTINELS.approvalDecidedBy,  // sentinel: decidedBy (审批人隐私)
        new Date(Date.now() + 24 * 60 * 60 * 1000),
        JSON.stringify([SENTINELS.approvalRequiredSigners]),
        JSON.stringify([SENTINELS.approvalSignedList]),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.govProposalApproved, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "评估规则提案已获批准，已关联工作流执行。",
        TASK_ID_GOV_APPROVED, RUN_ID_GOV_APPROVED, TRACE_ID_GOV,
      ],
    )

    // 场景3：Proposal 被拒绝
    //   Proposal.status=rejected, rejectedAt 已设置, ApprovalCheckpoint.decision=rejected
    //   必须展示：rejected、受控原因（REJECTED_BY_REVIEWER）
    //   禁止展示：任意 connector/error payload、原始拒绝原因、审批人隐私
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_GOV_REJECTED}`, RUN_ID_GOV_REJECTED, TEST_WORKSPACE_ID, "wf-playwright-projection", "completed"],
    )
    await client.query(
      `INSERT INTO "HarnessProposal" (id, "proposalId", "workspaceId", title, severity, "proposalType", "signalSnapshot", "estimatedImpact", "rollbackPlan", status, "rejectedAt", "rejectedBy", "rejectionReason", reasoning, "riskAssessment", evidence, "previousSnapshot", "canaryMetrics", "proposedChanges", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW(), NOW())`,
      [
        "id-hp-pw-rejected", PROPOSAL_IDS.rejected, TEST_WORKSPACE_ID,
        "修改连接器策略（高风险）", "critical", "connector_policy",
        SENTINELS.proposalSignalSnapshot,
        "修改邮件连接器策略，影响所有询盘流入",
        SENTINELS.proposalRollbackPlan,
        "rejected",
        new Date(Date.now() - 30 * 60 * 1000),  // rejectedAt = 30m ago
        SENTINELS.approvalDecidedBy,  // sentinel: rejectedBy
        SENTINELS.proposalRejectionReason,  // sentinel: rejectionReason (原始拒绝原因)
        SENTINELS.proposalReasoning,
        SENTINELS.proposalRiskAssessment,
        JSON.stringify([{ raw: SENTINELS.proposalEvidence }]),
        JSON.stringify({ snapshot: SENTINELS.proposalPreviousSnapshot }),
        JSON.stringify({ metrics: SENTINELS.proposalCanaryMetrics }),
        JSON.stringify({ patch: SENTINELS.proposalRawPatch }),
      ],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", "proposalId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "decidedAt", "decidedBy", "expiresAt", "requiredSigners", "signedList", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW())`,
      [
        "id-acp-pw-gov-rejected", CHECKPOINT_IDS.rejected, TEST_WORKSPACE_ID,
        TASK_ID_GOV_REJECTED, RUN_ID_GOV_REJECTED, PROPOSAL_IDS.rejected,
        "rejected", "risk.level.critical", "critical", "L4", "修改连接器策略",
        JSON.stringify({ target: "conn-email", policy: SENTINELS.approvalInputSnapshot }),
        SENTINELS.approvalPolicySnapshot,
        new Date(Date.now() - 30 * 60 * 1000),
        SENTINELS.approvalDecidedBy,
        new Date(Date.now() + 24 * 60 * 60 * 1000),
        JSON.stringify([SENTINELS.approvalRequiredSigners]),
        JSON.stringify([SENTINELS.approvalSignedList]),
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.govProposalRejected, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "连接器策略修改提案已被拒绝。",
        TASK_ID_GOV_REJECTED, RUN_ID_GOV_REJECTED, TRACE_ID_GOV,
      ],
    )

    // 场景4：回滚建议
    //   RollbackRecord.status=requested, rollbackType=harness-snapshot
    //   必须展示：rollback pending、影响摘要、人工确认入口
    //   禁止展示：一键自动回滚、原始 snapshot（rollbackPlan / restoredArtifacts / errorMessage）
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
      [`id-${RUN_ID_GOV_ROLLBACK}`, RUN_ID_GOV_ROLLBACK, TEST_WORKSPACE_ID, "wf-playwright-projection", "failed"],
    )
    await client.query(
      `INSERT INTO "ApprovalCheckpoint" (id, "checkpointId", "workspaceId", "taskId", "workflowRunId", decision, "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())`,
      [
        "id-acp-pw-gov-rollback", CHECKPOINT_IDS.rollback, TEST_WORKSPACE_ID,
        TASK_ID_GOV_ROLLBACK, RUN_ID_GOV_ROLLBACK,
        "pending", "rollback.required", "high", "L3", "回滚到上一 Harness 快照",
        JSON.stringify({ snapshot: SENTINELS.approvalInputSnapshot }),
        SENTINELS.approvalPolicySnapshot,
        new Date(Date.now() + 48 * 60 * 60 * 1000),
      ],
    )
    await client.query(
      `INSERT INTO "RollbackRecord" (id, "rollbackId", "workspaceId", "workflowRunId", "taskId", "rollbackType", status, "rollbackPlan", reason, "requestedBy", "checkpointId", "errorMessage", "restoredArtifacts", "traceId", "auditTraceId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())`,
      [
        "id-rr-pw-rollback", ROLLBACK_IDS.requested, TEST_WORKSPACE_ID,
        RUN_ID_GOV_ROLLBACK, TASK_ID_GOV_ROLLBACK,
        "harness-snapshot", "requested",
        SENTINELS.rollbackPlanText,           // sentinel: rollbackPlan (原始快照文本)
        "评估失败导致需要回滚到上一 Harness 版本，影响 2 个 Agent",
        "system", CHECKPOINT_IDS.rollback,
        SENTINELS.rollbackErrorMessage,       // sentinel: errorMessage (原始错误栈)
        JSON.stringify([{ id: "art-001", desc: SENTINELS.rollbackRestoredArtifacts }]),  // sentinel: restoredArtifacts
        TRACE_ID_GOV, TRACE_ID_GOV,
      ],
    )
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
      [
        MESSAGE_IDS.govRollback, TEST_WORKSPACE_ID, TEST_CONVERSATION_ID,
        "assistant", "评估建议回滚到上一版本，等待人工确认。",
        TASK_ID_GOV_ROLLBACK, RUN_ID_GOV_ROLLBACK, TRACE_ID_GOV,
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
  const client = await getPool().connect()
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
    // PR-3C: RollbackRecord 必须在 WorkflowRun 之前删除（通过 workflowRunId 关联）
    await client.query(`DELETE FROM "RollbackRecord" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ApprovalCheckpoint" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "WorkflowRun" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Conversation" WHERE id = $1`, [TEST_CONVERSATION_ID])
    await client.query(`DELETE FROM "Workflow" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Skill" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "Agent" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    // PR-3C: HarnessProposal 在 Workspace 删除前清理
    await client.query(`DELETE FROM "HarnessProposal" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "WorkspaceSettings" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    // PR-4C: Artifact 相关表清理（在 AuditLog 之前，在 Workspace 之前）
    await client.query(`DELETE FROM "ArtifactIntegrityCheck" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ArtifactAccessGrant" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
    await client.query(`DELETE FROM "ArtifactRecord" WHERE "workspaceId" = $1`, [TEST_WORKSPACE_ID])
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
  const res = await getPool().query(
    `SELECT * FROM "AuditLog"
     WHERE "workspaceId" = $1 AND action LIKE 'conversation.projection%'
     ORDER BY "createdAt" DESC LIMIT 20`,
    [TEST_WORKSPACE_ID],
  )
  return res.rows
}

export async function getExecutionSummaryBySummaryId(summaryId: string): Promise<any | null> {
  const res = await getPool().query(
    `SELECT * FROM "ExecutionSummary" WHERE "summaryId" = $1`,
    [summaryId],
  )
  return res.rows[0] ?? null
}

// ============================================================
// PR-4C: Artifact Preview 测试数据 seed / cleanup
// ============================================================

/** 解析后的 storage root 绝对路径 */
const STORAGE_ROOT_ABS = resolve(ARTIFACT_STORAGE_ROOT)

/** 计算 bytes 的 SHA-256（64 字符 hex） */
function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** 1x1 透明 PNG（有效 magic bytes + 完整 PNG 结构） */
function makePngBytes(): Buffer {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  )
}

/** 最小有效 PDF（%PDF-1.4 + 空页面结构） */
function makePdfBytes(): Buffer {
  return Buffer.from(
    "%PDF-1.4\n" +
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
    "2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n" +
    "xref\n0 3\n" +
    "0000000000 65535 f \n" +
    "0000000009 00000 n \n" +
    "0000000052 00000 n \n" +
    "trailer<</Size 3/Root 1 0 R>>\n" +
    "startxref\n101\n%%EOF",
    "utf-8",
  )
}

/** CSV 测试数据：150 行 × 25 列，含 <script> 和长单元格 */
function makeCsvBytes(): Buffer {
  const headers = Array.from({ length: 25 }, (_, i) => `col_${i + 1}`)
  const rows: string[] = []
  for (let r = 1; r <= 149; r++) {
    const cells: string[] = []
    for (let c = 0; c < 25; c++) {
      if (r === 1 && c === 0) {
        // 植入 <script> 标签（验证 HTML 转义）
        cells.push(`<script>alert("xss")</script>`)
      } else if (r === 2 && c === 1) {
        // 植入长单元格（验证截断，maxCellLength=200）
        cells.push("X".repeat(300))
      } else {
        cells.push(`r${r}c${c}`)
      }
    }
    rows.push(cells.join(","))
  }
  return Buffer.from([headers.join(","), ...rows].join("\n"), "utf-8")
}

/** HTML 测试数据：含 <script>、外部 <img>、外部 fetch、sentinel */
function makeHtmlBytes(): Buffer {
  const html = `<!DOCTYPE html>
<html>
<head><title>Artifact Preview Test</title></head>
<body>
<h1>HTML Artifact Preview</h1>
<p>这是沙盒 HTML 预览测试。</p>
<!-- 植入 script sentinel（验证不执行） -->
<script>
  // __ARTIFACT_HTML_SCRIPT_NEVER_EXECUTES__
  window.parent.postMessage("HTML_SCRIPT_EXECUTED", "*");
  document.title = "SCRIPT_EXECUTED";
</script>
<!-- 植入外部 img（验证 CSP img-src 阻断外部图片） -->
<img src="https://evil.example.com/__ARTIFACT_EXTERNAL_FETCH_NEVER_SUCCEEDS__.png" alt="external" />
<!-- 植入外部 fetch（验证 CSP connect-src 阻断） -->
<script>
  fetch("https://evil.example.com/__ARTIFACT_EXTERNAL_FETCH_NEVER_SUCCEEDS__")
    .then(function() { document.title = "FETCH_SUCCEEDED"; })
    .catch(function() {});
</script>
<!-- 植入 form（验证 CSP form-action 阻断） -->
<form action="https://evil.example.com/submit"><button type="submit">submit</button></form>
<!-- 植入 iframe（验证 CSP frame-src 阻断） -->
<iframe src="https://evil.example.com/embed"></iframe>
</body>
</html>`
  return Buffer.from(html, "utf-8")
}

/** 写入 storage 文件到 {storageRoot}/{workspaceId}/{opaqueId} */
async function writeStorageFile(
  workspaceId: string,
  opaqueId: string,
  bytes: Buffer,
): Promise<void> {
  const safeWorkspace = workspaceId.replace(/[^a-zA-Z0-9-]/g, "")
  const dir = join(STORAGE_ROOT_ABS, safeWorkspace)
  try {
    await mkdir(dir, { recursive: true })
  } catch (err: unknown) {
    // Windows EPERM: directory may already exist but be locked by another process (e.g., dev server file watcher).
    // Ignore EPERM and proceed — writeFile will fail if the directory truly doesn't exist.
    if (!(err instanceof Error && "code" in err && (err as { code: string }).code === "EPERM")) {
      throw err
    }
  }
  await writeFile(join(dir, opaqueId), bytes)
}

/** 删除 storage 文件 */
async function deleteStorageFile(
  workspaceId: string,
  opaqueId: string,
): Promise<void> {
  const safeWorkspace = workspaceId.replace(/[^a-zA-Z0-9-]/g, "")
  const filePath = join(STORAGE_ROOT_ABS, safeWorkspace, opaqueId)
  try {
    await unlink(filePath)
  } catch {
    // 文件不存在视为已删除
  }
}

/** 删除 workspace storage 目录 */
async function cleanupWorkspaceStorage(workspaceId: string): Promise<void> {
  const safeWorkspace = workspaceId.replace(/[^a-zA-Z0-9-]/g, "")
  const dir = join(STORAGE_ROOT_ABS, safeWorkspace)
  try {
    await rm(dir, { recursive: true, force: true })
  } catch {
    // 目录不存在视为已删除
  }
}

/**
 * 插入 ArtifactRecord 到 DB
 *
 * 注意：receiptHash 字段植入 sentinel，验证不泄露到 DOM。
 * storageRef 使用真实值（storage adapter 需要读取文件）。
 * sha256 使用文件真实 hash（验证完整 hash 不泄露，只暴露前 12 位）。
 */
async function insertArtifactRecord(
  client: import("pg").PoolClient,
  params: {
    artifactId: string
    workspaceId: string
    mediaType: string
    byteSize: number
    sha256: string
    storageRef: string
    previewKind: string
    status: string
    sensitivity?: string
    failureReasonCode?: string | null
    displayName?: string
  },
): Promise<void> {
  await client.query(
    `INSERT INTO "ArtifactRecord" (
      id, "artifactId", "workspaceId", "taskId", "workflowRunId", "runtimeId",
      "connectorId", "receiptId", "receiptHash", "eventId", "idempotencyKey",
      "displayName", "mediaType", "byteSize", "sha256", "storageRef",
      "previewKind", "retentionUntil", "sensitivity", "status",
      "failureReasonCode", "failureMessage",
      "automationLevel", "riskLevel", "approvalStatus", "auditTraceId",
      "createdAt", "updatedAt"
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
      $12, $13, $14, $15, $16, $17, $18, $19, $20,
      $21, $22, $23, $24, $25, $26, NOW(), NOW()
    )`,
    [
      `id-${params.artifactId}`,         // id
      params.artifactId,                  // artifactId
      params.workspaceId,                 // workspaceId
      TASK_ID_ARTIFACT,                   // taskId
      RUN_ID_ARTIFACT,                    // workflowRunId
      "runtime-pw-artifact",              // runtimeId
      "conn-artifact",                    // connectorId
      RECEIPT_ID_ARTIFACT,                // receiptId
      // receiptHash 植入 sentinel（验证不泄露到 DOM）
      ARTIFACT_SENTINELS.rawReceipt,
      EVENT_ID_ARTIFACT,                  // eventId
      `${IDEMPOTENCY_KEY_ARTIFACT}-${params.artifactId}`, // idempotencyKey
      params.displayName ?? "artifact-test", // displayName
      params.mediaType,                   // mediaType
      params.byteSize,                    // byteSize
      params.sha256,                      // sha256（完整 64 字符 hex）
      params.storageRef,                  // storageRef
      params.previewKind,                 // previewKind
      null,                               // retentionUntil
      params.sensitivity ?? "internal",   // sensitivity
      params.status,                      // status
      params.failureReasonCode ?? null,   // failureReasonCode
      null,                               // failureMessage
      "L2",                               // automationLevel
      "low",                              // riskLevel
      "not_required",                     // approvalStatus
      TRACE_ID_ARTIFACT,                  // auditTraceId
    ],
  )
}

/**
 * PR-4C: seed artifact preview 测试数据
 *
 * 创建 7 个 ArtifactRecord + 对应 storage 文件：
 * 1. imageReady (PNG) — 场景 1 + 场景 7
 * 2. csvReady (CSV) — 场景 2
 * 3. htmlReady (HTML) — 场景 3 + 场景 4
 * 4. pdfReady (PDF) — 场景 5
 * 5. officeReady (Office) — 场景 6
 * 6. pending (PNG, pending) — 补充
 * 7. quarantined (PNG, quarantined) — 补充
 *
 * 同时填充 ARTIFACT_SENTINELS.fullSha256 为 imageReady 的完整 SHA-256。
 */
export async function seedArtifactPreviewFixtures(): Promise<void> {
  await cleanupArtifactPreviewFixtures()

  // 1. 创建 storage 文件并计算 SHA-256
  const pngBytes = makePngBytes()
  const csvBytes = makeCsvBytes()
  const htmlBytes = makeHtmlBytes()
  const pdfBytes = makePdfBytes()

  // Office / pending / quarantined 不需要实际 storage 文件（不会读取）
  // 但为完整性仍写入一个占位文件（Office 会被 415 拒绝，pending/quarantined 会被策略拒绝）
  const officeBytes = Buffer.from("PK\x03\x04placeholder-office-docx", "utf-8")

  await writeStorageFile(TEST_WORKSPACE_ID, ARTIFACT_OPAQUE_IDS.imageReady, pngBytes)
  await writeStorageFile(TEST_WORKSPACE_ID, ARTIFACT_OPAQUE_IDS.csvReady, csvBytes)
  await writeStorageFile(TEST_WORKSPACE_ID, ARTIFACT_OPAQUE_IDS.htmlReady, htmlBytes)
  await writeStorageFile(TEST_WORKSPACE_ID, ARTIFACT_OPAQUE_IDS.pdfReady, pdfBytes)
  await writeStorageFile(TEST_WORKSPACE_ID, ARTIFACT_OPAQUE_IDS.officeReady, officeBytes)
  // pending / quarantined 的 storage 文件不创建（策略拒绝在 storage 读取之前）

  const pngSha = sha256(pngBytes)
  const csvSha = sha256(csvBytes)
  const htmlSha = sha256(htmlBytes)
  const pdfSha = sha256(pdfBytes)
  const officeSha = sha256(officeBytes)
  // pending / quarantined 无 storage 文件，使用占位 hash
  const placeholderSha = "0".repeat(64)

  // 填充 sentinel：imageReady 的完整 SHA-256（用于验证不泄露）
  ARTIFACT_SENTINELS.fullSha256 = pngSha

  // 2. 创建 WorkflowRun（ArtifactRecord 关联）
  const client = await getPool().connect()
  try {
    await client.query(
      `INSERT INTO "WorkflowRun" (id, "runId", "workspaceId", "workflowId", status, output, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`,
      [
        `id-${RUN_ID_ARTIFACT}`,
        RUN_ID_ARTIFACT,
        TEST_WORKSPACE_ID,
        "wf-playwright-projection",
        "completed",
        JSON.stringify({ artifacts: "generated" }),
      ],
    )

    // 2.5 创建 ConversationMessage（关联 RUN_ID_ARTIFACT，projection 通过 workflowRunId 关联 ArtifactRecord）
    await client.query(
      `INSERT INTO "ConversationMessage" (id, "workspaceId", "conversationId", role, content, "taskId", "workflowRunId", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (id) DO UPDATE SET "workflowRunId" = EXCLUDED."workflowRunId", "traceId" = EXCLUDED."traceId"`,
      [
        MESSAGE_ID_ARTIFACT_PREVIEW,
        TEST_WORKSPACE_ID,
        TEST_CONVERSATION_ID,
        "assistant",
        "以下是本次工作流生成的产物预览：",
        TASK_ID_ARTIFACT,
        RUN_ID_ARTIFACT,
        TRACE_ID_ARTIFACT,
      ],
    )

    // 3. 创建 ArtifactRecord（7 条）
    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.imageReady,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "image/png",
      byteSize: pngBytes.length,
      sha256: pngSha,
      storageRef: ARTIFACT_STORAGE_REFS.imageReady,
      previewKind: "image",
      status: "ready",
      displayName: "test-image.png",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.csvReady,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "text/csv",
      byteSize: csvBytes.length,
      sha256: csvSha,
      storageRef: ARTIFACT_STORAGE_REFS.csvReady,
      previewKind: "table",
      status: "ready",
      displayName: "test-data.csv",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.htmlReady,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "text/html",
      byteSize: htmlBytes.length,
      sha256: htmlSha,
      storageRef: ARTIFACT_STORAGE_REFS.htmlReady,
      previewKind: "html_sandbox",
      status: "ready",
      displayName: "test-page.html",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.pdfReady,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "application/pdf",
      byteSize: pdfBytes.length,
      sha256: pdfSha,
      storageRef: ARTIFACT_STORAGE_REFS.pdfReady,
      previewKind: "pdf",
      status: "ready",
      displayName: "test-doc.pdf",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.officeReady,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byteSize: officeBytes.length,
      sha256: officeSha,
      storageRef: ARTIFACT_STORAGE_REFS.officeReady,
      previewKind: "none",
      status: "ready",
      displayName: "test-doc.docx",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.pending,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "image/png",
      byteSize: pngBytes.length,
      sha256: placeholderSha,
      storageRef: ARTIFACT_STORAGE_REFS.pending,
      previewKind: "image",
      status: "pending",
      displayName: "pending-image.png",
    })

    await insertArtifactRecord(client, {
      artifactId: ARTIFACT_IDS.quarantined,
      workspaceId: TEST_WORKSPACE_ID,
      mediaType: "image/png",
      byteSize: pngBytes.length,
      sha256: placeholderSha,
      storageRef: ARTIFACT_STORAGE_REFS.quarantined,
      previewKind: "image",
      status: "quarantined",
      displayName: "quarantined-image.png",
    })
  } finally {
    client.release()
  }
}

/**
 * PR-4C: cleanup artifact preview 测试数据
 *
 * 删除 DB 记录 + storage 文件。
 */
export async function cleanupArtifactPreviewFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    // 删除 DB 记录（按外键逆序）
    await client.query(
      `DELETE FROM "ArtifactIntegrityCheck" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "ArtifactAccessGrant" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(
      `DELETE FROM "ArtifactRecord" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    // 删除 WorkflowRun（artifact 关联）
    await client.query(
      `DELETE FROM "WorkflowRun" WHERE "runId" = $1`,
      [RUN_ID_ARTIFACT],
    )
    // 删除 artifact 相关审计日志（保留其他审计日志）
    await client.query(
      `DELETE FROM "AuditLog" WHERE "workspaceId" = $1 AND action LIKE 'artifact.%'`,
      [TEST_WORKSPACE_ID],
    )
  } catch (error) {
    console.error("[cleanupArtifactPreviewFixtures] DB error:", error)
  } finally {
    client.release()
  }

  // 删除 storage 文件（整个 workspace 目录）
  await cleanupWorkspaceStorage(TEST_WORKSPACE_ID)
}

/**
 * 查询 artifact 相关审计日志
 */
export async function getArtifactAuditLogs(
  artifactId?: string,
): Promise<Array<{ action: string; targetid: string; detail: string; risklevel: string; createdat: Date }>> {
  if (artifactId) {
    const res = await getPool().query(
      `SELECT action, "targetId", detail, "riskLevel", "createdAt"
       FROM "AuditLog"
       WHERE "workspaceId" = $1 AND "targetId" = $2 AND action LIKE 'artifact.%'
       ORDER BY "createdAt" DESC`,
      [TEST_WORKSPACE_ID, artifactId],
    )
    return res.rows
  }
  const res = await getPool().query(
    `SELECT action, "targetId", detail, "riskLevel", "createdAt"
     FROM "AuditLog"
     WHERE "workspaceId" = $1 AND action LIKE 'artifact.%'
     ORDER BY "createdAt" DESC`,
    [TEST_WORKSPACE_ID],
  )
  return res.rows
}

/**
 * 查询 ArtifactAccessGrant 状态
 */
export async function getAccessGrant(
  grantId: string,
): Promise<{ status: string; consumedat: Date | null } | null> {
  const res = await getPool().query(
    `SELECT status, "consumedAt" FROM "ArtifactAccessGrant" WHERE "grantId" = $1`,
    [grantId],
  )
  return res.rows[0] ?? null
}

/**
 * 查询 ArtifactRecord
 */
export async function getArtifactRecord(
  artifactId: string,
): Promise<{ status: string; storageref: string; sha256: string } | null> {
  const res = await getPool().query(
    `SELECT status, "storageRef", sha256 FROM "ArtifactRecord" WHERE "artifactId" = $1`,
    [artifactId],
  )
  return res.rows[0] ?? null
}

export async function closePool(): Promise<void> {
  await pool.end()
  poolEnded = true
}
