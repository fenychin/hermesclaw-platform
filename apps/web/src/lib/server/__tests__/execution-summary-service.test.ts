/**
 * Execution Summary Service 单元测试
 *
 * 测试域：
 *   1. 完整 event+receipt 生成 completed summary
 *   2. 缺 receipt 时为 partial
 *   3. 部分失败生成 partial
 *   4. 关键失败生成 failed（不可逆步骤失败）
 *   5. cancelled 事件生成 cancelled summary
 *   6. summary 回投 Answer execution projection
 *   7. 所有写操作有 AuditLog（action=EXECUTION_SUMMARY_CREATED）
 *   8. receipt 缺失时不生成 completed（关键约束）
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock：audit 留痕
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
}))

// ============================================================
// Mock：logger
// ============================================================
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ============================================================
// Mock：prisma — ExecutionSummary / Event / Receipt / Proposal / WorkflowRun / EvidenceLink
// ============================================================
const mockExecutionSummaryFindFirst = vi.fn()
const mockExecutionEventFindMany = vi.fn()
const mockActionReceiptFindMany = vi.fn()
const mockExecutionProposalFindUnique = vi.fn()
const mockExecutionProposalUpdate = vi.fn()
const mockWorkflowRunUpdateMany = vi.fn()
const mockExecutionProposalEvidenceLinkCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    executionSummary: {
      findFirst: (args: unknown) => mockExecutionSummaryFindFirst(args),
    },
    executionEvent: {
      findMany: (args: unknown) => mockExecutionEventFindMany(args),
    },
    actionReceipt: {
      findMany: (args: unknown) => mockActionReceiptFindMany(args),
    },
    executionProposal: {
      findUnique: (args: unknown) => mockExecutionProposalFindUnique(args),
      update: (args: unknown) => mockExecutionProposalUpdate(args),
    },
    workflowRun: {
      updateMany: (args: unknown) => mockWorkflowRunUpdateMany(args),
    },
    executionProposalEvidenceLink: {
      create: (args: unknown) => mockExecutionProposalEvidenceLinkCreate(args),
    },
  },
}))

// ============================================================
// Mock：execution-summary-store（storeExecutionSummary / computeAggregates）
// ============================================================
const mockStoreExecutionSummary = vi.fn()
const mockComputeAggregates = vi.fn()
vi.mock("@/lib/server/execution-summary-store", () => ({
  storeExecutionSummary: (args: unknown) => mockStoreExecutionSummary(args),
  computeExecutionSummaryAggregates: (wsId: string, runId: string) =>
    mockComputeAggregates(wsId, runId),
}))

// ============================================================
// Mock：answer-execution-projection-service
// ============================================================
const mockUpdateAnswerProjection = vi.fn()
vi.mock("@/lib/server/answer-execution-projection-service", () => ({
  updateAnswerExecutionProjection: (args: unknown) =>
    mockUpdateAnswerProjection(args),
}))

// ============================================================
// Mock：receipt-store（findMissingReceipts）
// ============================================================
const mockFindMissingReceipts = vi.fn(async () => [])
vi.mock("@/lib/server/receipt-store", () => ({
  findMissingReceipts: (
    wsId: string,
    runId: string,
    ids: string[],
  ) => mockFindMissingReceipts(wsId, runId, ids),
}))

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import { generateExecutionSummary } from "@/lib/server/execution-summary-service"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ============================================================
// 辅助：构造合法 ExecutionEvent DB 记录
// ============================================================
function makeEventDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    eventType: "run.started",
    status: "started",
    timestamp: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

// ============================================================
// 辅助：构造合法 ActionReceipt DB 记录
// ============================================================
function makeReceiptDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    outcome: "success",
    connectorId: "cap-send-email",
    failureReason: null,
    errorCode: null,
    executedAt: new Date("2026-01-01T00:00:30Z"),
    ...overrides,
  }
}

// ============================================================
// 辅助：构造合法 ExecutionProposal DB 记录
// ============================================================
function makeProposalDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    steps: [
      {
        stepId: "step-1",
        capabilityKey: "cap-send-email",
        capabilityType: "connector",
        isExternalAction: true,
        isIrreversible: false,
        riskLevel: "medium",
        compensationStrategy: "manual",
      },
    ],
    answerId: "ans-test-001",
    auditTraceId: "trace-test-001",
    dispatchedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

// ============================================================
// 辅助：构造 generateExecutionSummary 输入
// ============================================================
function buildSummaryInput(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: "ws-test",
    workflowRunId: "run-test-001",
    taskId: "task-test-001",
    proposalId: "prop-test-001",
    traceId: "trace-test-001",
    ...overrides,
  }
}

// ============================================================
// beforeEach：重置所有 mock + 设置默认值
// ============================================================
beforeEach(() => {
  vi.clearAllMocks()

  // 默认：无已存在的 summary（非幂等命中）
  mockExecutionSummaryFindFirst.mockResolvedValue(null)
  // 默认：events 包含 run.started + run.completed
  mockExecutionEventFindMany.mockResolvedValue([
    makeEventDbRecord({
      eventType: "run.started",
      status: "started",
      timestamp: new Date("2026-01-01T00:00:00Z"),
    }),
    makeEventDbRecord({
      eventType: "run.completed",
      status: "completed",
      timestamp: new Date("2026-01-01T00:01:00Z"),
    }),
  ])
  // 默认：receipts 包含一条 success
  mockActionReceiptFindMany.mockResolvedValue([
    makeReceiptDbRecord({
      outcome: "success",
      connectorId: "cap-send-email",
    }),
  ])
  // 默认：proposal 存在
  mockExecutionProposalFindUnique.mockResolvedValue(makeProposalDbRecord())
  // 默认：update / updateMany / create 成功
  mockExecutionProposalUpdate.mockResolvedValue({})
  mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 })
  mockExecutionProposalEvidenceLinkCreate.mockResolvedValue({})
  // 默认：aggregates 返回
  mockComputeAggregates.mockResolvedValue({
    eventCount: 2,
    receiptHashes: ["hash-abc123"],
  })
  // 默认：storeExecutionSummary 成功
  mockStoreExecutionSummary.mockResolvedValue(undefined)
  // 默认：无缺失 receipt
  mockFindMissingReceipts.mockResolvedValue([])
  // 默认：投影更新成功
  mockUpdateAnswerProjection.mockResolvedValue(undefined)
})

// ============================================================
// generateExecutionSummary 测试
// ============================================================
describe("generateExecutionSummary", () => {
  // 1. 完整 event+receipt 生成 completed summary
  it("完整 event+receipt 生成 completed summary（全部步骤成功，receipt 完整）", async () => {
    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    expect(result.summary!.finalStatus).toBe("completed")

    // 验证 storeExecutionSummary 被调用
    expect(mockStoreExecutionSummary).toHaveBeenCalledTimes(1)
    const storeCall = mockStoreExecutionSummary.mock.calls[0][0] as {
      finalStatus: string
      workspaceId: string
    }
    expect(storeCall.finalStatus).toBe("completed")
    expect(storeCall.workspaceId).toBe("ws-test")
  })

  // 2. 缺 receipt 时为 partial（外部动作缺少 receipt）
  it("缺 receipt 时为 partial（外部动作缺少 receipt）", async () => {
    // findMissingReceipts 返回缺失的 connectorId
    mockFindMissingReceipts.mockResolvedValue(["cap-send-email"])

    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    expect(result.summary!.finalStatus).toBe("partial")
  })

  // 3. 部分失败生成 partial
  it("部分失败生成 partial（非不可逆步骤失败）", async () => {
    // receipts 包含一条 success 和一条 failure（不同 connector）
    mockActionReceiptFindMany.mockResolvedValue([
      makeReceiptDbRecord({
        outcome: "success",
        connectorId: "cap-send-email",
      }),
      makeReceiptDbRecord({
        outcome: "failure",
        connectorId: "cap-other",
        failureReason: "timeout",
        errorCode: "TIMEOUT",
      }),
    ])

    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    expect(result.summary!.finalStatus).toBe("partial")
  })

  // 4. 关键失败生成 failed（不可逆步骤失败）
  it("关键失败生成 failed（不可逆步骤失败）", async () => {
    // proposal 包含一个不可逆步骤
    mockExecutionProposalFindUnique.mockResolvedValue(
      makeProposalDbRecord({
        steps: [
          {
            stepId: "step-1",
            capabilityKey: "cap-irreversible",
            capabilityType: "connector",
            isExternalAction: true,
            isIrreversible: true,
            riskLevel: "critical",
            compensationStrategy: "manual",
          },
        ],
      }),
    )

    // receipts 包含不可逆步骤的 failure
    mockActionReceiptFindMany.mockResolvedValue([
      makeReceiptDbRecord({
        outcome: "failure",
        connectorId: "cap-irreversible",
        failureReason: "permission denied",
        errorCode: "PERM_DENIED",
      }),
    ])

    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    expect(result.summary!.finalStatus).toBe("failed")
    expect(result.summary!.error).toContain("不可逆步骤失败")
  })

  // 5. cancelled 事件生成 cancelled summary
  it("cancelled 事件生成 cancelled summary", async () => {
    // events 包含 run.cancelled
    mockExecutionEventFindMany.mockResolvedValue([
      makeEventDbRecord({
        eventType: "run.started",
        status: "started",
        timestamp: new Date("2026-01-01T00:00:00Z"),
      }),
      makeEventDbRecord({
        eventType: "run.cancelled",
        status: "cancelled",
        timestamp: new Date("2026-01-01T00:00:30Z"),
      }),
    ])

    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    expect(result.summary!.finalStatus).toBe("cancelled")
  })

  // 6. summary 回投 Answer execution projection
  it("summary 回投 Answer execution projection（验证 updateAnswerExecutionProjection 被调用）", async () => {
    await generateExecutionSummary(buildSummaryInput())

    // 验证 updateAnswerExecutionProjection 被调用
    expect(mockUpdateAnswerProjection).toHaveBeenCalledTimes(1)

    const projectionCall = mockUpdateAnswerProjection.mock.calls[0][0] as {
      workspaceId: string
      answerId: string
      eventStreamStatus: string
      receiptCompleteness: string
      taskId: string
      workflowRunId: string
    }
    expect(projectionCall.workspaceId).toBe("ws-test")
    expect(projectionCall.answerId).toBe("ans-test-001")
    // completed → eventStreamStatus="completed"
    expect(projectionCall.eventStreamStatus).toBe("completed")
    // 无缺失 receipt → receiptCompleteness="complete"
    expect(projectionCall.receiptCompleteness).toBe("complete")
    expect(projectionCall.taskId).toBe("task-test-001")
    expect(projectionCall.workflowRunId).toBe("run-test-001")
  })

  // 7. 所有写操作有 AuditLog（action=EXECUTION_SUMMARY_CREATED）
  it("所有写操作有 AuditLog — action=EXECUTION_SUMMARY_CREATED", async () => {
    await generateExecutionSummary(buildSummaryInput())

    // 验证写了 EXECUTION_SUMMARY_CREATED 审计
    const summaryCall = mockWriteAuditLog.mock.calls.find(
      (c) =>
        (c[0] as { action: string }).action ===
        AuditAction.EXECUTION_SUMMARY_CREATED,
    )
    expect(summaryCall).toBeDefined()

    const auditArg = summaryCall![0] as {
      action: string
      targetType: string
      targetId: string
      workspaceId: string
      contextSnapshot: { finalStatus: string; proposalId: string }
    }
    expect(auditArg.targetType).toBe("ExecutionSummary")
    expect(auditArg.targetId).toContain("sum-run-test-001-")
    expect(auditArg.workspaceId).toBe("ws-test")
    expect(auditArg.contextSnapshot.finalStatus).toBe("completed")
    expect(auditArg.contextSnapshot.proposalId).toBe("prop-test-001")
  })

  // 8. receipt 缺失时不生成 completed（关键约束）
  it("receipt 缺失时不生成 completed（关键约束：降级为 partial）", async () => {
    // findMissingReceipts 返回缺失的 connectorId
    mockFindMissingReceipts.mockResolvedValue(["cap-send-email"])

    const result = await generateExecutionSummary(buildSummaryInput())

    expect(result.ok).toBe(true)
    expect(result.summary).toBeDefined()
    // 即使有 run.completed 事件，receipt 缺失时也不能为 completed
    expect(result.summary!.finalStatus).not.toBe("completed")
    expect(result.summary!.finalStatus).toBe("partial")
  })
})
