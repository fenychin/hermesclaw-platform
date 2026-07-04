// @vitest-environment node
/**
 * execute-search-task 隔离单元测试
 *
 * 验证 P0-#2 修复点：
 * 1. approvalStatus=pending → 拒绝执行，写 executionStatus=failed/lastFailureReason=approval_denied
 * 2. BrowserRuntime.execute 成功 → 落 SearchActionReceipt + SearchEvidenceRecord + SearchTask 更新
 * 3. BrowserRuntime.execute 抛错 → SearchTask 写 failed/network_error
 * 4. emitEvent 不抛错（失败时仅日志）
 *
 * mock 范围：openclaw-adapter、prisma、audit、captcha-handoff-impl
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mockRuntimeExecute = vi.fn()
const mockInstallBrowserEngines = vi.fn(() => ({
  primary: { id: "playwright-stealth" },
  fallback: { id: "patchright" },
  static: { id: "static-fast-path" },
  installedIds: ["static-fast-path", "playwright-stealth", "patchright"],
}))
const mockHasFullBrowserStack = vi.fn(() => true)

vi.mock("@hermesclaw/openclaw-adapter", () => ({
  installBrowserEngines: (...args: unknown[]) => mockInstallBrowserEngines(...args),
  hasFullBrowserStack: (...args: unknown[]) => mockHasFullBrowserStack(...args),
  createBrowserRuntime: vi.fn(() => ({ execute: (...args: unknown[]) => mockRuntimeExecute(...args) })),
  createSessionManager: vi.fn(() => ({})),
  createProxyRouter: vi.fn(() => ({})),
  createEntityExtractor: vi.fn(() => ({})),
  createReceiptWriter: vi.fn(() => ({})),
  createEvidencePackBuilder: vi.fn(() => ({})),
  emitEvent: vi.fn(),
}))

vi.mock("@/lib/prisma", () => {
  const mockSearchTask = {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  }
  const mockReceipts = { create: vi.fn() }
  const mockEvidence = { upsert: vi.fn() }
  return {
    prisma: {
      searchTask: mockSearchTask,
      searchActionReceipt: mockReceipts,
      searchEvidenceRecord: mockEvidence,
      $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    },
  }
})

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("test@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

vi.mock("@/lib/server/search/captcha-handoff-impl", () => ({
  createRealCaptchaHandoff: vi.fn(() => ({
    onHandoff: vi.fn().mockResolvedValue({ handled: false }),
  })),
}))

const mockEnvelopesShim = {
  SearchActionReceipt: {},
  SearchEvidencePack: {},
  SearchExecutionSummary: {},
  SearchTaskEnvelope: {},
}
vi.mock("@hermesclaw/eventcontracts-shim", () => mockEnvelopesShim)

import { executeSearchTask } from "../execute-search-task"
import { prisma } from "@/lib/prisma"

const fakeEnvelope = {
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  target: { query: "https://example.com" },
  plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: false },
  approvalStatus: "approved" as const,
  riskLevel: "L1_low",
  engineType: "general",
  version: "1.0.0",
}

const fakeDbTask = {
  id: "db-cuid-001",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  workspaceId: "ws-test-123",
}

const fakeSummary = {
  summaryId: "sum-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  status: "success" as const,
  engineType: "general" as const,
  sourceUrls: ["https://example.com"],
  message: "执行成功",
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  version: "1.0.0",
}

const fakeReceipt = {
  receiptId: "rcpt-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  engineType: "general" as const,
  outcome: "success" as const,
  executedAt: new Date().toISOString(),
  sourceUrls: ["https://example.com"],
  durationMs: 100,
  version: "1.0.0",
}

const fakeEvidence = {
  evidencePackId: "evp-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  sourceUrls: ["https://example.com"],
  resultSnippets: [],
  generatedAt: new Date().toISOString(),
  version: "1.0.0",
}

describe("executeSearchTask", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHasFullBrowserStack.mockReturnValue(true)
  })

  it("approvalStatus=pending 时拒绝执行，写 executionStatus=failed", async () => {
    const pendingEnvelope = { ...fakeEnvelope, approvalStatus: "pending" as const }
    const updateMock = vi.fn().mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = updateMock

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: pendingEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: "search-test-001" },
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "approval_denied",
        }),
      }),
    )
    expect(mockRuntimeExecute).not.toHaveBeenCalled()
  })

  it("成功执行后持久化 receipts + evidence + 更新 SearchTask 终态", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: fakeSummary,
      receipts: [fakeReceipt],
      evidencePack: fakeEvidence,
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue(fakeDbTask)
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(mockRuntimeExecute).toHaveBeenCalledTimes(1)
    expect(prisma.searchActionReceipt.create).toHaveBeenCalledTimes(1)
    expect(prisma.searchEvidenceRecord.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: "succeeded",
          attempts: { increment: 1 },
        }),
      }),
    )
  })

  it("BrowserRuntime.execute 抛错时 SearchTask 写 failed/network_error", async () => {
    mockRuntimeExecute.mockRejectedValue(new Error("network exploded"))
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "network_error",
        }),
      }),
    )
  })

  it("partial 状态映射为 succeeded（持久化层语义）", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: { ...fakeSummary, status: "partial" as const },
      receipts: [fakeReceipt],
      evidencePack: fakeEvidence,
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue(fakeDbTask)
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ executionStatus: "succeeded" }),
      }),
    )
  })

  it("独立任务（workflowRunId=null）落 receipt 用空字符串占位，不抛错", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: { ...fakeSummary, workflowRunId: "" },
      receipts: [{ ...fakeReceipt, workflowRunId: "" }],
      evidencePack: { ...fakeEvidence, workflowRunId: "" },
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({ ...fakeDbTask, workflowRunId: null })
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: { ...fakeEnvelope, workflowRunId: "" } as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchActionReceipt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workflowRunId: "" }),
      }),
    )
  })
})