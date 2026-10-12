/**
 * Phase 4 单元测试：交付回滚闭环
 *
 * 覆盖场景：
 *   1. resolveRollbackContract：无 plan / 平凡 rollbackPlan / 非平凡 rollbackPlan / 已有 record
 *   2. requestDeliveryRollback：unavailable 抛错 / available 创建 record + 审计 + 关联 task/workflow/traceId
 *   3. executeDeliveryRollback：delivery-manual completed + 证据 / harness-snapshot 无 canary failed / 幂等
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
const mockActorFromSession = vi.fn(async () => "test-rollback@hermesclaw.dev")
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
// Mock：prisma
// ============================================================
const mockRollbackRecordFindFirst = vi.fn()
const mockRollbackRecordCreate = vi.fn()
const mockRollbackRecordUpdate = vi.fn()
const mockDeliveryPlanFindFirst = vi.fn()
const mockDeliveryRecordFindFirst = vi.fn()
const mockDeliveryRecordUpdate = vi.fn()
const mockAuditLogFindFirst = vi.fn()
const mockActionReceiptFindMany = vi.fn()
const mockArtifactFindMany = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    rollbackRecord: {
      findFirst: (args: unknown) => mockRollbackRecordFindFirst(args),
      create: (args: unknown) => mockRollbackRecordCreate(args),
      update: (args: unknown) => mockRollbackRecordUpdate(args),
    },
    deliveryPlan: { findFirst: (args: unknown) => mockDeliveryPlanFindFirst(args) },
    deliveryRecord: {
      findFirst: (args: unknown) => mockDeliveryRecordFindFirst(args),
      update: (args: unknown) => mockDeliveryRecordUpdate(args),
    },
    auditLog: { findFirst: (args: unknown) => mockAuditLogFindFirst(args) },
    actionReceipt: { findMany: (args: unknown) => mockActionReceiptFindMany(args) },
    artifact: { findMany: (args: unknown) => mockArtifactFindMany(args) },
  },
}))

// ============================================================
// 导入被测函数
// ============================================================
import {
  resolveRollbackContract,
  requestDeliveryRollback,
  executeDeliveryRollback,
  getRollbackByWorkflowRun,
} from "@/lib/server/delivery-rollback-service"

// ============================================================
// 辅助
// ============================================================
function buildPlanPayload(rollbackPlan: string): DeliveryPlanPayload {
  return {
    goal: "测试交付",
    scope: "code.modify",
    steps: [{ id: "step-1", label: "执行", actionType: "code.modify", hasExternalSideEffect: false }],
    acceptanceCriteria: ["代码生成成功"],
    risks: [{ description: "常规风险", severity: "low" }],
    automationLevel: "L2",
    rollbackPlan,
  }
}

function setupBaseMocks() {
  mockRollbackRecordFindFirst.mockResolvedValue(null)
  mockDeliveryRecordFindFirst.mockResolvedValue(null)
  mockAuditLogFindFirst.mockResolvedValue({ traceId: "trace-rb-001" })
  mockRollbackRecordCreate.mockImplementation(async (args: { data: { rollbackId: string } }) => ({
    ...args.data,
    requestedAt: new Date(),
    executedAt: null,
    completedAt: null,
    restoredArtifacts: null,
  }))
  mockRollbackRecordUpdate.mockImplementation(async (args: { data: Record<string, unknown>; where: { rollbackId: string } }) => ({
    rollbackId: args.where.rollbackId,
    workflowRunId: "run-rb-001",
    taskId: "task-rb-001",
    planId: "plan-rb-001",
    deliveryRecordId: null,
    rollbackType: "delivery-manual",
    status: args.data.status || "requested",
    rollbackPlan: "回滚计划文本",
    reason: "测试回滚",
    requestedBy: "test-rollback@hermesclaw.dev",
    requestedAt: new Date(),
    executedAt: args.data.executedAt || null,
    completedAt: args.data.completedAt || null,
    errorMessage: args.data.errorMessage || null,
    restoredArtifacts: args.data.restoredArtifacts || null,
    traceId: "trace-rb-001",
    checkpointId: null,
  }))
  mockDeliveryRecordUpdate.mockResolvedValue({})
  mockActionReceiptFindMany.mockResolvedValue([])
  mockArtifactFindMany.mockResolvedValue([])
}

// ============================================================
// 场景 1：resolveRollbackContract
// ============================================================
describe("Phase 4 场景 1：resolveRollbackContract", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("无 DeliveryPlan → unavailable + method=none", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue(null)
    const contract = await resolveRollbackContract("run-none", "ws-test-phase4")
    expect(contract.available).toBe(false)
    expect(contract.method).toBe("none")
    expect(contract.status).toBe("unavailable")
    expect(contract.reason).toContain("无回滚计划")
  })

  it("rollbackPlan='无副作用' → unavailable（禁止伪造可回滚）", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-trivial",
      payload: buildPlanPayload("无副作用，无需回滚"),
    })
    const contract = await resolveRollbackContract("run-trivial", "ws-test-phase4")
    expect(contract.available).toBe(false)
    expect(contract.method).toBe("none")
    expect(contract.status).toBe("unavailable")
  })

  it("rollbackPlan='无需回滚' → unavailable", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-trivial2",
      payload: buildPlanPayload("无需回滚"),
    })
    const contract = await resolveRollbackContract("run-trivial2", "ws-test-phase4")
    expect(contract.available).toBe(false)
    expect(contract.status).toBe("unavailable")
  })

  it("非平凡 rollbackPlan → available + method=delivery-manual", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-real",
      payload: buildPlanPayload("1. 撤销代码修改 2. 通知用户 3. 恢复数据库"),
    })
    const contract = await resolveRollbackContract("run-real", "ws-test-phase4")
    expect(contract.available).toBe(true)
    expect(contract.method).toBe("delivery-manual")
    expect(contract.status).toBe("available")
    expect(contract.rollbackPlan).toContain("撤销代码修改")
  })

  it("已有 RollbackRecord → 返回其状态", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue({
      rollbackId: "droll-existing",
      rollbackType: "delivery-manual",
      status: "completed",
      rollbackPlan: "已完成回滚",
      reason: null,
      checkpointId: null,
      restoredArtifacts: [{ type: "receipt", id: "rcpt-1", description: "已回滚" }],
    })
    mockDeliveryPlanFindFirst.mockResolvedValue(null)
    const contract = await resolveRollbackContract("run-existing", "ws-test-phase4")
    expect(contract.status).toBe("completed")
    expect(contract.rollbackRecordId).toBe("droll-existing")
    expect(contract.evidence.length).toBe(1)
  })
})

// ============================================================
// 场景 2：requestDeliveryRollback
// ============================================================
describe("Phase 4 场景 2：requestDeliveryRollback", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("unavailable → 抛错，禁止伪造回滚", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue(null) // 无 plan
    await expect(
      requestDeliveryRollback({
        workflowRunId: "run-unavail",
        workspaceId: "ws-test-phase4",
        reason: "测试",
      }),
    ).rejects.toThrow("回滚不可用")
  })

  it("available → 创建 RollbackRecord + 写审计 + 关联 task/workflow/traceId", async () => {
    mockDeliveryPlanFindFirst.mockResolvedValue({
      planId: "plan-rb-001",
      taskId: "task-rb-001",
      auditTraceId: "trace-rb-001",
      payload: buildPlanPayload("1. 撤销修改 2. 通知用户"),
    })
    mockDeliveryRecordFindFirst.mockResolvedValue({
      recordId: "drec-rb-001",
      taskId: "task-rb-001",
    })

    const result = await requestDeliveryRollback({
      workflowRunId: "run-rb-001",
      workspaceId: "ws-test-phase4",
      reason: "代码有问题需要回滚",
    })

    // 返回 RollbackRecordView
    expect(result.workflowRunId).toBe("run-rb-001")
    expect(result.status).toBe("requested")
    expect(result.rollbackType).toBe("delivery-manual")

    // 创建 RollbackRecord，关联 task/workflow/traceId
    const createCall = mockRollbackRecordCreate.mock.calls[0][0] as {
      data: { workflowRunId: string; taskId: string; planId: string; traceId: string; deliveryRecordId: string; rollbackType: string; status: string }
    }
    expect(createCall.data.workflowRunId).toBe("run-rb-001")
    expect(createCall.data.taskId).toBe("task-rb-001")
    expect(createCall.data.planId).toBe("plan-rb-001")
    expect(createCall.data.traceId).toBe("trace-rb-001")
    expect(createCall.data.deliveryRecordId).toBe("drec-rb-001")
    expect(createCall.data.rollbackType).toBe("delivery-manual")
    expect(createCall.data.status).toBe("requested")

    // 写 delivery.rollback.requested 审计
    const auditCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_ROLLBACK_REQUESTED,
    )
    expect(auditCall).toBeDefined()
    const auditArgs = auditCall![0] as { workflowRunId: string; traceId: string; contextSnapshot: { taskId: string; planId: string; deliveryRecordId: string } }
    expect(auditArgs.workflowRunId).toBe("run-rb-001")
    expect(auditArgs.traceId).toBe("trace-rb-001")
    expect(auditArgs.contextSnapshot.taskId).toBe("task-rb-001")
    expect(auditArgs.contextSnapshot.planId).toBe("plan-rb-001")
    expect(auditArgs.contextSnapshot.deliveryRecordId).toBe("drec-rb-001")

    // 更新 DeliveryRecord.rollbackStatus
    expect(mockDeliveryRecordUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { recordId: "drec-rb-001" },
        data: { rollbackStatus: "requested" },
      }),
    )
  })
})

// ============================================================
// 场景 3：executeDeliveryRollback
// ============================================================
describe("Phase 4 场景 3：executeDeliveryRollback", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
  })

  it("delivery-manual → in-progress → completed + 证据 + 审计", async () => {
    // 模拟已有 requested 记录
    mockRollbackRecordFindFirst.mockResolvedValue({
      rollbackId: "droll-exec-001",
      workflowRunId: "run-rb-001",
      taskId: "task-rb-001",
      planId: "plan-rb-001",
      deliveryRecordId: "drec-rb-001",
      rollbackType: "delivery-manual",
      status: "requested",
      rollbackPlan: "回滚计划",
      reason: "测试",
      requestedBy: "test-user",
      requestedAt: new Date(),
      traceId: "trace-rb-001",
      checkpointId: null,
    })
    mockActionReceiptFindMany.mockResolvedValue([
      { receiptId: "rcpt-001", connectorId: "email-conn", outcome: "success" },
    ])
    mockArtifactFindMany.mockResolvedValue([
      { id: "art-001", fileName: "output.txt" },
    ])

    const result = await executeDeliveryRollback("droll-exec-001", "ws-test-phase4", "executor@hermesclaw.dev")

    // 最终状态 completed
    expect(result.status).toBe("completed")
    expect(result.completedAt).toBeTruthy()

    // 收集了回滚证据（receipt + artifact）
    expect(result.evidence.length).toBe(2)
    expect(result.evidence.some((e) => e.type === "receipt" && e.id === "rcpt-001")).toBe(true)
    expect(result.evidence.some((e) => e.type === "artifact" && e.id === "art-001")).toBe(true)

    // 写 started + completed 审计
    const startedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_ROLLBACK_STARTED,
    )
    expect(startedCall).toBeDefined()
    const completedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_ROLLBACK_COMPLETED,
    )
    expect(completedCall).toBeDefined()

    // 更新 DeliveryRecord.rollbackStatus = completed
    expect(mockDeliveryRecordUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { rollbackStatus: "completed" },
      }),
    )
  })

  it("harness-snapshot 无 canary → failed + 写 failed 审计", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue({
      rollbackId: "droll-harness-001",
      workflowRunId: "run-rb-001",
      taskId: "task-rb-001",
      deliveryRecordId: null,
      rollbackType: "harness-snapshot",
      status: "requested",
      rollbackPlan: "harness 回滚",
      reason: "测试",
      requestedBy: "test-user",
      requestedAt: new Date(),
      traceId: "trace-rb-001",
      checkpointId: null,
    })

    const result = await executeDeliveryRollback("droll-harness-001", "ws-test-phase4")

    expect(result.status).toBe("failed")
    expect(result.errorMessage).toContain("canaryId")

    // 写 failed 审计
    const failedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.DELIVERY_ROLLBACK_FAILED,
    )
    expect(failedCall).toBeDefined()
  })

  it("已 completed 的记录 → 幂等返回，不重复执行", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue({
      rollbackId: "droll-done",
      workflowRunId: "run-rb-001",
      taskId: "task-rb-001",
      deliveryRecordId: null,
      rollbackType: "delivery-manual",
      status: "completed",
      rollbackPlan: "已完成",
      reason: "测试",
      requestedBy: "test-user",
      requestedAt: new Date(),
      executedAt: new Date(),
      completedAt: new Date(),
      traceId: "trace-rb-001",
      checkpointId: null,
      restoredArtifacts: [],
    })

    const result = await executeDeliveryRollback("droll-done", "ws-test-phase4")
    expect(result.status).toBe("completed")
    // 不调用 update
    expect(mockRollbackRecordUpdate).not.toHaveBeenCalled()
  })

  it("跨工作空间 → 抛错", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue(null)
    await expect(
      executeDeliveryRollback("droll-cross", "ws-test-phase4"),
    ).rejects.toThrow("不存在或跨工作空间")
  })
})

// ============================================================
// 场景 4：getRollbackByWorkflowRun
// ============================================================
describe("Phase 4 场景 4：getRollbackByWorkflowRun", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("存在记录 → 返回视图", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue({
      rollbackId: "droll-query",
      workflowRunId: "run-query",
      taskId: "task-query",
      planId: "plan-query",
      deliveryRecordId: null,
      rollbackType: "delivery-manual",
      status: "completed",
      rollbackPlan: "已回滚",
      reason: null,
      requestedBy: "user",
      requestedAt: new Date(),
      checkpointId: null,
      executedAt: null,
      completedAt: new Date(),
      errorMessage: null,
      restoredArtifacts: [],
      traceId: "trace-query",
    })

    const result = await getRollbackByWorkflowRun("run-query", "ws-test-phase4")
    expect(result).not.toBeNull()
    expect(result!.rollbackId).toBe("droll-query")
    expect(result!.status).toBe("completed")
  })

  it("无记录 → 返回 null", async () => {
    mockRollbackRecordFindFirst.mockResolvedValue(null)
    const result = await getRollbackByWorkflowRun("run-empty", "ws-test-phase4")
    expect(result).toBeNull()
  })
})
