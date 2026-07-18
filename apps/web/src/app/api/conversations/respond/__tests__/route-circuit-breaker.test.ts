// @vitest-environment node
/**
 * CHAT-P0.1 阻断项补齐：/api/conversations/respond 熔断器 Fail Closed 集成测试
 *
 * 验收标准:
 * - 熔断器 tripped 时，/api/conversations/respond 不得调用 respondToConversation
 * - 返回受控 SSE 失败流：answer.started + answer.failed(code=CONTEXT_BLOCKED) + [DONE]
 * - 审计 auditContextInjectionBlocked 被调用（feature="conversations.respond"）
 * - 与 /api/chat 行为对齐（Fail Closed 语义）
 *
 * 对应计划：CHAT-P0.1 · 测试方案。
 * 注意：本文件仅新增测试，不修改任何生产源代码。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ─── Mock 依赖（必须在 import route 之前） ─────────────────────────────

const mockIsContextInjectionBlocked = vi.fn()
const mockGetCircuitBreakerState = vi.fn()
const mockAuditContextInjectionBlocked = vi.fn()
const mockRespondToConversation = vi.fn()
const mockBuildWorkspaceContext = vi.fn()
const mockHasMinRole = vi.fn()
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)
const mockActorFromSession = vi.fn().mockResolvedValue("test-user@example.com")

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "test@example.com" } })),
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: (...args: unknown[]) =>
    mockBuildWorkspaceContext(...args),
  hasMinRole: (...args: unknown[]) => mockHasMinRole(...args),
}))

vi.mock("@/lib/server/conversation-orchestrator", () => ({
  respondToConversation: (...args: unknown[]) =>
    mockRespondToConversation(...args),
}))

vi.mock("@/lib/server/context-security/emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: () => mockIsContextInjectionBlocked(),
  getCircuitBreakerState: () => mockGetCircuitBreakerState(),
}))

vi.mock("@/lib/server/context-security/audit-recorder", () => ({
  auditContextInjectionBlocked: (...args: unknown[]) =>
    mockAuditContextInjectionBlocked(...args),
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: () => mockActorFromSession(),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ─── 导入被测路由（在 mock 之后） ───────────────────────────────────────

import { POST } from "../route"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 构造合法请求体 */
function makeValidBody(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "conv-test-001",
    userQuery: "什么是 TypeScript？",
    requestId: `req-${Date.now()}-${Math.random()}`,
    ...overrides,
  }
}

/** 构造 Next.js Request */
function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/conversations/respond", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": "ws-test-001",
    },
    body: JSON.stringify(body),
  })
}

/** 读取 SSE 流并解析所有 data 帧（含 [DONE]） */
async function readSseEvents(
  response: Response,
): Promise<Array<Record<string, unknown> | string>> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: Array<Record<string, unknown> | string> = []

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""

    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.startsWith("data: ")) {
        const data = trimmed.slice(6)
        if (data === "[DONE]") {
          events.push("[DONE]")
        } else {
          try {
            events.push(JSON.parse(data))
          } catch {
            // 非 JSON 帧，跳过
          }
        }
      }
    }
  }

  return events
}

