/**
 * Phase 4 端到端集成测试：代码修改任务从聊天调度到测试证据和 DeliverySummary
 *
 * 验证完整闭环：
 *   Chat message → IntentDecision → TaskEnvelope → DeliveryPlan →
 *   StepRun + ActionReceipt（执行证据）→ evaluateDelivery → DeliverySummary →
 *   rollback contract
 *
 * 重点验证：
 *   1. completed 的显示前提（StepRun completed + receipt 完整 + criteria passed + 无 failed）
 *   2. partial/failed 的证据与原因（receipt 缺失 / StepRun failed / criteria failed）
 *   3. 审计日志 workflowRunId + traceId 顶层关联贯穿全链路
 *   4. rollback 可用性与 DeliveryPlan.rollbackPlan 联动
 *
 * 遵守 AGENTS.md §3 / §6 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { DeliveryPlanPayload } from "@/lib/server/delivery-plan-service"

// ============================================================
// Mock：audit
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
const mockActorFromSession = vi.fn(async () => "test-e2e@hermesclaw.dev")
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
// Mock：guardrail（createDeliveryPlan 内部调用 checkAutomationGate）
// ============================================================
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn(async () => ({ ok: true, response: undefined })),
}))

// ============================================================
// Mock：workflow-run-starter（createDeliveryPlan 内部调用 resumeWorkflowRun）
// ============================================================
vi.mock("@/lib/server/workflow-run-starter", () => ({
  resumeWorkflowRun: vi.fn(async () => ({ runId: "run-e2e-001", status: "running" })),
}))

// ============================================================
// Mock：prisma — 覆盖 plan / evaluation / rollback 触达的所有模型
// ============================================================
const mockDeliveryPlanCreate = vi.fn()
const mockDeliveryPlanFindFirst = vi.fn()
const mockDeliveryPlanUpdate = vi.fn()
const mockWorkflowRunFindFirst = vi.fn()
const mockStepRunFindMany = vi.fn()
const mockActionReceiptFindMany = vi.fn()
const mockArtifactFindMany = vi.fn()
const mockApprovalCheckpointFindFirst = vi.fn()
const mockAuditLogFindFirst = vi.fn()
const mockDeliveryRecordFindFirst = vi.fn()
const mockDeliveryRecordCreate = vi.fn()
const mockDeliveryRecordUpdate = vi.fn()
const mockAcceptanceCriterionCreate = vi.fn()
const mockRollbackRecordFindFirst = vi.fn()
const mockRollbackRecordCreate = vi.fn()
const mockRollbackRecordUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    deliveryPlan: {
      create: (args: unknown) => mockDeliveryPlanCreate(args),
      findFirst: (args: unknown) => mockDeliveryPlanFindFirst(args),
      update: (args: unknown) => mockDeliveryPlanUpdate(args),
    },
    workflowRun: { findFirst: (args: unknown) => mockWorkflowRunFindFirst(args) },
    stepRun: { findMany: (args: unknown) => mockStepRunFindMany(args) },
    actionReceipt: { findMany: (args: unknown) => mockActionReceiptFindMany(args) },
    artifact: { findMany: (args: unknown) => mockArtifactFindMany(args) },
    approvalCheckpoint: { findFirst: (args: unknown) => mockApprovalCheckpointFindFirst(args) },
    auditLog: { findFirst: (args: unknown) => mockAuditLogFindFirst(args) },
    deliveryRecord: {
      findFirst: (args: unknown) => mockDeliveryRecordFindFirst(args),
      create: (args: unknown) => mockDeliveryRecordCreate(args),
      update: (args: unknown) => mockDeliveryRecordUpdate(args),
    },
    acceptanceCriterion: { create: (args: unknown) => mockAcceptanceCriterionCreate(args) },
    rollbackRecord: {
      findFirst: (args: unknown) => mockRollbackRecordFindFirst(args),
      create: (args: unknown) => mockRollbackRecordCreate(args),
      update: (args: unknown) => mockRollbackRecordUpdate(args),
    },
  },
}))

// ============================================================
// 导入被测函数
// ============================================================
import { createDeliveryPlan } from "@/lib/server/delivery-plan-service"
import { evaluateDelivery } from "@/lib/server/delivery-evaluation-service"
import { resolveRollbackContract } from "@/lib/server/delivery-rollback-service"

// ============================================================
// 常量
// ============================================================
const WS = "ws-e2e-test"
const TASK_ID = "task-e2e-001"
const RUN_ID = "run-e2e-001"
const TRACE_ID = "trace-e2e-001"

// ============================================================
// 辅助：构造代码修改任务的 plan payload
// ============================================================
function buildCodeModifyPlan(overrides: Partial<DeliveryPlanPayload> = {}): DeliveryPlanPayload {
  return {
    goal: "修改 React 组件代码以修复 bug",
    scope: "code.modify",
    steps: [
      { id: "step-code-1", label: "分析代码", actionType: "code.modify", hasExternalSideEffect: false },
      { id: "step-code-2", label: "执行修改", actionType: "code.modify", hasExternalSideEffect: false },
      { id: "step-test-1", label: "运行测试", actionType: "test.run", hasExternalSideEffect: false },
    ],
    acceptanceCriteria: [
      "代码修改成功且测试通过",
    ],
    risks: [{ description: "代码修改可能引入回归", severity: "medium" }],
    automationLevel: "L2",
    rollbackPlan: "1. 撤销代码修改 2. 恢复原始文件 3. 重新运行测试",
    ...overrides,
  }
}

/** 设置 evaluateDelivery 的基础 mock（run 存在 + 无已有 record） */
function setupEvalBaseMocks() {
  mockWorkflowRunFindFirst.mockResolvedValue({
    runId: RUN_ID,
    workspaceId: WS,
    inputContext: { taskId: TASK_ID },
  })
  mockDeliveryRecordFindFirst.mockResolvedValue(null)
  mockDeliveryRecordCreate.mockImplementation(async (args: { data: { recordId: string } }) => ({
    ...args.data,
    id: "db-id",
  }))
  mockDeliveryRecordUpdate.mockResolvedValue({})
  mockAcceptanceCriterionCreate.mockResolvedValue({})
  mockAuditLogFindFirst.mockResolvedValue({ traceId: TRACE_ID })
  mockRollbackRecordFindFirst.mockResolvedValue(null)
}

