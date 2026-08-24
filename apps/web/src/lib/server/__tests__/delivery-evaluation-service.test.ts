/**
 * Phase 3 单元测试：可验证交付证据与完成裁定
 *
 * 覆盖 5 个场景：
 *   1. 测试成功 + 证据完整 → completed
 *   2. 测试失败 → failed
 *   3. connector receipt 缺失 → 不可 completed（partial/failed）
 *   4. 未审批 L3 → waiting_approval（禁止 completed）
 *   5. summary 能追溯 taskId/workflowRunId/traceId
 *
 * 遵守 AGENTS.md §3 / §6 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { DeliveryPlanPayload } from "@/lib/server/delivery-plan-service"
import type { DeliverySummary } from "@/lib/server/delivery-evaluation-service"

// ============================================================
// Mock：audit
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
const mockActorFromSession = vi.fn(async () => "test-evaluator@hermesclaw.dev")
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: () => mockActorFromSession(),
}))

// ============================================================
// Mock：logger
// ============================================================
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ============================================================
// Mock：prisma — 覆盖 evaluateDelivery 触达的所有模型
// ============================================================
const mockWorkflowRunFindFirst = vi.fn()
const mockDeliveryPlanFindFirst = vi.fn()
const mockStepRunFindMany = vi.fn()
const mockActionReceiptFindMany = vi.fn()
const mockArtifactFindMany = vi.fn()
const mockApprovalCheckpointFindFirst = vi.fn()
const mockAuditLogFindFirst = vi.fn()
const mockDeliveryRecordFindFirst = vi.fn()
const mockDeliveryRecordCreate = vi.fn()
const mockAcceptanceCriterionCreate = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    workflowRun: { findFirst: (args: unknown) => mockWorkflowRunFindFirst(args) },
    deliveryPlan: { findFirst: (args: unknown) => mockDeliveryPlanFindFirst(args) },
    stepRun: { findMany: (args: unknown) => mockStepRunFindMany(args) },
    actionReceipt: { findMany: (args: unknown) => mockActionReceiptFindMany(args) },
    artifact: { findMany: (args: unknown) => mockArtifactFindMany(args) },
    approvalCheckpoint: { findFirst: (args: unknown) => mockApprovalCheckpointFindFirst(args) },
    auditLog: { findFirst: (args: unknown) => mockAuditLogFindFirst(args) },
    deliveryRecord: {
      findFirst: (args: unknown) => mockDeliveryRecordFindFirst(args),
      create: (args: unknown) => mockDeliveryRecordCreate(args),
    },
    acceptanceCriterion: { create: (args: unknown) => mockAcceptanceCriterionCreate(args) },
  },
}))

// ============================================================
// 导入被测函数
// ============================================================
import { evaluateDelivery, getDeliveryRecordByWorkflowRun } from "@/lib/server/delivery-evaluation-service"

// ============================================================
// 辅助：构造标准 plan payload
// ============================================================
function buildPlanPayload(overrides: Partial<DeliveryPlanPayload> = {}): DeliveryPlanPayload {
  return {
    goal: "生成 React 组件",
    scope: "code.modify",
    steps: [
      { id: "step-1", label: "执行交付动作", actionType: "code.modify", hasExternalSideEffect: false },
    ],
    acceptanceCriteria: [
      "代码生成成功且 AuditLog 留痕",
    ],
    risks: [{ description: "常规风险", severity: "low" }],
    automationLevel: "L2",
    rollbackPlan: "无副作用，无需回滚",
    ...overrides,
  }
}

/** 通用 mock 设置（run 存在 + 无已有 record） */
function setupBaseMocks() {
  mockWorkflowRunFindFirst.mockResolvedValue({
    runId: "run-eval-001",
    workspaceId: "ws-test-phase3",
    inputContext: { taskId: "task-eval-001" },
  })
  mockDeliveryRecordFindFirst.mockResolvedValue(null) // 无已有 record
  mockDeliveryRecordCreate.mockImplementation(async (args: { data: { recordId: string } }) => ({
    ...args.data,
    id: "db-id",
  }))
  mockAcceptanceCriterionCreate.mockResolvedValue({})
  mockAuditLogFindFirst.mockResolvedValue({ traceId: "trace-eval-001" })
}

