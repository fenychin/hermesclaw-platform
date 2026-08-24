/**
 * M11.2 #1：receipt-store.mapRow 应返回 traceId（M11.2 治理字段透传）
 *
 * 验证策略：
 * - vi.mock 替换 @/lib/prisma 拦截 actionReceipt.findUnique / findMany 的返回值
 * - 调用 getReceiptById / getReceiptsByTask 触发 mapRow（私有函数）的执行
 * - 验证返回的 ActionReceipt.traceId 等于 mock 数据中的 traceId
 *
 * 为什么用 mock prisma 而不是真实 DB？
 * - 当前 Prisma 7 + PrismaPg adapter 存在 metadata 缓存 bug（CLAUDE.md §13.4），
 *   在 vitest 中执行真实 create/findUnique 会触发 "(not available) does not exist" 错误
 * - 测试目的是验证 mapRow 的字段透传逻辑，不需要走真实 DB
 */
import { describe, it, expect, beforeEach, vi } from "vitest"
import type { ActionReceipt } from "@orrix/agent-os/event-contracts"

// === Mock Prisma ===
const mockRows = new Map<string, Record<string, unknown>>()
// P0-C1 修复：writeAuditLog 内部调用 prisma.auditLog.create，需补全 mock 以支持 hash mismatch 路径测试
const mockAuditLogCreate = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actionReceipt: {
      findUnique: vi.fn(async ({ where }: { where: { receiptId: string } }) => {
        const row = mockRows.get(where.receiptId)
        return row ? { ...row } : null
      }),
      findMany: vi.fn(async ({ where }: { where: { workspaceId: string; taskId?: string } }) => {
        const allRows = Array.from(mockRows.values()).filter(
          (r) =>
            r.workspaceId === where.workspaceId &&
            (where.taskId === undefined || r.taskId === where.taskId)
        )
        return allRows.map((r) => ({ ...r }))
      }),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    auditLog: {
      create: mockAuditLogCreate,
    },
  },
}))

async function importStoreFunctions() {
  return await import("@/lib/server/receipt-store")
}

beforeEach(() => {
  mockRows.clear()
  vi.clearAllMocks()
})

// ============================================================
// getReceiptById → mapRow 透传 traceId
// ============================================================

