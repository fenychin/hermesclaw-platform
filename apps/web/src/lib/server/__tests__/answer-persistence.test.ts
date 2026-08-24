/**
 * Answer Persistence Service Tests
 *
 * HermesClaw V3 第 2 批新增。
 *
 * 覆盖：
 * 1. persistAnswerSnapshot 成功写入
 * 2. findAnswerSnapshotByRequestId workspace 隔离
 * 3. 幂等：相同 requestId 返回已有记录
 * 4. persistAnswerSnapshot 拒绝无效 AnswerViewModel
 * 5. findAnswerSnapshotByRequestId 不存在时返回 null
 * 6. persistAnswerSnapshot 并发冲突时回读已有记录
 * 7. 幂等命中时写 answer.idempotency.replayed 审计
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  ANSWER_COMPOSITION_VERSION,
  type AnswerViewModel,
} from "@orrix/agent-os/event-contracts"

// ─── Mock 依赖 ─────────────────────────────────────────────────────────

const mockPrismaCreate = vi.fn()
const mockPrismaFindUnique = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    answerSnapshot: {
      create: (args: unknown) => mockPrismaCreate(args),
      findUnique: (args: unknown) => mockPrismaFindUnique(args),
    },
  },
}))

const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ─── 导入被测模块 ──────────────────────────────────────────────────────

import {
  persistAnswerSnapshot,
  findAnswerSnapshotByRequestId,
} from "@/lib/server/answer-persistence"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function makeValidAnswer(
  overrides: Partial<AnswerViewModel> = {},
): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    executiveSummary: ["这是测试结论。"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "测试章节",
        bodyMarkdown: "测试正文。",
        importance: "primary",
        collapsible: false,
        defaultExpanded: true,
        evidenceIds: [],
      },
    ],
    tables: [],
    evidence: [],
    unverifiedClaims: [],
    governance: {
      automationLevel: "L1",
      riskLevel: "low",
      approvalStatus: "not_required",
      eventStreamStatus: "completed",
      receiptCompleteness: "not_applicable",
      auditTraceId: "trace-test-001",
    },
    quality: {
      structureScore: 0.9,
      readabilityScore: 0.85,
      evidenceCoverageScore: 0.8,
      formatValid: true,
      fallbackApplied: false,
      issues: [],
    },
    createdAt: "2026-07-14T00:00:00.000Z",
    completedAt: "2026-07-14T00:00:01.000Z",
    ...overrides,
  }
}

function makePrismaRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "snap-001",
    workspaceId: "ws-test-001",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    requestId: "req-test-001",
    traceId: "trace-test-001",
    status: "completed",
    answerViewModel: makeValidAnswer(),
    createdAt: new Date("2026-07-14T00:00:00.000Z"),
    completedAt: new Date("2026-07-14T00:00:01.000Z"),
    ...overrides,
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("Answer Persistence Service", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrismaCreate.mockResolvedValue(makePrismaRow())
    mockPrismaFindUnique.mockResolvedValue(null)
    mockWriteAuditLog.mockResolvedValue(undefined)
  })

  // ─── 场景 1：persistAnswerSnapshot 成功写入 ───
  it("场景1: persistAnswerSnapshot 成功写入并返回记录", async () => {
    const result = await persistAnswerSnapshot({
      workspaceId: "ws-test-001",
      answerId: "ans-test-001",
      conversationId: "conv-test-001",
      messageId: "msg-test-001",
      requestId: "req-test-001",
      traceId: "trace-test-001",
      answer: makeValidAnswer(),
      actor: "user@test.com",
    })

    expect(mockPrismaCreate).toHaveBeenCalledTimes(1)
    expect(result.id).toBe("snap-001")
    expect(result.workspaceId).toBe("ws-test-001")
    expect(result.answerId).toBe("ans-test-001")
    expect(result.status).toBe("completed")
    expect(result.answerViewModel.status).toBe("completed")
  })

  // ─── 场景 2：findAnswerSnapshotByRequestId workspace 隔离 ───
  it("场景2: findAnswerSnapshotByRequestId 跨 workspace 返回 null", async () => {
    mockPrismaFindUnique.mockResolvedValue(
      makePrismaRow({ workspaceId: "ws-other-001" }),
    )

    const result = await findAnswerSnapshotByRequestId(
      "req-test-001",
      "ws-test-001",
    )

    expect(result).toBeNull()
  })

  // ─── 场景 3：幂等 - 相同 requestId 返回已有记录 ───
  it("场景3: 幂等 - 相同 requestId 返回已有记录，不创建新记录", async () => {
    const existingRow = makePrismaRow({ requestId: "req-dup-001" })
    mockPrismaFindUnique.mockResolvedValue(existingRow)

    const result = await persistAnswerSnapshot({
      workspaceId: "ws-test-001",
      answerId: "ans-test-001",
      conversationId: "conv-test-001",
      messageId: "msg-test-001",
      requestId: "req-dup-001",
      traceId: "trace-test-001",
      answer: makeValidAnswer(),
      actor: "user@test.com",
    })

    // 不应创建新记录
    expect(mockPrismaCreate).not.toHaveBeenCalled()

    // 返回已有记录
    expect(result.requestId).toBe("req-dup-001")

    // 应写 answer.idempotency.replayed 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.idempotency.replayed",
      }),
    )
  })

  // ─── 场景 4：persistAnswerSnapshot 拒绝无效 AnswerViewModel ───
  it("场景4: persistAnswerSnapshot 拒绝无效 AnswerViewModel", async () => {
    const invalidAnswer = {
      ...makeValidAnswer(),
      // 缺少必需的 governance 字段
      governance: {
        automationLevel: "L1",
        riskLevel: "low",
        // 缺少 approvalStatus / eventStreamStatus / receiptCompleteness / auditTraceId
      },
    } as unknown as AnswerViewModel

    await expect(
      persistAnswerSnapshot({
        workspaceId: "ws-test-001",
        answerId: "ans-test-001",
        conversationId: "conv-test-001",
        messageId: "msg-test-001",
        requestId: "req-test-001",
        traceId: "trace-test-001",
        answer: invalidAnswer,
        actor: "user@test.com",
      }),
    ).rejects.toThrow("AnswerViewModel 校验失败")

    // 不应写入数据库
    expect(mockPrismaCreate).not.toHaveBeenCalled()
  })

  // ─── 场景 5：findAnswerSnapshotByRequestId 不存在时返回 null ───
  it("场景5: findAnswerSnapshotByRequestId 不存在时返回 null", async () => {
    mockPrismaFindUnique.mockResolvedValue(null)

    const result = await findAnswerSnapshotByRequestId(
      "req-nonexistent",
      "ws-test-001",
    )

    expect(result).toBeNull()
  })

  // ─── 场景 6：并发冲突时回读已有记录 ───
  it("场景6: persistAnswerSnapshot 并发冲突时回读已有记录", async () => {
    const conflictError = new Error("Unique constraint failed")
    mockPrismaCreate.mockRejectedValue(conflictError)

    const existingRow = makePrismaRow({ requestId: "req-conflict-001" })
    // 第一次 findUnique（persistAnswerSnapshot 内部幂等检查）返回 null
    // 第二次 findUnique（冲突回读）返回已有记录
    mockPrismaFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existingRow)

    const result = await persistAnswerSnapshot({
      workspaceId: "ws-test-001",
      answerId: "ans-test-001",
      conversationId: "conv-test-001",
      messageId: "msg-test-001",
      requestId: "req-conflict-001",
      traceId: "trace-test-001",
      answer: makeValidAnswer(),
      actor: "user@test.com",
    })

    // 回读成功
    expect(result.requestId).toBe("req-conflict-001")

    // 应写 answer.idempotency.replayed 审计（冲突回读也视为幂等）
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.idempotency.replayed",
      }),
    )
  })

  // ─── 场景 7：findAnswerSnapshotByRequestId 查询异常时返回 null ───
  it("场景7: findAnswerSnapshotByRequestId 查询异常时返回 null", async () => {
    mockPrismaFindUnique.mockRejectedValue(new Error("数据库连接失败"))

    const result = await findAnswerSnapshotByRequestId(
      "req-test-001",
      "ws-test-001",
    )

    expect(result).toBeNull()
  })
})