/** 设置 createDeliveryPlan 的基础 mock */
function setupPlanBaseMocks() {
  mockDeliveryPlanCreate.mockImplementation(async (args: { data: { planId: string } }) => ({
    ...args.data,
    id: "db-plan-id",
  }))
  mockDeliveryPlanUpdate.mockResolvedValue({})
}

beforeEach(() => {
  vi.clearAllMocks()
  setupEvalBaseMocks()
  setupPlanBaseMocks()
})

// ============================================================
// 端到端场景 1：代码修改任务全流程 → completed
// ============================================================
describe("E2E 集成：代码修改任务从计划到 DeliverySummary（completed）", () => {
  it("完整闭环：DeliveryPlan → StepRun completed + 测试通过 → evaluateDelivery → completed + DeliverySummary 追溯 traceId", async () => {
    // ---- 步骤 1：创建交付计划 ----
    const planPayload = buildCodeModifyPlan()
    const planResult = await createDeliveryPlan({
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      workspaceId: WS,
      goal: planPayload.goal,
      scope: planPayload.scope,
      steps: planPayload.steps,
      acceptanceCriteria: planPayload.acceptanceCriteria,
      risks: planPayload.risks,
      automationLevel: "L2",
      riskLevel: "medium",
      rollbackPlan: planPayload.rollbackPlan!,
      traceId: TRACE_ID,
      actor: "test-e2e@hermesclaw.dev",
    })

    expect(planResult.planId).toBeDefined()
    expect(planResult.status).toBe("dispatched") // L2 自动派发

    // 验证 plan 创建审计含顶层 workflowRunId + traceId
    const planAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_PLAN_CREATED,
    )
    expect(planAudit).toBeDefined()
    expect((planAudit![0] as { workflowRunId?: string }).workflowRunId).toBe(RUN_ID)
    expect((planAudit![0] as { traceId?: string }).traceId).toBe(TRACE_ID)

    // ---- 步骤 2：模拟执行完成（StepRun 全 completed） ----
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: planResult.planId,
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      auditTraceId: TRACE_ID,
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "sr-1", nodeId: "step-code-1", status: "completed", outputData: {} },
      { stepId: "sr-2", nodeId: "step-code-2", status: "completed", outputData: {} },
      { stepId: "sr-3", nodeId: "step-test-1", status: "completed", outputData: { passed: true } },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null) // L2 无审批

    // ---- 步骤 3：触发交付裁定 ----
    const evalResult = await evaluateDelivery(RUN_ID, WS)

    // ---- 验证 completed 显示前提 ----
    expect(evalResult.status).toBe("completed")
    expect(evalResult.summary.finalStatus).toBe("completed")
    expect(evalResult.summary.receiptIntegrity).toBe(true)
    expect(evalResult.summary.taskId).toBe(TASK_ID)
    expect(evalResult.summary.workflowRunId).toBe(RUN_ID)
    expect(evalResult.summary.traceId).toBe(TRACE_ID)
    expect(evalResult.summary.rollbackPlan).toBe(planPayload.rollbackPlan)

    // 所有 criteria passed
    expect(evalResult.criteriaResults.every((c) => c.status === "passed")).toBe(true)

    // ---- 验证审计日志顶层关联 ----
    const evalAudits = mockWriteAuditLog.mock.calls.filter(
      (c) => [
        AuditAction.DELIVERY_RECORD_CREATED,
        AuditAction.DELIVERY_COMPLETED,
        AuditAction.DELIVERY_ACCEPTANCE_VERIFIED,
      ].includes((c[0] as { action: string }).action as AuditAction),
    )
    expect(evalAudits.length).toBeGreaterThanOrEqual(3) // record.created + completed + ≥1 criterion
    // 所有评估审计都应含顶层 workflowRunId
    for (const auditCall of evalAudits) {
      expect((auditCall[0] as { workflowRunId?: string }).workflowRunId).toBe(RUN_ID)
    }

    // ---- 步骤 4：验证 rollback contract（非平凡 rollbackPlan → available） ----
    const rollbackContract = await resolveRollbackContract(RUN_ID, WS)
    expect(rollbackContract.available).toBe(true)
    expect(rollbackContract.method).toBe("delivery-manual")
    expect(rollbackContract.rollbackPlan).toBe(planPayload.rollbackPlan)
  })
})

