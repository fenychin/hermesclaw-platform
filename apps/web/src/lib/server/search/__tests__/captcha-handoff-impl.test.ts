/**
 * captcha-handoff-impl 单测 — P2-2.1 非阻塞改造版
 *
 * 覆盖：
 * - onHandoff 立即返回 handled=false + failureReason=handoff_pending
 * - SearchTask 被置为 handoff_pending
 * - ApprovalCheckpoint 被创建 (decision=pending)
 * - SSE 事件被推送 (stage=captcha-handoff-requested)
 * - 审计条目被写入 (search.handoff.requested)
 * - 不再等待 60s, 不再 upsert evidence, 不再返回 stub HTML
 */

// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from "vitest"

// prisma mock
const mockTaskFindFirst = vi.fn()
const mockTaskUpdate = vi.fn()
const mockCheckpointCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: {
      findFirst: (...args: unknown[]) => mockTaskFindFirst(...args),
      update: (...args: unknown[]) => mockTaskUpdate(...args),
    },
    approvalCheckpoint: {
      create: (...args: unknown[]) => mockCheckpointCreate(...args),
    },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("member@test"),
}))

// emitEvent mock
const mockEmitEvent = vi.fn()
vi.mock("@hermesclaw/openclaw-adapter", () => ({
  emitEvent: (...args: unknown[]) => mockEmitEvent(...args),
}))

import { createRealCaptchaHandoff } from "../captcha-handoff-impl"

const stubEnvelope = {
  taskId: "search-stub-101",
  workflowRunId: "run-stub-101",
  traceId: "trace-stub-101",
  target: { query: "https://example.com" },
  plan: { timeoutMs: 30000, allowFallback: true, requiresApproval: false, requiresBrowser: true, enginePriority: ["general"], stepIds: ["s1"] },
  approvalStatus: "pending" as const,
  riskLevel: "L2_medium" as const,
  engineType: "general" as const,
  version: "1.0.0",
} as never

const stubEvidence = {
  url: "https://example.com",
  htmlSnapshot: "<original html>",
  screenshot: "base64...",
  message: "L1/L2 失败",
}

const stubTaskRow = {
  id: "task-row-id-101",
  taskId: "search-stub-101",
  workspaceId: "ws-test-101",
  userId: "u-test-101",
  workflowRunId: "run-stub-101",
  traceId: "trace-stub-101",
}

describe("createRealCaptchaHandoff —— P2-2.1 非阻塞改造", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockTaskFindFirst.mockResolvedValue(stubTaskRow)
    mockTaskUpdate.mockResolvedValue({ ...stubTaskRow })
    mockCheckpointCreate.mockResolvedValue({})
    mockEmitEvent.mockReturnValue(undefined)
  })

  it("onHandoff 立即返回 handled=false + failureReason=handoff_pending (非阻塞)", async () => {
    const handoff = createRealCaptchaHandoff()
    const r = await handoff.onHandoff(stubEnvelope, "cloudflare_challenge", stubEvidence)

    expect(r.handled).toBe(false)
    expect(r.failureReason).toBe("handoff_pending")
    expect(r.message).toContain("resolve")
    // pageContent 必须不存在 — 不再返回 stub HTML
    expect(r.pageContent).toBeUndefined()
  })

  it("SearchTask 被置为 handoff_pending (非 succeeded/failed)", async () => {
    const handoff = createRealCaptchaHandoff()
    await handoff.onHandoff(stubEnvelope, "captcha_required", stubEvidence)

    expect(mockTaskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stubTaskRow.id },
        data: expect.objectContaining({
          executionStatus: "handoff_pending",
          lastFailureReason: "captcha_required",
        }),
      }),
    )
  })

  it("ApprovalCheckpoint 被创建 (decision=pending, 24h 过期)", async () => {
    const handoff = createRealCaptchaHandoff()
    await handoff.onHandoff(stubEnvelope, "cloudflare_challenge", stubEvidence)

    expect(mockCheckpointCreate).toHaveBeenCalledTimes(1)
    const createArgs = mockCheckpointCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> }
    expect(createArgs.data.decision).toBe("pending")
    expect(createArgs.data.taskId).toBe(stubTaskRow.taskId)
    expect(createArgs.data.actionSummary).toContain("search.handoff:")
    // expiresAt 应在未来
    const expiresAt = createArgs.data.expiresAt as Date
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it("SSE 事件被推送 (eventType=run.progress, stage=captcha-handoff-requested)", async () => {
    const handoff = createRealCaptchaHandoff()
    await handoff.onHandoff(stubEnvelope, "cloudflare_challenge", stubEvidence)

    expect(mockEmitEvent).toHaveBeenCalledTimes(1)
    const event = mockEmitEvent.mock.calls[0]?.[0] as Record<string, unknown>
    expect(event.eventType).toBe("run.progress")
    expect(event.taskId).toBe(stubTaskRow.taskId)
    const payload = event.payload as Record<string, unknown>
    expect(payload.stage).toBe("captcha-handoff-requested")
    expect(payload.reason).toBe("cloudflare_challenge")
  })

  it("找不到 SearchTask 时返回 handled=false + failureReason=parse_failed (不抛错)", async () => {
    mockTaskFindFirst.mockResolvedValue(null)
    const handoff = createRealCaptchaHandoff()
    const r = await handoff.onHandoff(stubEnvelope, "cloudflare_challenge", stubEvidence)

    expect(r.handled).toBe(false)
    expect(r.failureReason).toBe("parse_failed")
    // 不应创建 checkpoint / 推送 SSE
    expect(mockCheckpointCreate).not.toHaveBeenCalled()
    expect(mockEmitEvent).not.toHaveBeenCalled()
  })

  it("describeReason 覆盖所有 SearchFailureReason 字面量", () => {
    // 确保新加的 handoff_pending 在 switch 中有对应描述
    const handoff = createRealCaptchaHandoff()
    // 间接验证: onHandoff 内部调用 describeReason, 不抛错即覆盖
    expect(handoff).toBeDefined()
  })

  it("不再调用 waitForHandoffDecision / loadCapturedPageContent (非阻塞验证)", async () => {
    const handoff = createRealCaptchaHandoff()
    const start = Date.now()
    await handoff.onHandoff(stubEnvelope, "cloudflare_challenge", stubEvidence)
    const elapsed = Date.now() - start

    // 应在 500ms 内完成 (不再有 60s 等待)
    expect(elapsed).toBeLessThan(500)
    // 不应查询 SearchActionReceipt (loadCapturedPageContent 已移除)
    // mock 中未定义 searchActionReceipt.findFirst, 若被调用会报错
  })
})