// ============================================================
// 场景 1：测试成功 + 证据完整 → completed
// ============================================================
describe("Phase 3 场景 1：测试成功 + 证据完整 → completed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("所有 criteria passed + receipt 完整 + 无审批 + 无 failed 步骤 → completed", async () => {
    const planPayload = buildPlanPayload({
      acceptanceCriteria: [
        "代码生成成功",
      ],
      steps: [
        { id: "step-1", label: "执行交付", actionType: "code.modify", hasExternalSideEffect: false },
      ],
    })
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-001",
      taskId: "task-eval-001",
      auditTraceId: "trace-eval-001",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-001", nodeId: "step-1", status: "completed", outputData: { result: "ok" } },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null) // L2 无审批

    const result = await evaluateDelivery("run-eval-001", "ws-test-phase3")

    expect(result.status).toBe("completed")
    expect(result.summary.finalStatus).toBe("completed")
    expect(result.summary.receiptIntegrity).toBe(true)
    expect(result.summary.approvalStatus).toBeNull()

    // 所有 criteria passed
    expect(result.criteriaResults.every((c) => c.status === "passed")).toBe(true)

    // 写 delivery.record.created + delivery.completed 审计
    const createdCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_RECORD_CREATED,
    )
    expect(createdCall).toBeDefined()
    const completedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_COMPLETED,
    )
    expect(completedCall).toBeDefined()

    // 持久化 DeliveryRecord
    expect(mockDeliveryRecordCreate).toHaveBeenCalledTimes(1)
    const createCall = mockDeliveryRecordCreate.mock.calls[0][0] as { data: { status: string; recordId: string } }
    expect(createCall.data.status).toBe("completed")
  })
})

// ============================================================
// 场景 2：测试失败 → failed
// ============================================================
describe("Phase 3 场景 2：测试失败 → failed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("StepRun status=failed → criteria failed → status=failed", async () => {
    const planPayload = buildPlanPayload()
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-002",
      taskId: "task-eval-002",
      auditTraceId: "trace-eval-002",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-002", nodeId: "step-1", status: "failed", outputData: null, errorMessage: "执行失败" },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const result = await evaluateDelivery("run-eval-002", "ws-test-phase3")

    expect(result.status).toBe("failed")
    expect(result.summary.finalStatus).toBe("failed")

    // criteria 应有 failed
    const failedCriteria = result.criteriaResults.filter((c) => c.status === "failed")
    expect(failedCriteria.length).toBeGreaterThan(0)

    // 写 delivery.acceptance.failed 审计
    const failedAuditCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_ACCEPTANCE_FAILED,
    )
    expect(failedAuditCall).toBeDefined()

    // 不写 delivery.completed
    const completedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_COMPLETED,
    )
    expect(completedCall).toBeUndefined()
  })
})

// ============================================================
// 场景 3：connector receipt 缺失 → 不可 completed
// ============================================================
describe("Phase 3 场景 3：connector receipt 缺失 → 不可 completed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("有外部副作用步骤但无 success receipt → receiptIntegrity=false → partial/failed", async () => {
    const planPayload = buildPlanPayload({
      steps: [
        { id: "step-1", label: "发送邮件", actionType: "email.send", hasExternalSideEffect: true },
      ],
      acceptanceCriteria: ["邮件发送成功"],
    })
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-003",
      taskId: "task-eval-003",
      auditTraceId: "trace-eval-003",
      payload: planPayload,
      version: 1,
    })
    // 步骤 completed 但无 receipt
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-003", nodeId: "step-1", nodeType: "connector-call", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([]) // 无 receipt
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const result = await evaluateDelivery("run-eval-003", "ws-test-phase3")

    // 关键：不可 completed
    expect(result.status).not.toBe("completed")
    expect(result.summary.receiptIntegrity).toBe(false)

    // 应为 partial（criteria passed 但 receipt 不完整）
    expect(result.status).toBe("partial")
  })

  it("有 connector 步骤 + receipt outcome=failure → failed", async () => {
    const planPayload = buildPlanPayload({
      steps: [
        { id: "step-1", label: "发送邮件", actionType: "email.send", hasExternalSideEffect: true },
      ],
    })
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-003b",
      taskId: "task-eval-003b",
      auditTraceId: "trace-eval-003b",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-003b", nodeId: "step-1", nodeType: "connector-call", status: "failed", outputData: null },
    ])
    mockActionReceiptFindMany.mockResolvedValue([
      { receiptId: "rcpt-003", outcome: "failure", connectorId: "email-connector" },
    ])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const result = await evaluateDelivery("run-eval-003b", "ws-test-phase3")

    expect(result.status).toBe("failed")
    expect(result.summary.receiptIntegrity).toBe(false)
  })
})