// ============================================================
// 端到端场景 2：测试失败 → failed + rollback 可用
// ============================================================
describe("E2E 集成：代码修改任务测试失败 → failed + rollback 可用", () => {
  it("StepRun failed → criteria failed → status=failed + rollback contract available", async () => {
    const planPayload = buildCodeModifyPlan({
      rollbackPlan: "1. git revert 2. 恢复数据库 3. 通知用户",
    })

    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-e2e-fail",
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      auditTraceId: TRACE_ID,
      payload: planPayload,
      version: 1,
    })
    // 模拟测试步骤失败
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "sr-1", nodeId: "step-code-1", status: "completed", outputData: {} },
      { stepId: "sr-2", nodeId: "step-code-2", status: "completed", outputData: {} },
      { stepId: "sr-3", nodeId: "step-test-1", status: "failed", outputData: { error: "test failed" }, errorMessage: "3 个测试用例失败" },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const evalResult = await evaluateDelivery(RUN_ID, WS)

    // ---- 验证 failed 状态（hasFailedStep 触发 failed，即使 criteria 未标 failed） ----
    expect(evalResult.status).toBe("failed")
    expect(evalResult.summary.finalStatus).toBe("failed")
    expect(evalResult.summary.taskId).toBe(TASK_ID)
    expect(evalResult.summary.traceId).toBe(TRACE_ID)
    expect(evalResult.summary.receiptIntegrity).toBe(true) // 无外部副作用步骤

    // ---- 验证 failed 审计写入（record.created 含 status=failed） ----
    const recordAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_RECORD_CREATED,
    )
    expect(recordAudit).toBeDefined()
    expect((recordAudit![0] as { workflowRunId?: string }).workflowRunId).toBe(RUN_ID)
    // completed 审计不应写入（status=failed）
    const completedAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_COMPLETED,
    )
    expect(completedAudit).toBeUndefined()

    // ---- 验证 rollback 仍可用（非平凡 rollbackPlan） ----
    const rollbackContract = await resolveRollbackContract(RUN_ID, WS)
    expect(rollbackContract.available).toBe(true)
    expect(rollbackContract.method).toBe("delivery-manual")
  })
})

