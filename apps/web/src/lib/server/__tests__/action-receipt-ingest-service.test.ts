/**
 * ActionReceipt Ingest Service 单元测试
 *
 * 测试域：
 *   1. 合法 receipt 成功持久化（验证 storeReceipt 被调用）
 *   2. 非法 receipt schema 返回 ok=false
 *   3. receipt 与 proposal 不匹配拒绝
 *   4. 重复 receipt 幂等（receiptId 已存在）
 *   5. receipt store 失败时写 OPENCLAW_RECEIPT_STORE_FAILED 审计
 *   6. receipt 成功时创建 EvidenceLink
 *   7. 所有写操作有 AuditLog（action=OPENCLAW_RECEIPT_INGESTED）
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
// Mock：prisma — ActionReceipt / ExecutionProposal / EvidenceLink / Event
// ============================================================
const mockActionReceiptFindUnique = vi.fn()
const mockExecutionProposalFindUnique = vi.fn()
const mockExecutionProposalEvidenceLinkCreate = vi.fn()
const mockExecutionProposalEventCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actionReceipt: {
      findUnique: (args: unknown) => mockActionReceiptFindUnique(args),
    },
    executionProposal: {
      findUnique: (args: unknown) => mockExecutionProposalFindUnique(args),
    },
    executionProposalEvidenceLink: {
      create: (args: unknown) => mockExecutionProposalEvidenceLinkCreate(args),
    },
    executionProposalEvent: {
      create: (args: unknown) => mockExecutionProposalEventCreate(args),
    },
  },
}))

// ============================================================
// Mock：receipt-store（storeReceipt / generateReceiptHash / findMissingReceipts）
// ============================================================
const mockStoreReceipt = vi.fn()
const mockGenerateReceiptHash = vi.fn(() => "mock-hash-1234567890ab")
const mockFindMissingReceipts = vi.fn(async () => [])
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: (args: unknown) => mockStoreReceipt(args),
  generateReceiptHash: (args: unknown) => mockGenerateReceiptHash(args),
  findMissingReceipts: (wsId: string, runId: string, ids: string[]) =>
    mockFindMissingReceipts(wsId, runId, ids),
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
import { ingestActionReceipt } from "@/lib/server/action-receipt-ingest-service"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ============================================================
// 辅助：构造合法 ActionReceipt
// ============================================================
function makeActionReceipt(overrides: Record<string, unknown> = {}) {
  return {
    receiptId: `rcpt-${crypto.randomUUID()}`,
    taskId: "task-test-001",
    workflowRunId: "run-test-001",
    connectorId: "cap-send-email",
    idempotencyKey: "idem-test-001",
    outcome: "success",
    executedAt: new Date().toISOString(),
    response: { message: "success" },
    version: "1.0.0",
    traceId: "trace-test-001",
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
  // 默认：无重复 receipt
  mockActionReceiptFindUnique.mockResolvedValue(null)
  // 默认：storeReceipt 成功
  mockStoreReceipt.mockResolvedValue(undefined)
  // 默认：generateReceiptHash 返回固定值
  mockGenerateReceiptHash.mockReturnValue("mock-hash-1234567890ab")
  // 默认：无缺失 receipt
  mockFindMissingReceipts.mockResolvedValue([])
  // 默认：EvidenceLink / Event create 成功
  mockExecutionProposalEvidenceLinkCreate.mockResolvedValue({})
  mockExecutionProposalEventCreate.mockResolvedValue({})
})

// ============================================================
// ingestActionReceipt 测试
// ============================================================
describe("ingestActionReceipt", () => {
  // 1. 合法 receipt 成功持久化（验证 storeReceipt 被调用）
  it("合法 receipt 成功持久化（验证 storeReceipt 被调用）", async () => {
    const receipt = makeActionReceipt()

    const result = await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(true)
    expect(mockStoreReceipt).toHaveBeenCalledTimes(1)

    // 验证 storeReceipt 传入参数
    const storeCall = mockStoreReceipt.mock.calls[0][0] as {
      receiptId: string
      taskId: string
      workspaceId: string
      connectorId: string
      outcome: string
    }
    expect(storeCall.receiptId).toBe(receipt.receiptId)
    expect(storeCall.taskId).toBe(receipt.taskId)
    expect(storeCall.workspaceId).toBe("ws-test")
    expect(storeCall.connectorId).toBe(receipt.connectorId)
    expect(storeCall.outcome).toBe("success")
  })

  // 2. 非法 receipt schema 返回 ok=false
  it("非法 receipt schema 返回 ok=false（缺少必填字段 taskId）", async () => {
    // taskId 为空字符串，违反 IdSchema（trim().min(1)）
    const invalidReceipt = makeActionReceipt({ taskId: "" })

    const result = await ingestActionReceipt({
      receipt: invalidReceipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(false)
    expect(result.reason).toBe("schema_validation_failed")
    // 不调用 storeReceipt
    expect(mockStoreReceipt).not.toHaveBeenCalled()
  })

  // 3. receipt 与 proposal 不匹配拒绝（workspaceId 不匹配）
  it("receipt 与 proposal 不匹配拒绝（workspaceId 不匹配）", async () => {
    // proposal 属于另一个 workspace
    mockExecutionProposalFindUnique.mockResolvedValue(
      makeProposalDbRecord({ workspaceId: "ws-other" }),
    )

    const receipt = makeActionReceipt()

    const result = await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(false)
    expect(result.reason).toBe("workspace_mismatch")
    // 不调用 storeReceipt
    expect(mockStoreReceipt).not.toHaveBeenCalled()
  })

  // 4. 重复 receipt 幂等（receiptId 已存在）
  it("重复 receipt 幂等（receiptId 已存在，返回 ok=true，不重复存储）", async () => {
    // 模拟 receiptId 已存在
    mockActionReceiptFindUnique.mockResolvedValue({ id: "existing-receipt-id" })

    const receipt = makeActionReceipt()

    const result = await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(true)
    // 不重复存储
    expect(mockStoreReceipt).not.toHaveBeenCalled()
  })

  // 5. receipt store 失败时写 OPENCLAW_RECEIPT_STORE_FAILED 审计
  it("receipt store 失败时写 OPENCLAW_RECEIPT_STORE_FAILED 审计", async () => {
    // storeReceipt 抛出异常
    mockStoreReceipt.mockRejectedValue(new Error("DB write failed"))

    const receipt = makeActionReceipt()

    const result = await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    expect(result.ok).toBe(false)
    expect(result.reason).toBe("store_failed")

    // 验证写了 OPENCLAW_RECEIPT_STORE_FAILED 审计
    const storeFailedCall = mockWriteAuditLog.mock.calls.find(
      (c) =>
        (c[0] as { action: string }).action ===
        AuditAction.OPENCLAW_RECEIPT_STORE_FAILED,
    )
    expect(storeFailedCall).toBeDefined()

    const auditArg = storeFailedCall![0] as {
      action: string
      targetType: string
      targetId: string
      riskLevel: string
    }
    expect(auditArg.targetType).toBe("ActionReceipt")
    expect(auditArg.targetId).toBe(receipt.receiptId)
    expect(auditArg.riskLevel).toBe("high")
  })

  // 6. receipt 成功时创建 EvidenceLink
  it("receipt 成功时创建 EvidenceLink（evidenceKind=action_receipt）", async () => {
    const receipt = makeActionReceipt()

    await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // 验证 EvidenceLink 被创建
    expect(mockExecutionProposalEvidenceLinkCreate).toHaveBeenCalledTimes(1)

    const linkCall = mockExecutionProposalEvidenceLinkCreate.mock.calls[0][0] as {
      data: {
        proposalId: string
        evidenceId: string
        evidenceKind: string
        receiptId: string
      }
    }
    expect(linkCall.data.proposalId).toBe("prop-test-001")
    expect(linkCall.data.evidenceId).toBe(receipt.receiptId)
    expect(linkCall.data.evidenceKind).toBe("action_receipt")
    expect(linkCall.data.receiptId).toBe(receipt.receiptId)
  })

  // 7. 所有写操作有 AuditLog（action=OPENCLAW_RECEIPT_INGESTED）
  it("所有写操作有 AuditLog — action=OPENCLAW_RECEIPT_INGESTED", async () => {
    const receipt = makeActionReceipt()

    await ingestActionReceipt({
      receipt,
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
    })

    // 验证写了 OPENCLAW_RECEIPT_INGESTED 审计
    const ingestedCall = mockWriteAuditLog.mock.calls.find(
      (c) =>
        (c[0] as { action: string }).action ===
        AuditAction.OPENCLAW_RECEIPT_INGESTED,
    )
    expect(ingestedCall).toBeDefined()

    const auditArg = ingestedCall![0] as {
      action: string
      targetType: string
      targetId: string
      workspaceId: string
    }
    expect(auditArg.targetType).toBe("ActionReceipt")
    expect(auditArg.targetId).toBe(receipt.receiptId)
    expect(auditArg.workspaceId).toBe("ws-test")
  })
})