describe("receipt-store mapRow.traceId（M11.2 #1）", () => {
  beforeEach(() => {
    mockRows.clear()
    vi.clearAllMocks()
  })

  it("storeReceipt 写入 traceId 后，getReceiptById 返回的 receipt.traceId 一致", async () => {
    const traceId = "trace-m11-2-mapprow-001"
    const receiptId = "rcpt-m112-trace-001"
    mockRows.set(receiptId, {
      receiptId,
      receiptHash: "abc123def456789",
      taskId: "task-m112-mr",
      workflowRunId: "run-m112-mr",
      connectorId: "github-connector",
      idempotencyKey: "idem-m112-mr",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: { content: "test" },
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-m11-2-mr",
      traceId,
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    const { getReceiptById } = await importStoreFunctions()
    const receipt = await getReceiptById(receiptId)

    expect(receipt).not.toBeNull()
    expect(receipt!.traceId).toBe(traceId)
    expect(receipt!.receiptId).toBe(receiptId)
    expect(receipt!.receiptHash).toBe("abc123def456789")
  })

  it("DB 中 traceId 为 null 时，mapRow 返回 undefined（不抛错）", async () => {
    const receiptId = "rcpt-m112-notrace-001"
    mockRows.set(receiptId, {
      receiptId,
      receiptHash: null,
      taskId: "task-m112-notrace",
      workflowRunId: "run-m112-notrace",
      connectorId: "github-connector",
      idempotencyKey: "idem-m112-nt",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: {},
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-m11-2-mr",
      traceId: null, // 模拟 DB 中的 NULL
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    const { getReceiptById } = await importStoreFunctions()
    const receipt = await getReceiptById(receiptId)

    expect(receipt).not.toBeNull()
    expect(receipt!.traceId).toBeUndefined()
  })

  it("getReceiptsByTask 返回的所有 receipt 都包含 traceId 字段（mapRow 透传）", async () => {
    const taskId = "task-m112-list-001"
    const traceId1 = "trace-m11-2-list-001"
    const traceId2 = "trace-m11-2-list-002"

    mockRows.set("rcpt-m112-list-a", {
      receiptId: "rcpt-m112-list-a",
      receiptHash: "hash-a",
      taskId,
      workflowRunId: "run-m112-list",
      connectorId: "github-connector",
      idempotencyKey: "idem-m112-la",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: {},
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-m11-2-mr",
      traceId: traceId1,
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    mockRows.set("rcpt-m112-list-b", {
      receiptId: "rcpt-m112-list-b",
      receiptHash: "hash-b",
      taskId,
      workflowRunId: "run-m112-list",
      connectorId: "http-connector",
      idempotencyKey: "idem-m112-lb",
      outcome: "failure",
      executedAt: new Date("2026-07-06T10:00:01Z"),
      response: {},
      errorCode: "TIMEOUT",
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-m11-2-mr",
      traceId: traceId2,
      createdAt: new Date("2026-07-06T10:00:01Z"),
    })

    const { getReceiptsByTask } = await importStoreFunctions()
    const receipts: ActionReceipt[] = await getReceiptsByTask("ws-m11-2-mr", taskId)

    expect(receipts.length).toBe(2)

    // mapRow 必须透传 traceId
    const traceIds = receipts.map((r) => r.traceId).sort()
    expect(traceIds).toEqual([traceId1, traceId2].sort())

    // 其他字段也正确透传
    const failed = receipts.find((r) => r.outcome === "failure")
    expect(failed).toBeDefined()
    expect(failed!.errorCode).toBe("TIMEOUT")
  })

  it("ActionReceipt 类型契约要求 traceId 是可选字段（与 schema 对齐）", async () => {
    // 类型层面验证：ActionReceipt.traceId 应是 string | undefined
    const receiptId = "rcpt-m112-typelevel-001"
    mockRows.set(receiptId, {
      receiptId,
      receiptHash: null,
      taskId: "task-m112-tl",
      workflowRunId: "run-m112-tl",
      connectorId: "github-connector",
      idempotencyKey: "idem-m112-tl",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: {},
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-m11-2-mr",
      traceId: undefined, // 类型层面 traceId 可选
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    const { getReceiptById } = await importStoreFunctions()
    const receipt = await getReceiptById(receiptId)
    expect(receipt).not.toBeNull()
    // 类型上 traceId 是 string | undefined（optional）
    const _t: string | undefined = receipt!.traceId
    expect(_t).toBeUndefined()
  })
})

// ============================================================
// P0-C1 修复验证：hash mismatch 时走 writeAuditLog 统一入口
// 边界修复前：直接 prisma.auditLog.create（绕过 workspaceId 防御 / traceId 透传 / logger.error 告警）
// 边界修复后：经 writeAuditLog 统一入口，riskLevel critical → high 映射
// ============================================================
describe("receipt-store P0-C1: hash mismatch 走 writeAuditLog 统一入口", () => {
  beforeEach(() => {
    mockRows.clear()
    vi.clearAllMocks()
  })

  it("hash 不匹配时，getReceiptById 返回 hashValid=false，并通过 writeAuditLog 写审计（非直写 prisma）", async () => {
    const traceId = "trace-p0c1-mismatch-001"
    const receiptId = "rcpt-p0c1-mismatch-001"
    // 构造一个 row，receiptHash 为错误值，与 payload 重算不一致
    mockRows.set(receiptId, {
      receiptId,
      receiptHash: "wronghash00000", // 故意错误的 hash
      taskId: "task-p0c1-mm",
      workflowRunId: "run-p0c1-mm",
      connectorId: "github-connector",
      idempotencyKey: "idem-p0c1-mm",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: { content: "tampered" },
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-p0c1-mm",
      traceId,
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    const { getReceiptById } = await importStoreFunctions()
    const receipt = await getReceiptById(receiptId)

    // 1. 返回值标记 hashValid=false
    expect(receipt).not.toBeNull()
    expect(receipt!.hashValid).toBe(false)

    // 2. writeAuditLog 内部调用 prisma.auditLog.create，等待异步执行
    await vi.waitFor(() => {
      expect(mockAuditLogCreate).toHaveBeenCalledTimes(1)
    })

    // 3. 验证审计参数符合 P0-C1 修复契约
    const createCall = mockAuditLogCreate.mock.calls[0][0]
    expect(createCall.data).toMatchObject({
      actor: "system",
      action: "receipt.hash.mismatch",
      targetType: "ActionReceipt",
      targetId: receiptId,
      // critical → high 映射（AuditRiskLevel 仅接受 low|medium|high）
      riskLevel: "high",
      workspaceId: "ws-p0c1-mm",
      // M11.1：traceId 透传到顶层字段
      traceId,
      // AGENTS.md §v3.28：workflowRunId 作为顶层字段
      workflowRunId: "run-p0c1-mm",
    })

    // 4. contextSnapshot 保留原始 critical 语义 + storedHash/computedHash/connectorId
    expect(createCall.data.contextSnapshot).toMatchObject({
      storedHash: "wronghash00000",
      connectorId: "github-connector",
      originalRiskLevel: "critical",
    })
    expect(createCall.data.contextSnapshot.computedHash).toBeTypeOf("string")
    expect(createCall.data.contextSnapshot.computedHash).not.toBe("wronghash00000")
  })

  it("hash 匹配时，不写审计日志（正常路径不触发 writeAuditLog）", async () => {
    const { getReceiptById, generateReceiptHash } = await importStoreFunctions()
    const receiptId = "rcpt-p0c1-valid-001"
    const traceId = "trace-p0c1-valid-001"

    // 用真实 generateReceiptHash 生成正确 hash
    const correctHash = generateReceiptHash({
      receiptId,
      taskId: "task-p0c1-valid",
      workflowRunId: "run-p0c1-valid",
      connectorId: "github-connector",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: { content: "ok" },
    })

    mockRows.set(receiptId, {
      receiptId,
      receiptHash: correctHash,
      taskId: "task-p0c1-valid",
      workflowRunId: "run-p0c1-valid",
      connectorId: "github-connector",
      idempotencyKey: "idem-p0c1-valid",
      outcome: "success",
      executedAt: new Date("2026-07-06T10:00:00Z"),
      response: { content: "ok" },
      errorCode: null,
      failureReason: null,
      retryable: false,
      durationMs: null,
      compensationStrategy: null,
      version: "1.0.0",
      workspaceId: "ws-p0c1-valid",
      traceId,
      createdAt: new Date("2026-07-06T10:00:00Z"),
    })

    const receipt = await getReceiptById(receiptId)
    expect(receipt).not.toBeNull()
    expect(receipt!.hashValid).toBe(true)
    // 正常路径不应触发审计写入
    expect(mockAuditLogCreate).not.toHaveBeenCalled()
  })
})