/** 设置 MEMBER 权限通过 */
function setupMemberPermission() {
  mockBuildWorkspaceContext.mockResolvedValue({
    workspaceId: "ws-test-001",
    role: "MEMBER",
    userId: "user-test-001",
    industryId: undefined,
  })
  mockHasMinRole.mockReturnValue(true)
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P0.1: /api/conversations/respond 熔断器 Fail Closed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupMemberPermission()
    mockWriteAuditLog.mockResolvedValue(undefined)
    mockActorFromSession.mockResolvedValue("test-user@example.com")
    // 默认启用 feature flag
    process.env.CONVERSATION_ANSWER_RUNTIME_V1 = "true"
    // 默认熔断器未 tripped
    mockIsContextInjectionBlocked.mockReturnValue(false)
    mockGetCircuitBreakerState.mockReturnValue({
      reason: "AUDIT_WRITE_FAILED",
      trippedAt: "2026-07-18T00:00:00.000Z",
    })
    // 默认 mock respondToConversation 返回成功 SSE（不应被调用）
    mockRespondToConversation.mockResolvedValue(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder()
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      }),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("熔断器 tripped → 返回 CONTEXT_BLOCKED SSE 失败流，respondToConversation 未被调用", async () => {
    // 触发熔断器 tripped
    mockIsContextInjectionBlocked.mockReturnValue(true)
    const fixedRequestId = "req-cb-test-001"

    const response = await POST(
      makeRequest(makeValidBody({ requestId: fixedRequestId })) as never,
    )

    // ─── 断言 1：响应状态 200 ──────────────────────────────────────────
    expect(response.status).toBe(200)

    // ─── 断言 2：content-type 为 text/event-stream ────────────────────
    const contentType = response.headers.get("content-type") ?? ""
    expect(contentType).toContain("text/event-stream")

    // ─── 断言 3：SSE 帧序列 [answer.started, answer.failed, [DONE]] ──
    const events = await readSseEvents(response)
    expect(events).toHaveLength(3)

    const startedEvent = events[0] as Record<string, unknown>
    expect(startedEvent.type).toBe("answer.started")
    expect(startedEvent.answerId).toBe(`blocked-${fixedRequestId}`)
    expect(startedEvent.traceId).toBe(fixedRequestId)

    const failedEvent = events[1] as Record<string, unknown>
    expect(failedEvent.type).toBe("answer.failed")
    expect(failedEvent.error).toMatchObject({
      code: "CONTEXT_BLOCKED",
      message: expect.stringContaining("上下文安全熔断已触发"),
      retryable: true,
    })

    expect(events[2]).toBe("[DONE]")

    // ─── 断言 4（核心）：respondToConversation 未被调用 ────────────────
    // 这是 Fail Closed 的核心保证：tripped 后不得调用 orchestrator/LLM。
    expect(mockRespondToConversation).not.toHaveBeenCalled()

    // ─── 断言 5：审计 auditContextInjectionBlocked 已调用 ────────────
    expect(mockAuditContextInjectionBlocked).toHaveBeenCalledTimes(1)
    expect(mockAuditContextInjectionBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "conversations.respond",
        reason: "AUDIT_WRITE_FAILED",
        trippedAt: "2026-07-18T00:00:00.000Z",
        workspaceId: "ws-test-001",
        traceId: fixedRequestId,
      }),
    )
  })

  it("熔断器未 tripped → 走正常 orchestrator 路径（不返回 CONTEXT_BLOCKED）", async () => {
    mockIsContextInjectionBlocked.mockReturnValue(false)

    const response = await POST(makeRequest(makeValidBody()) as never)

    // 正常路径应该调用 respondToConversation
    expect(response.status).toBe(200)
    expect(mockRespondToConversation).toHaveBeenCalledTimes(1)

    // 不应触发熔断审计
    expect(mockAuditContextInjectionBlocked).not.toHaveBeenCalled()

    // 不应返回 CONTEXT_BLOCKED 错误帧
    const events = await readSseEvents(response)
    const hasContextBlocked = events.some(
      (e) =>
        typeof e === "object" &&
        (e as Record<string, unknown>)?.type === "answer.failed" &&
        (
          (e as Record<string, { error: { code?: string } }>).error?.code ===
          "CONTEXT_BLOCKED"
        ),
    )
    expect(hasContextBlocked).toBe(false)
  })

  it("熔断器 tripped 但审计写入失败 → 拦截仍生效（Fail Closed 不降级）", async () => {
    mockIsContextInjectionBlocked.mockReturnValue(true)
    mockAuditContextInjectionBlocked.mockImplementation(() => {
      throw new Error("audit service unavailable")
    })
    const fixedRequestId = "req-cb-audit-fail-001"

    // 不应抛错（审计失败不阻断安全拦截）
    const response = await POST(
      makeRequest(makeValidBody({ requestId: fixedRequestId })) as never,
    )

    // 拦截仍生效：返回 CONTEXT_BLOCKED 失败流
    expect(response.status).toBe(200)
    const events = await readSseEvents(response)
    expect(events).toHaveLength(3)
    const failedEvent = events[1] as Record<string, unknown>
    expect(failedEvent.error).toMatchObject({ code: "CONTEXT_BLOCKED" })

    // orchestrator 仍未被调用
    expect(mockRespondToConversation).not.toHaveBeenCalled()

    // 审计尝试过 1 次（虽然失败）
    expect(mockAuditContextInjectionBlocked).toHaveBeenCalledTimes(1)
  })
})
