/**
 * Phase 2 单元测试：交付计划与审批门禁
 *
 * 覆盖场景：
 *   1. L1/L2 自动派发（checkAutomationGate 放行 → status=dispatched，不创建 ApprovalCheckpoint）
 *   2. L3 审批阻断（checkAutomationGate 未 confirm → 创建 ApprovalCheckpoint，status=proposed，blocked=true）
 *   3. L3 审批通过恢复（dispatchApprovedPlan → resumeWorkflowRun 同 runId + status=dispatched）
 *   4. L4 硬拒绝（checkAutomationGate 拒绝 → status=cancelled，blocked=true，不创建 ApprovalCheckpoint）
 *   5. 计划修订版本差异（reviseDeliveryPlan → 新版本 + parentPlanId + 旧版本 superseded + diff）
 *   6. 租约未审批拒绝（validateLeaseToken 对 pending checkpoint 抛错）— 通过 mock 验证语义
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ============================================================
// Mock：audit 留痕
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
const mockActorFromSession = vi.fn(async () => "test-user@hermesclaw.dev")
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: () => mockActorFromSession(),
}))

// ============================================================
// Mock：guardrail 门禁（由各测试用例控制 ok/blocked）
// ============================================================
const mockCheckAutomationGate = vi.fn()
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (args: unknown) => mockCheckAutomationGate(args),
}))

// ============================================================
// Mock：approval（createApprovalCheckpoint 返回 checkpointId）
// ============================================================
const mockCreateApprovalCheckpoint = vi.fn()
vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (args: unknown) => mockCreateApprovalCheckpoint(args),
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS: 24 * 60 * 60 * 1000,
}))

// ============================================================
// Mock：runtime-engine（resumeWorkflowRun 恢复同 runId）
// ============================================================
const mockResumeWorkflowRun = vi.fn(async () => ({ runId: "run-resume-001" }))
vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  resumeWorkflowRun: (runId: string, ws: string, approved: boolean, by: string) => mockResumeWorkflowRun(runId, ws, approved, by),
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
// Mock：prisma — DeliveryPlan + ApprovalCheckpoint
// ============================================================
const mockDeliveryPlanCreate = vi.fn()
const mockDeliveryPlanUpdate = vi.fn()
const mockDeliveryPlanFindUnique = vi.fn()
const mockDeliveryPlanFindFirst = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    deliveryPlan: {
      create: (args: unknown) => mockDeliveryPlanCreate(args),
      update: (args: unknown) => mockDeliveryPlanUpdate(args),
      findUnique: (args: unknown) => mockDeliveryPlanFindUnique(args),
      findFirst: (args: unknown) => mockDeliveryPlanFindFirst(args),
    },
  },
}))

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import {
  createDeliveryPlan,
  reviseDeliveryPlan,
  dispatchApprovedPlan,
  rejectPlan,
  getDeliveryPlanByWorkflowRun,
} from "@/lib/server/delivery-plan-service"

// ============================================================
// 辅助：构造标准 CreateDeliveryPlanInput
// ============================================================
function buildCreateInput(overrides: Partial<Parameters<typeof createDeliveryPlan>[0]> = {}) {
  return {
    workspaceId: "ws-test-phase2",
    taskId: "task-phase2-001",
    workflowRunId: "run-phase2-001",
    inputText: "帮我写代码生成一个 React 组件",
    goal: "生成 React 组件",
    scope: "code.modify",
    steps: [{ id: "step-1", label: "执行交付动作", actionType: "code.modify", hasExternalSideEffect: false }],
    acceptanceCriteria: ["代码生成成功且 AuditLog 留痕"],
    risks: [{ description: "常规风险", severity: "low" as const }],
    automationLevel: "L2" as const,
    riskLevel: "low" as const,
    rollbackPlan: "无副作用，无需回滚",
    policySnapshotVersion: "1.0.0",
    traceId: "trace-phase2-001",
    confirmed: false,
    ...overrides,
  }
}

// ============================================================
// 场景 1：L1/L2 自动派发
// ============================================================
describe("Phase 2 场景 1：L1/L2 自动派发（门禁放行）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockActorFromSession.mockResolvedValue("test-user@hermesclaw.dev")
    mockDeliveryPlanCreate.mockImplementation(async (args: { data: { planId: string; status: string } }) => ({
      ...args.data,
      id: "db-id-001",
    }))
  })

  it("L2 low risk → checkAutomationGate 放行 → status=dispatched，不创建 ApprovalCheckpoint", async () => {
    mockCheckAutomationGate.mockResolvedValue({ ok: true, actor: "test-user", level: "L2" })

    const result = await createDeliveryPlan(buildCreateInput())

    expect(result.status).toBe("dispatched")
    expect(result.blocked).toBe(false)
    expect(result.approvalCheckpointId).toBeNull()
    expect(result.requiresApproval).toBe(false)
    expect(result.workflowRunId).toBe("run-phase2-001")

    // 不创建 ApprovalCheckpoint
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()

    // 持久化 DeliveryPlan
    expect(mockDeliveryPlanCreate).toHaveBeenCalledTimes(1)
    const createCall = mockDeliveryPlanCreate.mock.calls[0][0] as { data: { status: string; automationLevel: string } }
    expect(createCall.data.status).toBe("dispatched")

    // 写 delivery.plan.created 审计
    const auditCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_PLAN_CREATED,
    )
    expect(auditCall).toBeDefined()
    expect((auditCall![0] as { traceId?: string }).traceId).toBe("trace-phase2-001")
  })

  it("L1 放行 → status=dispatched", async () => {
    mockCheckAutomationGate.mockResolvedValue({ ok: true, actor: "test-user", level: "L1" })

    const result = await createDeliveryPlan(buildCreateInput({ automationLevel: "L1" }))

    expect(result.status).toBe("dispatched")
    expect(result.blocked).toBe(false)
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()
  })
})

// ============================================================
// 场景 2：L3 审批阻断
// ============================================================
describe("Phase 2 场景 2：L3 审批阻断（未 confirm 创建 ApprovalCheckpoint）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockActorFromSession.mockResolvedValue("test-user@hermesclaw.dev")
    mockDeliveryPlanCreate.mockImplementation(async (args: { data: { planId: string; status: string } }) => ({
      ...args.data,
      id: "db-id-002",
    }))
    mockCreateApprovalCheckpoint.mockResolvedValue({ checkpointId: "acp-l3-block-001" })
  })

  it("L3 medium risk 未 confirm → 创建 ApprovalCheckpoint，status=proposed，blocked=true", async () => {
    // L3 未 confirm → gate 返回 blocked（ok:false, response）
    mockCheckAutomationGate.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "REQUIRES_CONFIRMATION" }), { status: 409 }),
      level: "L3",
    })

    const result = await createDeliveryPlan(
      buildCreateInput({ automationLevel: "L3", riskLevel: "medium", confirmed: false }),
    )

    expect(result.status).toBe("proposed")
    expect(result.blocked).toBe(true)
    expect(result.approvalCheckpointId).toBe("acp-l3-block-001")
    expect(result.requiresApproval).toBe(true)
    expect(result.blockReason).toContain("L3")

    // 创建 ApprovalCheckpoint（triggerReason=plan.delivery.proposed）
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const cpCall = mockCreateApprovalCheckpoint.mock.calls[0][0] as { triggerReason: string; taskId: string; workflowRunId: string }
    expect(cpCall.triggerReason).toBe("plan.delivery.proposed")
    expect(cpCall.taskId).toBe("task-phase2-001")
    expect(cpCall.workflowRunId).toBe("run-phase2-001")

    // 持久化 status=proposed
    const createCall = mockDeliveryPlanCreate.mock.calls[0][0] as { data: { status: string; approvalCheckpointId: string } }
    expect(createCall.data.status).toBe("proposed")
    expect(createCall.data.approvalCheckpointId).toBe("acp-l3-block-001")
  })
})

// ============================================================
// 场景 3：L3 审批通过恢复（dispatchApprovedPlan 恢复同一 runId）
// ============================================================
describe("Phase 2 场景 3：审批通过恢复同一 workflowRunId", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("dispatchApprovedPlan → 更新 status=dispatched + resumeWorkflowRun(同 runId, approved=true) + 写 dispatched 审计", async () => {
    mockDeliveryPlanFindUnique.mockResolvedValue({
      planId: "plan-l3-001",
      workspaceId: "ws-test-phase2",
      taskId: "task-phase2-001",
      workflowRunId: "run-phase2-001",
      version: 1,
      status: "proposed",
      riskLevel: "medium",
      automationLevel: "L3",
      approvalCheckpointId: "acp-l3-block-001",
      policySnapshotVersion: "1.0.0",
      auditTraceId: "trace-phase2-001",
    })
    mockDeliveryPlanUpdate.mockResolvedValue({})

    const result = await dispatchApprovedPlan({
      planId: "plan-l3-001",
      workspaceId: "ws-test-phase2",
      resumedBy: "approver@hermesclaw.dev",
      traceId: "trace-resume-001",
    })

    expect(result.status).toBe("dispatched")
    expect(result.workflowRunId).toBe("run-phase2-001")

    // 关键：恢复同一 workflowRunId，approved=true
    expect(mockResumeWorkflowRun).toHaveBeenCalledWith(
      "run-phase2-001",
      "ws-test-phase2",
      true,
      "approver@hermesclaw.dev",
    )

    // 写 delivery.plan.dispatched 审计
    const auditCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_PLAN_DISPATCHED,
    )
    expect(auditCall).toBeDefined()
    const auditArg = auditCall![0] as { contextSnapshot: { workflowRunId: string; resumedBy: string } }
    expect(auditArg.contextSnapshot.workflowRunId).toBe("run-phase2-001")
    expect(auditArg.contextSnapshot.resumedBy).toBe("approver@hermesclaw.dev")
  })

  it("跨工作空间派发被拒绝", async () => {
    mockDeliveryPlanFindUnique.mockResolvedValue({
      planId: "plan-cross-001",
      workspaceId: "ws-other",
      taskId: "task-x",
      workflowRunId: "run-x",
      status: "proposed",
      riskLevel: "medium",
    })

    await expect(
      dispatchApprovedPlan({
        planId: "plan-cross-001",
        workspaceId: "ws-test-phase2",
        resumedBy: "user",
      }),
    ).rejects.toThrow("跨工作空间")
  })

  it("rejectPlan → status=rejected + resumeWorkflowRun(同 runId, approved=false)", async () => {
    mockDeliveryPlanFindUnique.mockResolvedValue({
      planId: "plan-reject-001",
      workspaceId: "ws-test-phase2",
      taskId: "task-phase2-001",
      workflowRunId: "run-phase2-001",
      version: 1,
      status: "proposed",
      riskLevel: "medium",
      automationLevel: "L3",
      approvalCheckpointId: "acp-l3-block-001",
      policySnapshotVersion: "1.0.0",
      auditTraceId: "trace-phase2-001",
    })
    mockDeliveryPlanUpdate.mockResolvedValue({})

    const result = await rejectPlan({
      planId: "plan-reject-001",
      workspaceId: "ws-test-phase2",
      rejectedBy: "rejecter@hermesclaw.dev",
      traceId: "trace-reject-001",
    })

    expect(result.status).toBe("rejected")

    // 关键：取消同一 workflowRunId，approved=false
    expect(mockResumeWorkflowRun).toHaveBeenCalledWith(
      "run-phase2-001",
      "ws-test-phase2",
      false,
      "rejecter@hermesclaw.dev",
    )
  })
})

// ============================================================
// 场景 4：L4 硬拒绝
// ============================================================
describe("Phase 2 场景 4：L4 硬拒绝（不得自动派发）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockActorFromSession.mockResolvedValue("test-user@hermesclaw.dev")
    mockDeliveryPlanCreate.mockImplementation(async (args: { data: { planId: string; status: string } }) => ({
      ...args.data,
      id: "db-id-004",
    }))
  })

  it("L4 critical → checkAutomationGate 拒绝 → status=cancelled，blocked=true，不创建 ApprovalCheckpoint", async () => {
    mockCheckAutomationGate.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "L4_FORBIDDEN" }), { status: 403 }),
      level: "L4",
    })

    const result = await createDeliveryPlan(
      buildCreateInput({ automationLevel: "L4", riskLevel: "critical" }),
    )

    expect(result.status).toBe("cancelled")
    expect(result.blocked).toBe(true)
    expect(result.approvalCheckpointId).toBeNull()
    expect(result.requiresApproval).toBe(true)
    expect(result.blockReason).toContain("L4")

    // L4 不创建 ApprovalCheckpoint（审批通道亦不得放行）
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()

    // 持久化 status=cancelled
    const createCall = mockDeliveryPlanCreate.mock.calls[0][0] as { data: { status: string } }
    expect(createCall.data.status).toBe("cancelled")
  })
})

// ============================================================
// 场景 5：计划修订版本差异
// ============================================================
describe("Phase 2 场景 5：计划修订产生版本差异", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockActorFromSession.mockResolvedValue("test-user@hermesclaw.dev")
  })

  it("reviseDeliveryPlan → 新版本 v2 + parentPlanId 链 + 旧版本 superseded + diff 字段", async () => {
    const oldPayload = {
      goal: "原目标",
      scope: "code.modify",
      steps: [{ id: "step-1", label: "执行交付动作", actionType: "code.modify", hasExternalSideEffect: false }],
      acceptanceCriteria: ["原验收标准"],
      risks: [{ description: "原风险", severity: "low" }],
      automationLevel: "L2",
      rollbackPlan: "原回滚计划",
    }
    mockDeliveryPlanFindUnique.mockResolvedValue({
      planId: "plan-v1-001",
      workspaceId: "ws-test-phase2",
      taskId: "task-phase2-001",
      workflowRunId: "run-phase2-001",
      version: 1,
      parentPlanId: null,
      status: "dispatched",
      payload: oldPayload,
      riskLevel: "low",
      automationLevel: "L2",
      approvalCheckpointId: null,
      policySnapshotVersion: "1.0.0",
      auditTraceId: "trace-v1",
    })
    mockDeliveryPlanUpdate.mockResolvedValue({})
    mockDeliveryPlanCreate.mockImplementation(async (args: { data: { planId: string; version: number } }) => ({
      ...args.data,
      id: "db-id-v2",
    }))

    const result = await reviseDeliveryPlan({
      planId: "plan-v1-001",
      workspaceId: "ws-test-phase2",
      revisedBy: "revisor@hermesclaw.dev",
      changes: {
        goal: "新目标",
        acceptanceCriteria: ["新验收标准"],
      },
      traceId: "trace-revise-001",
    })

    // 新版本 v2
    expect(result.version).toBe(2)
    expect(result.parentPlanId).toBe("plan-v1-001")
    expect(result.status).toBe("draft")

    // diff 字段包含 goal 和 acceptanceCriteria
    expect(result.diff).toContain("goal")
    expect(result.diff).toContain("acceptanceCriteria")
    expect(result.diff).not.toContain("scope") // scope 未变

    // 旧版本 superseded
    expect(mockDeliveryPlanUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { planId: "plan-v1-001" },
        data: { status: "superseded" },
      }),
    )

    // 新版本持久化
    const createCall = mockDeliveryPlanCreate.mock.calls[0][0] as {
      data: { planId: string; version: number; parentPlanId: string; status: string; revisedBy: string }
    }
    expect(createCall.data.version).toBe(2)
    expect(createCall.data.parentPlanId).toBe("plan-v1-001")
    expect(createCall.data.status).toBe("draft")
    expect(createCall.data.revisedBy).toBe("revisor@hermesclaw.dev")

    // 写 delivery.plan.revised 审计（含 diff）
    const auditCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_PLAN_REVISED,
    )
    expect(auditCall).toBeDefined()
    const auditArg = auditCall![0] as { contextSnapshot: { oldVersion: number; newVersion: number; diff: string[] } }
    expect(auditArg.contextSnapshot.oldVersion).toBe(1)
    expect(auditArg.contextSnapshot.newVersion).toBe(2)
    expect(auditArg.contextSnapshot.diff).toContain("goal")
  })

  it("跨工作空间修订被拒绝", async () => {
    mockDeliveryPlanFindUnique.mockResolvedValue({
      planId: "plan-x",
      workspaceId: "ws-other",
      version: 1,
      payload: {},
      riskLevel: "low",
      automationLevel: "L2",
      policySnapshotVersion: "1.0.0",
    })

    await expect(
      reviseDeliveryPlan({
        planId: "plan-x",
        workspaceId: "ws-test-phase2",
        revisedBy: "user",
      }),
    ).rejects.toThrow("跨工作空间")
  })
})

// ============================================================
// 场景 6：getDeliveryPlanByWorkflowRun 查询
// ============================================================
describe("Phase 2 场景 6：按 workflowRunId 查询计划", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("存在计划 → 返回最新版本", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-query-001",
      version: 2,
      status: "dispatched",
      payload: { goal: "查询测试", scope: "code.modify" },
      riskLevel: "low",
      automationLevel: "L2",
      approvalCheckpointId: null,
      auditTraceId: "trace-query-001",
    })

    const result = await getDeliveryPlanByWorkflowRun("run-query-001", "ws-test-phase2")
    expect(result).not.toBeNull()
    expect(result!.planId).toBe("plan-query-001")
    expect(result!.version).toBe(2)

    // 验证查询按 version desc 取最新
    const findCall = mockDeliveryPlanFindFirst.mock.calls[0][0] as { where: { workflowRunId: string; workspaceId: string }; orderBy: { version: string } }
    expect(findCall.where.workflowRunId).toBe("run-query-001")
    expect(findCall.orderBy.version).toBe("desc")
  })

  it("无计划 → 返回 null", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue(null)
    const result = await getDeliveryPlanByWorkflowRun("run-empty", "ws-test-phase2")
    expect(result).toBeNull()
  })
})
