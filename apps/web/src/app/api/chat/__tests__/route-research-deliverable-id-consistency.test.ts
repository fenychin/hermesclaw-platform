// @vitest-environment node
/**
 * CHAT-P1.1: research.deliverable ID 全链路一致性测试
 *
 * 验收标准:
 * - runResearchOrchestrator 接受外部传入的 taskId/workflowRunId/traceId 时复用，不重新生成
 * - 不传入时仍能自己生成（向后兼容 /api/research/start 路径）
 * - WorkflowRun 用 upsert 而非 create（避免 chat 层占位 + orchestrator 创建导致重复）
 * - 审计日志的 traceId/workflowRunId 与传入的一致
 *
 * 对应计划：CHAT-P1.1 · ID 一致性修复。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ─── Mock 依赖 ────────────────────────────────────────────────────────

const mockPrismaWorkflowRunUpsert = vi.fn()
const mockPrismaWorkflowRunCreate = vi.fn()
const mockPrismaSearchTaskCreate = vi.fn()
const mockPrismaSearchActionReceiptCreate = vi.fn()
const mockPrismaSearchEvidenceRecordUpsert = vi.fn()
const mockPrismaSearchEvidenceRecordFindMany = vi.fn()
const mockPrismaExecutionSummaryCreate = vi.fn()
const mockPrismaEvaluationReportUpsert = vi.fn()
const mockPrismaStepRunUpsert = vi.fn()
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)
const mockCreateAuditEntry = vi.fn().mockResolvedValue({ id: "audit-1" })
const mockAuth = vi.fn()
const mockResolveResearchReportProfile = vi.fn()
const mockStartResearchWorkflow = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workflowRun: {
      upsert: (...args: unknown[]) => mockPrismaWorkflowRunUpsert(...args),
      create: (...args: unknown[]) => mockPrismaWorkflowRunCreate(...args),
      update: vi.fn().mockResolvedValue({}),
    },
    searchTask: {
      create: (...args: unknown[]) => mockPrismaSearchTaskCreate(...args),
      update: vi.fn().mockResolvedValue({}),
    },
    searchActionReceipt: {
      create: (...args: unknown[]) =>
        mockPrismaSearchActionReceiptCreate(...args),
    },
    searchEvidenceRecord: {
      upsert: (...args: unknown[]) =>
        mockPrismaSearchEvidenceRecordUpsert(...args),
      findMany: (...args: unknown[]) =>
        mockPrismaSearchEvidenceRecordFindMany(...args),
    },
    executionSummary: {
      create: (...args: unknown[]) => mockPrismaExecutionSummaryCreate(...args),
    },
    evaluationReport: {
      upsert: (...args: unknown[]) =>
        mockPrismaEvaluationReportUpsert(...args),
    },
    stepRun: {
      upsert: (...args: unknown[]) => mockPrismaStepRunUpsert(...args),
    },
  },
}))

vi.mock("@/lib/auth", () => ({
  auth: () => mockAuth(),
}))

vi.mock("@/lib/server/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/audit")>()
  return {
    ...actual,
    writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
    actorFromSession: vi.fn().mockResolvedValue("test@example.com"),
    createAuditEntry: (...args: unknown[]) => mockCreateAuditEntry(...args),
  }
})

vi.mock("@/lib/server/audited-write", () => ({
  auditedWrite: vi.fn(async (_audit: unknown, fn: () => Promise<unknown>) => fn()),
}))

vi.mock("@/lib/server/research-profile-governance", () => ({
  resolveResearchReportProfile: () => mockResolveResearchReportProfile(),
  createResearchProfilePackSource: vi.fn().mockReturnValue({}),
  createResearchProfileSnapshotSource: vi.fn().mockReturnValue({}),
}))

vi.mock("@/lib/server/research-profile-pack-source", () => ({
  createResearchProfilePackSource: vi.fn().mockReturnValue({}),
}))

vi.mock("@hermesclaw/openclaw-adapter", () => ({
  createOpenClawAdapter: vi.fn(),
  emitEvent: vi.fn(),
}))

vi.mock("@hermesclaw/hermes-kernel", () => ({
  startResearchWorkflow: (...args: unknown[]) =>
    mockStartResearchWorkflow(...args),
  HermesWorkflowError: class HermesWorkflowError extends Error {},
  resolveResearchReportProfile: () => mockResolveResearchReportProfile(),
}))

vi.mock("@/lib/server/llm-provider", () => ({
  callLlmText: vi.fn().mockResolvedValue(""),
  isProviderAvailable: vi.fn().mockReturnValue(false),
}))

vi.mock("@/lib/server/model-router", () => ({
  selectModel: vi.fn().mockResolvedValue({ provider: "deepseek", model: "test" }),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

vi.mock("@/lib/server/reasoning-trace", () => ({
  withTraceStep: vi.fn(async (_trace, _step, fn) => fn({})),
}))

// ─── 导入被测函数 ────────────────────────────────────────────────────

import { runResearchOrchestrator } from "@/lib/server/workflow/research-orchestrator"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function setupBaseMocks() {
  mockAuth.mockResolvedValue({
    user: { email: "test@example.com", id: "user-1" },
  })
  mockResolveResearchReportProfile.mockResolvedValue({
    profile: { id: "profile-1", version: 1 },
    packId: "pack-1",
    packVersion: 1,
    resolutionReason: "default",
    warnings: [],
  })
  mockPrismaWorkflowRunUpsert.mockResolvedValue({ runId: "test-run-id" })
  mockPrismaWorkflowRunCreate.mockResolvedValue({ runId: "test-run-id" })
  mockPrismaSearchTaskCreate.mockResolvedValue({
    id: "st-row-1",
    taskId: "st-test",
  })
  mockPrismaSearchActionReceiptCreate.mockResolvedValue({
    id: "rcpt-row-1",
    receiptId: "rcpt-test",
  })
  mockPrismaSearchEvidenceRecordUpsert.mockResolvedValue({})
  mockPrismaSearchEvidenceRecordFindMany.mockResolvedValue([])
  mockPrismaExecutionSummaryCreate.mockResolvedValue({})
  mockPrismaEvaluationReportUpsert.mockResolvedValue({})
  mockPrismaStepRunUpsert.mockResolvedValue({})
  mockStartResearchWorkflow.mockResolvedValue({
    status: "completed",
    reportId: "report-001",
    reportRevision: 1,
    qualityStatus: "good",
  })
  mockWriteAuditLog.mockResolvedValue(undefined)
  mockCreateAuditEntry.mockResolvedValue({ id: "audit-1" })
}

function makeOpenclawStub() {
  return {
    dispatch: vi.fn().mockResolvedValue({ eventId: "evt-1" }),
    getStatus: vi.fn().mockResolvedValue("completed"),
  }
}

function makeBaseInput(overrides: Record<string, unknown> = {}) {
  return {
    request: {
      query: "深度研究 TypeScript",
      audience: "executive",
      purpose: "decision",
      depth: "deep",
      locale: "zh-CN",
      automationLevel: "L2",
      riskLevel: "low",
    },
    workspaceId: "ws-test-001",
    llmComplete: async () => "test response",
    openclaw: makeOpenclawStub() as unknown as undefined, // 强制注入以避开 DEFAULT_OPENCLAW
    ...overrides,
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P1.1: runResearchOrchestrator ID 一致性", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupBaseMocks()
    // 强制 OPENCLAW_USE_MOCK=false，走真实路径
    process.env.OPENCLAW_USE_MOCK = "false"
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.OPENCLAW_USE_MOCK
  })

  it("传入 taskId/workflowRunId/traceId 时，orchestrator 复用而不重新生成", async () => {
    const externalTaskId = "task-chat-layer-001"
    const externalWorkflowRunId = "wfr-chat-layer-001"
    const externalTraceId = "trace-chat-layer-001"

    await runResearchOrchestrator(
      makeBaseInput({
        taskId: externalTaskId,
        workflowRunId: externalWorkflowRunId,
        traceId: externalTraceId,
      }),
    )

    // ─── 断言 1：WorkflowRun.upsert 用传入的 workflowRunId ──────────
    expect(mockPrismaWorkflowRunUpsert).toHaveBeenCalledTimes(1)
    const upsertArgs = mockPrismaWorkflowRunUpsert.mock.calls[0][0]
    expect(upsertArgs.where.runId).toBe(externalWorkflowRunId)
    expect(upsertArgs.create.runId).toBe(externalWorkflowRunId)

    // ─── 断言 2：不再用 create（改用 upsert 避免与占位记录冲突） ─────
    expect(mockPrismaWorkflowRunCreate).not.toHaveBeenCalled()

    // ─── 断言 3：审计日志用传入的 traceId 和 workflowRunId ──────────
    const auditCalls = mockWriteAuditLog.mock.calls
    expect(auditCalls.length).toBeGreaterThan(0)
    for (const call of auditCalls) {
      const auditArg = call[0]
      if (auditArg.traceId) {
        expect(auditArg.traceId).toBe(externalTraceId)
      }
      if (auditArg.workflowRunId) {
        expect(auditArg.workflowRunId).toBe(externalWorkflowRunId)
      }
    }
  })

  it("不传入 ID 时，orchestrator 自己生成（向后兼容 /api/research/start 路径）", async () => {
    await runResearchOrchestrator(makeBaseInput())

    // ─── 断言 1：WorkflowRun.upsert 仍然被调用（用生成的 workflowRunId）
    expect(mockPrismaWorkflowRunUpsert).toHaveBeenCalledTimes(1)
    const upsertArgs = mockPrismaWorkflowRunUpsert.mock.calls[0][0]
    expect(upsertArgs.where.runId).toMatch(/^wfr-/)
    expect(upsertArgs.create.runId).toMatch(/^wfr-/)

    // ─── 断言 2：审计日志有 traceId（生成的） ───────────────────────
    const auditCalls = mockWriteAuditLog.mock.calls
    expect(auditCalls.length).toBeGreaterThan(0)
    const hasTraceId = auditCalls.some(
      (call) =>
        call[0].traceId &&
        typeof call[0].traceId === "string" &&
        call[0].traceId.startsWith("trace-"),
    )
    expect(hasTraceId).toBe(true)
  })

  it("传入 workflowRunId 时用 upsert（不重复创建），未传入时也用 upsert", async () => {
    // 测试 1：传入 workflowRunId
    await runResearchOrchestrator(
      makeBaseInput({ workflowRunId: "wfr-external-001" }),
    )
    expect(mockPrismaWorkflowRunUpsert).toHaveBeenCalledTimes(1)
    expect(mockPrismaWorkflowRunCreate).not.toHaveBeenCalled()

    vi.clearAllMocks()
    setupBaseMocks()

    // 测试 2：不传入 workflowRunId
    await runResearchOrchestrator(makeBaseInput())
    expect(mockPrismaWorkflowRunUpsert).toHaveBeenCalledTimes(1)
    expect(mockPrismaWorkflowRunCreate).not.toHaveBeenCalled()
  })
})