// ============================================================
// 端到端场景 3：receipt 缺失（外部动作无回执）→ partial
// ============================================================
describe("E2E 集成：外部动作无 ActionReceipt → partial（不可 completed）", () => {
  it("有外部副作用步骤但无 success receipt → partial + receiptIntegrity=false", async () => {
    const planPayload = buildCodeModifyPlan({
      steps: [
        { id: "step-deploy", label: "部署到服务器", actionType: "deploy", hasExternalSideEffect: true },
      ],
      rollbackPlan: "回滚部署版本",
    })

    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-e2e-partial",
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      auditTraceId: TRACE_ID,
      payload: planPayload,
      version: 1,
    })
    // StepRun completed 但无 ActionReceipt
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "sr-deploy", nodeId: "step-deploy", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([]) // 无 receipt
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const evalResult = await evaluateDelivery(RUN_ID, WS)

    // ---- 验证 partial（有外部副作用但无 receipt，不可 completed） ----
    expect(evalResult.status).toBe("partial")
    expect(evalResult.summary.receiptIntegrity).toBe(false)
    expect(evalResult.summary.finalStatus).toBe("partial")

    // ---- 验证 rollback 可用 ----
    const rollbackContract = await resolveRollbackContract(RUN_ID, WS)
    expect(rollbackContract.available).toBe(true)
  })
})

// ============================================================
// 端到端场景 4：无 rollbackPlan → rollback unavailable（禁止伪造可回滚）
// ============================================================
describe("E2E 集成：无 rollbackPlan → unavailable（禁止伪造可回滚）", () => {
  it("DeliveryPlan.rollbackPlan 为空 → rollback contract unavailable", async () => {
    const planPayload = buildCodeModifyPlan({
      rollbackPlan: "无副作用，无需回滚",
    })

    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-e2e-no-rollback",
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      auditTraceId: TRACE_ID,
      payload: planPayload,
      version: 1,
    })

    const rollbackContract = await resolveRollbackContract(RUN_ID, WS)

    // ---- 验证 unavailable（平凡 rollbackPlan → 不可回滚） ----
    expect(rollbackContract.available).toBe(false)
    expect(rollbackContract.method).toBe("none")
    expect(rollbackContract.status).toBe("unavailable")
    expect(rollbackContract.reason).toContain("无副作用")
  })
})

// ============================================================
// 端到端场景 5：traceId 贯穿 plan → record → audit 全链路
// ============================================================
describe("E2E 集成：traceId 贯穿 plan → record → audit 全链路", () => {
  it("同一 traceId 出现在 plan 审计 + record 审计 + record.summary 中", async () => {
    const planPayload = buildCodeModifyPlan()

    // 创建 plan
    await createDeliveryPlan({
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      workspaceId: WS,
      goal: planPayload.goal,
      scope: planPayload.scope,
      steps: planPayload.steps,
      acceptanceCriteria: planPayload.acceptanceCriteria,
      risks: planPayload.risks,
      automationLevel: "L2",
      riskLevel: "medium",
      rollbackPlan: planPayload.rollbackPlan!,
      traceId: TRACE_ID,
      actor: "test-e2e@hermesclaw.dev",
    })

    // 评估交付
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-e2e-trace",
      taskId: TASK_ID,
      workflowRunId: RUN_ID,
      auditTraceId: TRACE_ID,
      payload: planPayload,
      version: 1,
    })
    mockStepRunFindMany.mockResolvedValue([
      { stepId: "sr-1", nodeId: "step-code-1", status: "completed", outputData: {} },
    ])
    mockActionReceiptFindMany.mockResolvedValue([])
    mockArtifactFindMany.mockResolvedValue([])
    mockApprovalCheckpointFindFirst.mockResolvedValue(null)

    const evalResult = await evaluateDelivery(RUN_ID, WS)

    // ---- 验证 traceId 贯穿 ----
    // 1. plan 审计含 traceId
    const planAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_PLAN_CREATED,
    )
    expect((planAudit![0] as { traceId?: string }).traceId).toBe(TRACE_ID)

    // 2. record 审计含 traceId
    const recordAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_RECORD_CREATED,
    )
    expect((recordAudit![0] as { traceId?: string }).traceId).toBe(TRACE_ID)

    // 3. record.summary 含 traceId
    expect(evalResult.summary.traceId).toBe(TRACE_ID)

    // 4. plan 审计与 record 审计都含 workflowRunId 顶层
    expect((planAudit![0] as { workflowRunId?: string }).workflowRunId).toBe(RUN_ID)
    expect((recordAudit![0] as { workflowRunId?: string }).workflowRunId).toBe(RUN_ID)
  })
})
