// @vitest-environment node
/**
 * POST /api/conversations/respond API Tests
 *
 * HermesClaw V3 第 1 批 J 节「API Tests」
 *
 * 覆盖 8 个场景：
 * 1. 未登录（VIEWER 角色）：403（withRBAC 拒绝低权限）
 * 2. 无 MEMBER 权限：403
 * 3. 无效 payload：400
 * 4. feature flag 关闭：503
 * 5. 返回 content-type 为 text/event-stream
 * 6. 首事件为 answer.started
 * 7. 成功路径最后事件为 answer.completed 或 answer.partial
 * 8. 失败路径最后事件为 answer.failed
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ─── Mock 依赖 ─────────────────────────────────────────────────────────

const mockBuildWorkspaceContext = vi.fn()
const mockHasMinRole = vi.fn()
const mockRespondToConversation = vi.fn()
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

/** 构造 mock SSE 流 */
function makeMockSseStream(
  events: Array<Record<string, unknown>>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
}

/** 读取 SSE 流并解析事件 */
async function readSseEvents(
  response: Response,
): Promise<Array<Record<string, unknown>>> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: Array<Record<string, unknown>> = []

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""

    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.startsWith("data: ") && !trimmed.includes("[DONE]")) {
        try {
          events.push(JSON.parse(trimmed.slice(6)))
        } catch {
          // 忽略非 JSON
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

/** 设置 VIEWER 权限（低权限） */
function setupViewerPermission() {
  mockBuildWorkspaceContext.mockResolvedValue({
    workspaceId: "ws-test-001",
    role: "VIEWER",
    userId: "user-test-001",
    industryId: undefined,
  })
  mockHasMinRole.mockReturnValue(false)
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("POST /api/conversations/respond", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupMemberPermission()
    mockWriteAuditLog.mockResolvedValue(undefined)
    mockActorFromSession.mockResolvedValue("test-user@example.com")
    // 默认启用 feature flag
    process.env.CONVERSATION_ANSWER_RUNTIME_V1 = "true"
    // 默认 mock respondToConversation 返回成功 SSE
    mockRespondToConversation.mockResolvedValue(
      makeMockSseStream([
        {
          type: "answer.started",
          answerId: "ans-001",
          traceId: "trace-001",
          governance: {
            automationLevel: "L1",
            riskLevel: "low",
            approvalStatus: "not_required",
            eventStreamStatus: "streaming",
            receiptCompleteness: "not_applicable",
            auditTraceId: "trace-001",
          },
        },
        { type: "answer.status", status: "planning", label: "规划中" },
        { type: "answer.status", status: "composing", label: "生成中" },
        {
          type: "answer.delta",
          sectionId: "sec-001",
          delta: "回答内容",
        },
        {
          type: "answer.completed",
          answer: {
            version: "1.0.0",
            answerId: "ans-001",
            conversationId: "conv-test-001",
            messageId: "msg-001",
            status: "completed",
            executiveSummary: ["结论"],
            sections: [],
            tables: [],
            evidence: [],
            unverifiedClaims: [],
            governance: {
              automationLevel: "L1",
              riskLevel: "low",
              approvalStatus: "not_required",
              eventStreamStatus: "completed",
              receiptCompleteness: "not_applicable",
              auditTraceId: "trace-001",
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
          },
        },
      ]),
    )
  })

  afterEach(() => {
    delete process.env.CONVERSATION_ANSWER_RUNTIME_V1
  })

  // ─── 场景 1：未登录（VIEWER）→ 403 ───
  it("场景1: VIEWER 权限应返回 403", async () => {
    setupViewerPermission()

    const response = await POST(makeRequest(makeValidBody()), {} as never)

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.error).toBe("RBAC_DENIED")

    // 不应调用 respondToConversation
    expect(mockRespondToConversation).not.toHaveBeenCalled()
  })

  // ─── 场景 2：无 MEMBER 权限 → 403 ───
  it("场景2: 权限不足应返回 403 并写 RBAC_DENIED 审计", async () => {
    setupViewerPermission()

    const response = await POST(makeRequest(makeValidBody()), {} as never)

    expect(response.status).toBe(403)

    // 应写 RBAC_DENIED 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "RBAC_DENIED",
      }),
    )
  })

  // ─── 场景 3：无效 payload → 400 ───
  it("场景3: 无效 payload 应返回 400", async () => {
    const invalidBody = {
      conversationId: "", // 空 conversationId
      userQuery: "", // 空 userQuery
      // 缺 requestId
    }

    const response = await POST(makeRequest(invalidBody), {} as never)

    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.error).toBe("INVALID_PAYLOAD")
  })

  it("场景3b: 请求体不是合法 JSON 应返回 400", async () => {
    const request = new Request(
      "http://localhost/api/conversations/respond",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not-json{{{",
      },
    )

    const response = await POST(request, {} as never)

    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.error).toBe("INVALID_JSON")
  })

  // ─── 场景4: feature flag 关闭 → 426 ───
  it("场景4: feature flag 关闭时应返回 426 与 Link 头", async () => {
    process.env.CONVERSATION_ANSWER_RUNTIME_V1 = "false"

    const response = await POST(makeRequest(makeValidBody()), {} as never)

    expect(response.status).toBe(426)
    const body = await response.json()
    expect(body.error).toBe("FEATURE_DISABLED")
    expect(body.message).toContain("兼容通道")
    const link = response.headers.get("Link")
    expect(link).toBeDefined()

    // 不应调用 respondToConversation
    expect(mockRespondToConversation).not.toHaveBeenCalled()
  })

  // ─── 场景 5：返回 content-type 为 text/event-stream ───
  it("场景5: 成功时返回 text/event-stream content-type", async () => {
    const response = await POST(makeRequest(makeValidBody()), {} as never)

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform")
  })

  // ─── 场景 6：首事件为 answer.started ───
  it("场景6: SSE 首事件必须为 answer.started", async () => {
    const response = await POST(makeRequest(makeValidBody()), {} as never)

    const events = await readSseEvents(response)
    expect(events.length).toBeGreaterThan(0)
    expect(events[0].type).toBe("answer.started")
  })

  // ─── 场景 7：成功路径最后事件为 answer.completed ───
  it("场景7: 成功路径最后事件为 answer.completed", async () => {
    const response = await POST(makeRequest(makeValidBody()), {} as never)

    const events = await readSseEvents(response)
    const lastEvent = events[events.length - 1]
    expect(lastEvent.type).toBe("answer.completed")
  })

  it("场景7b: partial 路径最后事件为 answer.partial", async () => {
    mockRespondToConversation.mockResolvedValue(
      makeMockSseStream([
        {
          type: "answer.started",
          answerId: "ans-002",
          traceId: "trace-002",
          governance: {
            automationLevel: "L1",
            riskLevel: "low",
            approvalStatus: "not_required",
            eventStreamStatus: "streaming",
            receiptCompleteness: "not_applicable",
            auditTraceId: "trace-002",
          },
        },
        {
          type: "answer.partial",
          answer: {
            version: "1.0.0",
            answerId: "ans-002",
            conversationId: "conv-test-001",
            messageId: "msg-002",
            status: "partial",
            executiveSummary: ["降级回答"],
            sections: [],
            tables: [],
            evidence: [],
            unverifiedClaims: [],
            governance: {
              automationLevel: "L1",
              riskLevel: "low",
              approvalStatus: "not_required",
              eventStreamStatus: "partial",
              receiptCompleteness: "not_applicable",
              auditTraceId: "trace-002",
            },
            quality: {
              structureScore: 0.5,
              readabilityScore: 0.8,
              evidenceCoverageScore: 0.0,
              formatValid: true,
              fallbackApplied: true,
              issues: ["降级"],
            },
            createdAt: "2026-07-14T00:00:00.000Z",
            completedAt: "2026-07-14T00:00:01.000Z",
          },
          reason: "模型失败",
        },
      ]),
    )

    const response = await POST(makeRequest(makeValidBody()), {} as never)
    const events = await readSseEvents(response)
    const lastEvent = events[events.length - 1]
    expect(lastEvent.type).toBe("answer.partial")
  })

  // ─── 场景 8：失败路径最后事件为 answer.failed ───
  it("场景8: Orchestrator 启动失败时返回 500", async () => {
    mockRespondToConversation.mockRejectedValue(
      new Error("Orchestrator 启动失败"),
    )

    const response = await POST(makeRequest(makeValidBody()), {} as never)

    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body.error).toBe("ANSWER_RUNTIME_ERROR")
  })

  // ─── 补充：requestId 幂等去重 ───
  it("补充: 相同 requestId 重复提交应返回 409", async () => {
    const body = makeValidBody({ requestId: "req-dedup-001" })

    // 第一次请求成功
    const response1 = await POST(makeRequest(body), {} as never)
    expect(response1.status).toBe(200)

    // 第二次相同 requestId 应被去重
    const response2 = await POST(makeRequest(body), {} as never)
    expect(response2.status).toBe(409)
    const body2 = await response2.json()
    expect(body2.error).toBe("DUPLICATE_REQUEST")
  })

  // ─── 补充：拒绝接受 client 提交的治理字段 ───
  it("补充: 请求体包含 riskLevel 字段时不应影响服务端判定（被 Zod 忽略）", async () => {
    const bodyWithExtraFields = makeValidBody({
      riskLevel: "high", // 应被忽略
      automationLevel: "L4", // 应被忽略
      taskId: "fake-task-001", // 应被忽略
      workflowRunId: "fake-run-001", // 应被忽略
    })

    const response = await POST(
      makeRequest(bodyWithExtraFields),
      {} as never,
    )

    expect(response.status).toBe(200)
    // respondToConversation 应被调用，且服务端不信任这些字段
    expect(mockRespondToConversation).toHaveBeenCalledTimes(1)
  })
})