// ============================================================
// 场景 4：未审批 L3 → waiting_approval（禁止 completed）
// ============================================================
describe("Phase 3 场景 4：未审批 L3 → waiting_approval", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("ApprovalCheckpoint decision=pending → waiting_approval，即使 criteria 全 passed", async () => {
    const planPayload = buildPlanPayload()
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-004",
      taskId: "task-eval-004",
      auditTraceId: "trace-eval-004",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-004", nodeId: "step-1", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    // L3 未审批
    mockApprovalCheckpointFindFirst.mockResolvedValue({
      decision: "pending",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 未过期
      checkpointId: "acp-l3-eval-004",
    })

    const result = await evaluateDelivery("run-eval-004", "ws-test-phase3")

    // 关键：waiting_approval，禁止 completed
    expect(result.status).toBe("waiting_approval")
    expect(result.summary.approvalStatus).toBe("pending")

    // 不写 delivery.completed
    const completedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_COMPLETED,
    )
    expect(completedCall).toBeUndefined()
  })

  it("审批已 approved → 可 completed", async () => {
    const planPayload = buildPlanPayload()
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-004b",
      taskId: "task-eval-004b",
      auditTraceId: "trace-eval-004b",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-004b", nodeId: "step-1", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue({
      decision: "approved",
      expiresAt: new Date(Date.now() + 60 * 1000),
      checkpointId: "acp-l3-eval-004b",
    })

    const result = await evaluateDelivery("run-eval-004b", "ws-test-phase3")

    expect(result.status).toBe("completed")
    expect(result.summary.approvalStatus).toBe("approved")
  })

  it("审批 rejected → failed", async () => {
    const planPayload = buildPlanPayload()
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-004c",
      taskId: "task-eval-004c",
      auditTraceId: "trace-eval-004c",
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-004c", nodeId: "step-1", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue({
      decision: "rejected",
      expiresAt: new Date(Date.now() + 60 * 1000),
      checkpointId: "acp-l3-eval-004c",
    })

    const result = await evaluateDelivery("run-eval-004c", "ws-test-phase3")

    expect(result.status).toBe("failed")
    expect(result.summary.approvalStatus).toBe("rejected")
  })
})

// ============================================================
// 场景 5：summary 能追溯 taskId/workflowRunId/traceId
// ============================================================
describe("Phase 3 场景 5：summary 追溯 taskId/workflowRunId/traceId", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("DeliverySummary 含 taskId/workflowRunId/traceId/planId/evaluatedAt/evaluatedBy", async () => {
    const planPayload = buildPlanPayload()
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-eval-005",
      taskId: "task-eval-005",
      auditTraceId: "trace-eval-005",
      payload: planPayload,
      version: 1,
    })
    // AuditLog 无 traceId → 回退到 plan.auditTraceId
    mockAuditLogFindFirst.mockResolvedValue(null)
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "step-run-005", nodeId: "step-1", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const result = await evaluateDelivery("run-eval-005", "ws-test-phase3")

    const s = result.summary
    expect(s.taskId).toBe("task-eval-005")
    expect(s.workflowRunId).toBe("run-eval-005")
    expect(s.traceId).toBe("trace-eval-005")
    expect(s.planId).toBe("plan-eval-005")
    expect(s.evaluatedAt).toBeDefined()
    expect(s.evaluatedBy).toBe("test-evaluator@hermesclaw.dev")
    expect(s.goal).toBe("生成 React 组件")
    expect(s.rollbackPlan).toBe("无副作用，无需回滚")
    expect(s.criteriaResults.length).toBeGreaterThan(0)

    // DeliveryRecord 持久化时 summary 含追溯字段
    const createCall = mockDeliveryRecordCreate.mock.calls[0][0] as {
      data: { summary: DeliverySummary; traceId: string; taskId: string; workflowRunId: string }
    }
    expect(createCall.data.summary.taskId).toBe("task-eval-005")
    expect(createCall.data.summary.workflowRunId).toBe("run-eval-005")
    expect(createCall.data.summary.traceId).toBe("trace-eval-005")
    expect(createCall.data.traceId).toBe("trace-eval-005")
    expect(createCall.data.taskId).toBe("task-eval-005")
  })

  it("跨工作空间评估被拒绝", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue(null) // 不存在或跨工作空间

    await expect(
      evaluateDelivery("run-cross-ws", "ws-test-phase3"),
    ).rejects.toThrow("不存在或跨工作空间")
  })
})

// ============================================================
// 场景 6：getDeliveryRecordByWorkflowRun 查询
// ============================================================
describe("Phase 3 场景 6：按 workflowRunId 查询交付记录", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("存在记录 → 返回最新版本", async () => {
    mockDeliveryRecordFindFirst.mockResolvedValue({
      recordId: "drec-query-001",
      status: "completed",
      summary: { finalStatus: "completed", taskId: "task-q", workflowRunId: "run-q", traceId: "trace-q" },
      receiptIntegrity: true,
      approvalStatus: null,
      traceId: "trace-q",
      evaluatedAt: new Date("2026-07-14T00:00:00Z"),
      acceptances: [],
    })

    const result = await getDeliveryRecordByWorkflowRun("run-query-001", "ws-test-phase3")
    expect(result).not.toBeNull()
    expect(result!.recordId).toBe("drec-query-001")
    expect(result!.status).toBe("completed")

    // 验证查询按 version desc
    const findCall = mockDeliveryRecordFindFirst.mock.calls[0][0] as { where: { workflowRunId: string; workspaceId: string }; orderBy: { version: string } }
    expect(findCall.where.workflowRunId).toBe("run-query-001")
    expect(findCall.orderBy.version).toBe("desc")
  })

  it("无记录 → 返回 null", async () => {
    mockDeliveryRecordFindFirst.mockResolvedValue(null)
    const result = await getDeliveryRecordByWorkflowRun("run-empty", "ws-test-phase3")
    expect(result).toBeNull()
  })
})
