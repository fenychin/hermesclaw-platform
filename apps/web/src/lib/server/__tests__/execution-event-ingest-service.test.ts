/**
 * ExecutionEvent Ingest Service 单元测试
 *
 * 测试域：
 *   1. 合法 event 成功持久化
 *   2. 非法 event schema 返回 ok=false
 *   3. event 与 proposal 不匹配拒绝（workspaceId 不匹配）
 *   4. 重复 event 幂等（eventId 已存在，返回 ok=true，不重复创建）
 *   5. 所有写操作有 AuditLog（action=OPENCLAW_EVENT_INGESTED）
 *   6. 终态事件触发 summary 生成（run.completed）
 *   7. 非终态事件不触发 summary（run.started）
 *   8. answer execution projection 被更新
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
// Mock：prisma — ExecutionEvent / ExecutionProposal / Event / AnswerSnapshot
// ============================================================
const mockExecutionEventCreate = vi.fn()
const mockExecutionEventFindUnique = vi.fn()
const mockExecutionProposalFindUnique = vi.fn()
const mockExecutionProposalUpdateMany = vi.fn()
const mockExecutionProposalEventCreate = vi.fn()
const mockAnswerSnapshotFindFirst = vi.fn()
const mockAnswerSnapshotUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    executionEvent: {
      create: (args: unknown) => mockExecutionEventCreate(args),
      findUnique: (args: unknown) => mockExecutionEventFindUnique(args),
    },
    executionProposal: {
      findUnique: (args: unknown) => mockExecutionProposalFindUnique(args),
      updateMany: (args: unknown) => mockExecutionProposalUpdateMany(args),
    },
    executionProposalEvent: {
      create: (args: unknown) => mockExecutionProposalEventCreate(args),
    },
    answerSnapshot: {
      findFirst: (args: unknown) => mockAnswerSnapshotFindFirst(args),
      update: (args: unknown) => mockAnswerSnapshotUpdate(args),
    },
  },
}))

// ============================================================
// Mock：execution-summary-service（延迟导入，终态事件触发）
// ============================================================
const mockGenerateExecutionSummary = vi.fn()
vi.mock("@/lib/server/execution-summary-service", () => ({
  generateExecutionSummary: (args: unknown) => mockGenerateExecutionSummary(args),
}))

// ============================================================
// Mock：answer-execution-projection-service
// ============================================================
const mockUpdateAnswerExecutionProjection = vi.fn(async () => undefined)
vi.mock("@/lib/server/answer-execution-projection-service", () => ({
  updateAnswerExecutionProjection: (args: unknown) =>
    mockUpdateAnswerExecutionProjection(args),
}))

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import { ingestExecutionEvent } from "@/lib/server/execution-event-ingest-service"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ============================================================
// 辅助：构造合法 ExecutionEvent
// ============================================================
function makeExecutionEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventId: `evt-${crypto.randomUUID()}`,
    taskId: "task-test-001",
    workflowRunId: "run-test-001",
    runtimeId: "openclaw-runtime",
    eventType: "run.started",
    status: "started",
    timestamp: new Date().toISOString(),
    payload: { traceId: "trace-test-001" },
    version: "1.0.0",
    ...overrides,
  }
}

// ============================================================
// 辅助：构造合法 ExecutionProposal DB 记录（用于关联校验）
// ============================================================
function makeProposalDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    proposalId: "prop-test-001",
    workspaceId: "ws-test",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    status: "dispatching",
    taskId: "task-test-001",
    workflowRunId: "run-test-001",
    auditTraceId: "trace-test-001",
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
    ...overrides,
  }
}

// ============================================================
// beforeEach：重置所有 mock + 设置默认值
// ============================================================
beforeEach(() => {
  vi.clearAllMocks()

  // 默认：proposal 存在且 workspaceId / taskId / workflowRunId 匹配
  mockExecutionProposalFindUnique.mockResolvedValue(makeProposalDbRecord())
  // 默认：无重复 event
  mockExecutionEventFindUnique.mockResolvedValue(null)
  // 默认：create 成功
  mockExecutionEventCreate.mockResolvedValue({})
  mockExecutionProposalEventCreate.mockResolvedValue({})
  mockExecutionProposalUpdateMany.mockResolvedValue({ count: 1 })
  // 默认：summary 生成成功
  mockGenerateExecutionSummary.mockResolvedValue({ ok: true })
})

// ============================================================
// ingestExecutionEvent 测试
// ============================================================
describe("ingestExecutionEvent", () => {
  // 1. 合法 event 成功持久化
  it("合法 event 成功持久化（验证 prisma.executionEvent.create 被调用）", async () => {
    const event = makeExecutionEvent()

    const result = await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(true)
    expect(mockExecutionEventCreate).toHaveBeenCalledTimes(1)

    // 验证 create 的 data 包含正确字段
    const createCall = mockExecutionEventCreate.mock.calls[0][0] as {
      data: { eventId: string; taskId: string; eventType: string }
    }
    expect(createCall.data.eventId).toBe(event.eventId)
    expect(createCall.data.taskId).toBe(event.taskId)
    expect(createCall.data.eventType).toBe(event.eventType)
  })

  // 2. 非法 event schema 返回 ok=false（缺少必填字段）
  it("非法 event schema 返回 ok=false（缺少必填字段 taskId）", async () => {
    // taskId 为空字符串，违反 IdSchema（trim().min(1)）
    const invalidEvent = makeExecutionEvent({ taskId: "" })

    const result = await ingestExecutionEvent({
      event: invalidEvent,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(false)
    expect(result.reason).toBe("schema_validation_failed")
    // 不创建 event 记录
    expect(mockExecutionEventCreate).not.toHaveBeenCalled()
  })

  // 3. event 与 proposal 不匹配拒绝（workspaceId 不匹配）
  it("event 与 proposal 不匹配拒绝（workspaceId 不匹配）", async () => {
    // proposal 属于另一个 workspace
    mockExecutionProposalFindUnique.mockResolvedValue(
      makeProposalDbRecord({ workspaceId: "ws-other" }),
    )

    const event = makeExecutionEvent()

    const result = await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(false)
    expect(result.reason).toBe("workspace_mismatch")
    // 不创建 event 记录
    expect(mockExecutionEventCreate).not.toHaveBeenCalled()
  })

  // 4. 重复 event 幂等（eventId 已存在，返回 ok=true，不重复创建）
  it("重复 event 幂等（eventId 已存在，返回 ok=true，不重复创建）", async () => {
    // 模拟 eventId 已存在
    mockExecutionEventFindUnique.mockResolvedValue({ id: "existing-event-id" })

    const event = makeExecutionEvent()

    const result = await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(true)
    // 不重复创建
    expect(mockExecutionEventCreate).not.toHaveBeenCalled()
  })

  // 5. 所有写操作有 AuditLog（action=OPENCLAW_EVENT_INGESTED）
  it("所有写操作有 AuditLog — action=OPENCLAW_EVENT_INGESTED", async () => {
    const event = makeExecutionEvent()

    await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // 验证写了 OPENCLAW_EVENT_INGESTED 审计
    const ingestedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.OPENCLAW_EVENT_INGESTED,
    )
    expect(ingestedCall).toBeDefined()

    const auditArg = ingestedCall![0] as {
      action: string
      targetType: string
      targetId: string
      workspaceId: string
    }
    expect(auditArg.targetType).toBe("ExecutionEvent")
    expect(auditArg.targetId).toBe(event.eventId)
    expect(auditArg.workspaceId).toBe("ws-test")
  })

  // 6. 终态事件触发 summary 生成（run.completed 事件触发 summary service 调用）
  it("终态事件触发 summary 生成（run.completed 触发 generateExecutionSummary）", async () => {
    const event = makeExecutionEvent({
      eventType: "run.completed",
      status: "completed",
    })

    await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // summary 生成是异步触发（void async IIFE），需要等待
    await vi.waitFor(() => {
      expect(mockGenerateExecutionSummary).toHaveBeenCalledTimes(1)
    })

    // 验证传入参数
    const summaryCall = mockGenerateExecutionSummary.mock.calls[0][0] as {
      workspaceId: string
      workflowRunId: string
      proposalId: string
    }
    expect(summaryCall.workspaceId).toBe("ws-test")
    expect(summaryCall.workflowRunId).toBe(event.workflowRunId)
    expect(summaryCall.proposalId).toBe("prop-test-001")
  })

  // 7. 非终态事件不触发 summary（run.started 不触发 summary）
  it("非终态事件不触发 summary（run.started 不触发 generateExecutionSummary）", async () => {
    const event = makeExecutionEvent({
      eventType: "run.started",
      status: "started",
    })

    await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // 等待一小段时间确保异步块不会执行
    await new Promise((r) => setTimeout(r, 50))

    expect(mockGenerateExecutionSummary).not.toHaveBeenCalled()
  })

  // 8. answer execution projection 被更新（验证 updateAnswerExecutionProjection 被调用）
  it("answer execution projection 被更新（验证 updateAnswerExecutionProjection 被调用）", async () => {
    const event = makeExecutionEvent({
      eventType: "run.started",
      status: "started",
    })

    await ingestExecutionEvent({
      event,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // 验证 updateAnswerExecutionProjection 被调用
    expect(mockUpdateAnswerExecutionProjection).toHaveBeenCalledTimes(1)

    const projectionCall = mockUpdateAnswerExecutionProjection.mock.calls[0][0] as {
      workspaceId: string
      answerId: string
      eventStreamStatus: string
      taskId: string
      workflowRunId: string
    }
    expect(projectionCall.workspaceId).toBe("ws-test")
    expect(projectionCall.answerId).toBe("ans-test-001")
    // run.started → eventStreamStatus="streaming"
    expect(projectionCall.eventStreamStatus).toBe("streaming")
    expect(projectionCall.taskId).toBe(event.taskId)
    expect(projectionCall.workflowRunId).toBe(event.workflowRunId)
  })
})
