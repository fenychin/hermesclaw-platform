/**
 * Conversation Orchestrator Service Tests
 *
 * HermesClaw V3 第 1 批 J 节「Service Tests」
 *
 * 覆盖 7 个场景：
 * 1. 普通 chat 请求返回 completed 或 partial，且有 auditTraceId
 * 2. "请帮我发送邮件"（task）走对话即交付受控管道（97faf462 起 task 放行）
 * 3. "请搜索最新新闻"必须 blocked/partial，绝不伪造搜索结果
 * 4. 模型 JSON 无法解析时走 fallback，状态是 partial
 * 5. 含"已执行"但无 execution evidence 时不能 completed
 * 6. Markdown 未闭合围栏必须 partial
 * 7. audit failure 时不可暴露内部错误
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import type { AnswerViewModel, AnswerStreamEvent } from "@orrix/agent-os/event-contracts"

// ─── Mock 依赖 ─────────────────────────────────────────────────────────

const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)
const mockActorFromSession = vi.fn().mockResolvedValue("test-user@example.com")
const mockAuditEvidenceAttached = vi.fn().mockResolvedValue(undefined)

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: () => mockActorFromSession(),
}))

vi.mock("@/lib/server/answer-evidence-service", () => ({
  createModelInferenceEvidence: vi.fn((input: { label: string }) => ({
    evidenceId: `ev-mock-${Date.now()}`,
    kind: "model_inference",
    label: input.label,
    verification: "inference",
    createdAt: new Date().toISOString(),
  })),
  validateEvidenceRefs: vi.fn((evidence: unknown[]) => ({
    valid: evidence,
    issues: [],
  })),
  hasExecutionEvidence: vi.fn(
    (evidence: Array<{ kind: string }>) =>
      evidence.some(
        (e) => e.kind === "execution_event" || e.kind === "action_receipt",
      ),
  ),
  auditEvidenceAttached: () => mockAuditEvidenceAttached(),
}))

vi.mock("@/lib/server/answer-template-resolver", () => ({
  resolveAnswerTemplate: vi.fn().mockResolvedValue(null),
}))

// mock composeAnswer（默认成功 completed）
const mockComposeAnswer = vi.fn()

vi.mock("@/lib/server/answer-composition-service", () => ({
  composeAnswer: (input: unknown) => mockComposeAnswer(input),
}))

// mock answer-persistence（第 2 批新增）
const mockPersistAnswerSnapshot = vi.fn().mockResolvedValue(undefined)
const mockFindAnswerSnapshotByRequestId = vi.fn().mockResolvedValue(null)

vi.mock("@/lib/server/answer-persistence", () => ({
  persistAnswerSnapshot: (input: unknown) => mockPersistAnswerSnapshot(input),
  findAnswerSnapshotByRequestId: (requestId: string, workspaceId: string) =>
    mockFindAnswerSnapshotByRequestId(requestId, workspaceId),
}))

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ─── 导入被测模块（在 mock 之后） ───────────────────────────────────────

import {
  respondToConversation,
  classifyConversationIntent,
  decideAnswerMode,
  isIntentAllowed,
} from "@/lib/server/conversation-orchestrator"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 读取 SSE ReadableStream 并解析为 AnswerStreamEvent 数组 */
async function readSseStream(
  stream: ReadableStream<Uint8Array>,
): Promise<AnswerStreamEvent[]> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: AnswerStreamEvent[] = []

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    // 解析 SSE 帧（data: {...}\n\n）
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""

    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.startsWith("data: ") && !trimmed.includes("[DONE]")) {
        try {
          const json = JSON.parse(trimmed.slice(6))
          events.push(json as AnswerStreamEvent)
        } catch {
          // 忽略非 JSON 行
        }
      }
    }
  }

  return events
}

/** 构造 workspace context */
function makeWorkspaceCtx() {
  return {
    workspaceId: "ws-test-001",
    role: "MEMBER",
    userId: "user-test-001",
    industryId: undefined,
  }
}

/** 构造合法输入 */
function makeInput(userQuery: string, overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "conv-test-001",
    userQuery,
    requestId: `req-${Date.now()}-${Math.random()}`,
    ...overrides,
  }
}

/** 构造 mock composeAnswer 成功返回 */
function mockComposeSuccess(
  overrides: Partial<AnswerViewModel> = {},
): ReturnType<typeof mockComposeAnswer> {
  return {
    answer: {
      version: "1.0.0",
      answerId: "ans-mock-001",
      conversationId: "conv-test-001",
      messageId: "msg-mock-001",
      status: "completed",
      executiveSummary: ["这是回答结论。"],
      sections: [
        {
          sectionId: "sec-001",
          heading: "回答",
          bodyMarkdown: "这是回答正文。",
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
        auditTraceId: "trace-mock-001",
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
    },
    qualityReport: {
      structureScore: 0.9,
      readabilityScore: 0.85,
      evidenceCoverageScore: 0.8,
      formatValid: true,
      fallbackApplied: false,
      issues: [],
      shouldBePartial: false,
    },
    retried: false,
    fallbackApplied: false,
    // 第 2 批新增字段
    modelRouteDecision: null,
    aborted: false,
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("classifyConversationIntent", () => {
  it("纯问答识别为 chat", () => {
    expect(classifyConversationIntent("什么是 TypeScript?")).toBe("chat")
  })

  it("发送邮件识别为 task", () => {
    expect(classifyConversationIntent("请帮我发送邮件给客户")).toBe("task")
  })

  it("搜索新闻识别为 research", () => {
    expect(classifyConversationIntent("请搜索最新新闻")).toBe("research")
  })

  it("代码审查识别为 code_review", () => {
    expect(classifyConversationIntent("请做代码审查")).toBe("code_review")
  })

  it("工作区分析识别为 workspace_analysis", () => {
    expect(classifyConversationIntent("请做工作区分析")).toBe(
      "workspace_analysis",
    )
  })

  it("对比分析识别为 analysis", () => {
    expect(classifyConversationIntent("对比 React 和 Vue")).toBe("analysis")
  })
})

describe("decideAnswerMode", () => {
  it("简短关键词 → brief", () => {
    expect(decideAnswerMode("简短说明")).toBe("brief")
  })

  it("详细关键词 → deep", () => {
    expect(decideAnswerMode("详细解释架构")).toBe("deep")
  })

  it("其他 → standard", () => {
    expect(decideAnswerMode("什么是 TypeScript")).toBe("standard")
  })

  it("hint 优先", () => {
    expect(decideAnswerMode("详细说明", "brief")).toBe("brief")
  })
})

describe("isIntentAllowed", () => {
  it("chat 允许", () => {
    expect(isIntentAllowed("chat")).toBe(true)
  })

  it("analysis 允许", () => {
    expect(isIntentAllowed("analysis")).toBe(true)
  })

  it("research 阻断", () => {
    expect(isIntentAllowed("research")).toBe(false)
  })

  it("task 允许（对话即交付：97faf462 起 task 走 composeAnswer 受控交付管道）", () => {
    expect(isIntentAllowed("task")).toBe(true)
  })
})

describe("respondToConversation Service Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockComposeAnswer.mockResolvedValue(mockComposeSuccess())
    mockPersistAnswerSnapshot.mockResolvedValue(undefined)
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(null)
  })

  // ─── 场景 1：普通 chat 请求返回 completed 或 partial，且有 auditTraceId ───
  it("场景1: 普通 chat 请求返回 completed，SSE 含 auditTraceId", async () => {
    const stream = await respondToConversation(
      makeInput("什么是 TypeScript？"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 首事件为 answer.started
    expect(events[0].type).toBe("answer.started")
    const started = events[0] as Extract<
      AnswerStreamEvent,
      { type: "answer.started" }
    >
    expect(started.governance.auditTraceId).toBeTruthy()

    // 终事件为 answer.completed
    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.completed")
    const completed = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.completed" }
    >
    expect(completed.answer.governance.auditTraceId).toBeTruthy()
    expect(completed.answer.status).toBe("completed")

    // 调用了 composeAnswer
    expect(mockComposeAnswer).toHaveBeenCalledTimes(1)
  })

  // ─── 场景 2："请帮我发送邮件"（task）走对话即交付受控管道 ───
  it("场景2: 发送邮件请求走受控交付管道（composeAnswer），不旁路直连", async () => {
    const stream = await respondToConversation(
      makeInput("请帮我发送邮件给客户"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 对话即交付：task 必须经由 composeAnswer 受控管道处理
    // （connector 调用与审批治理在管道内部执行，见 answer-composition-service 测试）
    expect(mockComposeAnswer).toHaveBeenCalledTimes(1)
    const composeInput = mockComposeAnswer.mock.calls[0][0] as {
      intent: string
      governance: { auditTraceId: string }
    }
    expect(composeInput.intent).toBe("task")
    expect(composeInput.governance.auditTraceId).toBeTruthy()

    // 终事件为 answer.completed（composeAnswer 默认成功）
    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.completed")
    const completed = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.completed" }
    >
    expect(completed.answer.governance.auditTraceId).toBeTruthy()
  })

  // ─── 场景 3："请搜索最新新闻"必须 blocked ───
  it("场景3: 搜索新闻请求必须 blocked，绝不伪造搜索结果", async () => {
    const stream = await respondToConversation(
      makeInput("请搜索最新新闻"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 不应调用 composeAnswer（被阻断）
    expect(mockComposeAnswer).not.toHaveBeenCalled()

    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.partial")
    const partial = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.partial" }
    >
    expect(partial.answer.status).toBe("blocked")

    // 不应包含伪 execution_event 或 action_receipt evidence
    expect(
      partial.answer.evidence.some(
        (e) => e.kind === "execution_event" || e.kind === "action_receipt",
      ),
    ).toBe(false)
  })

  // ─── 场景 4：模型 JSON 无法解析时走 fallback，状态是 partial ───
  it("场景4: 模型失败时走 fallback，状态必须是 partial", async () => {
    mockComposeAnswer.mockResolvedValue(
      mockComposeSuccess({
        status: "partial",
        quality: {
          structureScore: 0.5,
          readabilityScore: 0.8,
          evidenceCoverageScore: 0.0,
          formatValid: true,
          fallbackApplied: true,
          issues: ["回答为降级输出（fallback）"],
        },
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "partial",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-mock-001",
        },
      }),
    )

    const stream = await respondToConversation(
      makeInput("解释 React hooks"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.partial")
    const partial = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.partial" }
    >
    expect(partial.answer.status).toBe("partial")
    expect(partial.answer.quality.fallbackApplied).toBe(true)
  })

  // ─── 场景 5：含"已执行"但无 execution evidence 时不能 completed ───
  it("场景5: 含强断言但无执行证据时不能 completed", async () => {
    mockComposeAnswer.mockResolvedValue(
      mockComposeSuccess({
        status: "partial",
        executiveSummary: ["已执行操作并完成。"],
        quality: {
          structureScore: 0.9,
          readabilityScore: 0.85,
          evidenceCoverageScore: 0.0,
          formatValid: true,
          fallbackApplied: false,
          issues: [
            "存在'已执行/已完成/已验证'等强断言但无 execution_event / action_receipt 证据",
          ],
        },
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "partial",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-mock-001",
        },
      }),
    )

    const stream = await respondToConversation(
      makeInput("帮我检查并执行操作"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    const terminal = events[events.length - 1]
    // 不应是 completed
    expect(terminal.type).not.toBe("answer.completed")
    expect(terminal.type).toBe("answer.partial")
  })

  // ─── 场景 6：Markdown 未闭合围栏必须 partial ───
  it("场景6: Markdown 未闭合围栏时必须 partial", async () => {
    mockComposeAnswer.mockResolvedValue(
      mockComposeSuccess({
        status: "partial",
        sections: [
          {
            sectionId: "sec-001",
            heading: "代码示例",
            bodyMarkdown: "```ts\nconst x = 1", // 未闭合围栏
            importance: "primary",
            collapsible: false,
            defaultExpanded: true,
            evidenceIds: [],
          },
        ],
        quality: {
          structureScore: 0.9,
          readabilityScore: 0.55,
          evidenceCoverageScore: 0.8,
          formatValid: false,
          fallbackApplied: false,
          issues: ['section "代码示例" 存在未闭合代码围栏'],
        },
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "partial",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-mock-001",
        },
      }),
    )

    const stream = await respondToConversation(
      makeInput("给个代码示例"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.partial")
  })

  // ─── 场景 7：audit failure 时不可暴露内部错误 ───
  it("场景7: composeAnswer 抛异常时返回 answer.failed，不泄露内部错误", async () => {
    mockComposeAnswer.mockRejectedValue(
      new Error("数据库连接失败: password=secret123"),
    )

    const stream = await respondToConversation(
      makeInput("解释 TypeScript"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.failed")
    const failed = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.failed" }
    >
    expect(failed.error.code).toBe("ANSWER_COMPOSITION_FAILED")
    expect(failed.error.message).toBe("回答生成失败，请稍后重试")
    expect(failed.error.retryable).toBe(true)

    // 不应泄露内部错误详情（password=secret123）
    expect(failed.error.message).not.toContain("secret123")
    expect(failed.error.message).not.toContain("数据库连接失败")

    // 应写 failed 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.composition.failed",
      }),
    )
  })

  // ─── 补充：所有路径都应写 answer.composition.started 审计 ───
  it("所有路径都应写 answer.composition.started 审计", async () => {
    await respondToConversation(
      makeInput("测试问题"),
      makeWorkspaceCtx(),
    )

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.composition.started",
        targetType: "answer",
      }),
    )
  })

  // ─── 补充：blocked 路径应写 answer.composition.partial 审计 ───
  it("blocked 路径应写 answer.composition.partial 审计", async () => {
    await respondToConversation(
      makeInput("请搜索最新新闻"), // research 意图仍被阻断
      makeWorkspaceCtx(),
    )

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.composition.partial",
      }),
    )
  })

  // ─── 补充：SSE 首事件必须为 answer.started 且包含 governance ───
  it("SSE 首事件必须为 answer.started 且包含 governance", async () => {
    const stream = await respondToConversation(
      makeInput("测试"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    expect(events[0].type).toBe("answer.started")
    const started = events[0] as Extract<
      AnswerStreamEvent,
      { type: "answer.started" }
    >
    expect(started.governance).toBeDefined()
    expect(started.governance.automationLevel).toBe("L1")
    expect(started.governance.riskLevel).toBe("low")
    expect(started.governance.auditTraceId).toBeTruthy()
  })

  // ─── 补充：审计内容不泄露完整用户输入 ───
  it("审计内容不泄露完整用户输入，仅记录 hash 和长度", async () => {
    const sensitiveQuery = "我的密码是 password123456"
    await respondToConversation(
      makeInput(sensitiveQuery),
      makeWorkspaceCtx(),
    )

    const startedCall = mockWriteAuditLog.mock.calls.find(
      (call) =>
        (call[0] as { action: string }).action === "answer.composition.started",
    )
    expect(startedCall).toBeDefined()
    const ctx = (startedCall![0] as { contextSnapshot: Record<string, unknown> })
      .contextSnapshot

    // 应记录长度和 hash
    expect(ctx.queryLength).toBe(sensitiveQuery.length)
    expect(ctx.queryHash).toBeTruthy()

    // 不应包含完整敏感内容
    const ctxStr = JSON.stringify(ctx)
    expect(ctxStr).not.toContain("password123456")
  })

  // ═══════════════════════════════════════════════════════════════════
  // 第 2 批新增测试场景
  // ═══════════════════════════════════════════════════════════════════

  // ─── 场景 P2-1：幂等重放 - requestId 命中已有快照时直接返回 ───
  it("场景P2-1: 幂等重放 - requestId 已有快照时直接返回 answer.completed", async () => {
    const existingSnapshot = {
      id: "snap-001",
      workspaceId: "ws-test-001",
      answerId: "ans-existing-001",
      conversationId: "conv-test-001",
      messageId: "msg-existing-001",
      requestId: "req-replay-001",
      traceId: "trace-existing-001",
      status: "completed",
      answerViewModel: mockComposeSuccess().answer,
      createdAt: "2026-07-14T00:00:00.000Z",
      completedAt: "2026-07-14T00:00:01.000Z",
    }
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(existingSnapshot)

    const stream = await respondToConversation(
      makeInput("测试问题", { requestId: "req-replay-001" }),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 不应调用 composeAnswer（幂等重放）
    expect(mockComposeAnswer).not.toHaveBeenCalled()

    // 首事件为 answer.started（使用已有快照的 answerId/traceId）
    expect(events[0].type).toBe("answer.started")
    const started = events[0] as Extract<
      AnswerStreamEvent,
      { type: "answer.started" }
    >
    expect(started.answerId).toBe("ans-existing-001")
    expect(started.traceId).toBe("trace-existing-001")

    // 终事件为 answer.completed（返回已有快照）
    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.completed")

    // 应写 answer.idempotency.replayed 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.idempotency.replayed",
      }),
    )
  })

  // ─── 场景 P2-2：取消 - composeAnswer 返回 aborted=true 时发送 answer.cancelled ───
  it("场景P2-2: composeAnswer 返回 aborted=true 时发送 answer.cancelled", async () => {
    mockComposeAnswer.mockResolvedValue({
      ...mockComposeSuccess(),
      aborted: true,
      fallbackApplied: true,
      answer: {
        ...mockComposeSuccess().answer,
        status: "partial",
      },
    })

    const stream = await respondToConversation(
      makeInput("测试取消"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 终事件为 answer.cancelled
    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.cancelled")
    const cancelled = terminal as Extract<
      AnswerStreamEvent,
      { type: "answer.cancelled" }
    >
    expect(cancelled.answerId).toBeTruthy()
    expect(cancelled.traceId).toBeTruthy()
    expect(cancelled.reason).toBeTruthy()

    // 应写 answer.stream.cancelled 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "answer.stream.cancelled",
      }),
    )
  })

  // ─── 场景 P2-3：并发控制 - 同一 conversationId 并发请求返回 CONVERSATION_BUSY ───
  it("场景P2-3: 同一 conversationId 并发请求返回 CONVERSATION_BUSY", async () => {
    // 第一次请求使用一个未完成的 composeAnswer（挂起）
    let resolveFirst!: (value: unknown) => void
    mockComposeAnswer.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve
      }),
    )

    // 启动第一次请求（不等待完成）
    const stream1Promise = respondToConversation(
      makeInput("第一个请求", { requestId: "req-concurrent-001" }),
      makeWorkspaceCtx(),
    )

    // 等待第一次请求的 stream 创建（但 composeAnswer 仍挂起）
    const stream1 = await stream1Promise

    // 第二次请求使用相同 conversationId
    const stream2 = await respondToConversation(
      makeInput("第二个请求", { requestId: "req-concurrent-002" }),
      makeWorkspaceCtx(),
    )
    const events2 = await readSseStream(stream2)

    // 第二次请求应被拒绝
    const terminal2 = events2[events2.length - 1]
    expect(terminal2.type).toBe("answer.failed")
    const failed = terminal2 as Extract<
      AnswerStreamEvent,
      { type: "answer.failed" }
    >
    expect(failed.error.code).toBe("CONVERSATION_BUSY")

    // 清理：让第一次请求完成
    resolveFirst(mockComposeSuccess())
    // 消费第一次流以释放资源
    await readSseStream(stream1)
  })

  // ─── 场景 P2-4：持久化 - completed 路径调用 persistAnswerSnapshot ───
  it("场景P2-4: completed 路径调用 persistAnswerSnapshot", async () => {
    const stream = await respondToConversation(
      makeInput("测试持久化"),
      makeWorkspaceCtx(),
    )
    await readSseStream(stream)

    expect(mockPersistAnswerSnapshot).toHaveBeenCalledTimes(1)
    const persistCall = mockPersistAnswerSnapshot.mock.calls[0][0] as {
      workspaceId: string
      requestId: string
      answer: { status: string }
    }
    expect(persistCall.workspaceId).toBe("ws-test-001")
    expect(persistCall.answer.status).toBe("completed")
  })

  // ─── 场景 P2-5：blocked 路径也持久化快照 ───
  it("场景P2-5: blocked 路径也持久化快照", async () => {
    const stream = await respondToConversation(
      makeInput("请搜索最新新闻"), // research 意图仍被阻断
      makeWorkspaceCtx(),
    )
    await readSseStream(stream)

    expect(mockPersistAnswerSnapshot).toHaveBeenCalledTimes(1)
    const persistCall = mockPersistAnswerSnapshot.mock.calls[0][0] as {
      answer: { status: string }
    }
    expect(persistCall.answer.status).toBe("blocked")
  })

  // ─── 场景 P2-6：partial 路径也持久化快照 ───
  it("场景P2-6: partial 路径也持久化快照", async () => {
    mockComposeAnswer.mockResolvedValue(
      mockComposeSuccess({
        status: "partial",
        quality: {
          structureScore: 0.5,
          readabilityScore: 0.8,
          evidenceCoverageScore: 0.0,
          formatValid: true,
          fallbackApplied: true,
          issues: ["降级输出"],
        },
      }),
    )

    const stream = await respondToConversation(
      makeInput("测试 partial 持久化"),
      makeWorkspaceCtx(),
    )
    await readSseStream(stream)

    expect(mockPersistAnswerSnapshot).toHaveBeenCalledTimes(1)
    const persistCall = mockPersistAnswerSnapshot.mock.calls[0][0] as {
      answer: { status: string }
    }
    expect(persistCall.answer.status).toBe("partial")
  })

  // ─── 场景 P2-7：composeAnswer 抛异常且非 abort 时发送 answer.failed ───
  it("场景P2-7: composeAnswer 抛异常时发送 answer.failed 且不持久化", async () => {
    mockComposeAnswer.mockRejectedValue(new Error("LLM 服务异常"))

    const stream = await respondToConversation(
      makeInput("测试失败"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    const terminal = events[events.length - 1]
    expect(terminal.type).toBe("answer.failed")

    // 失败路径不持久化快照
    expect(mockPersistAnswerSnapshot).not.toHaveBeenCalled()
  })

  // ─── 场景 P2-8：SSE 事件序列完整性 ───
  it("场景P2-8: completed 路径 SSE 事件序列完整", async () => {
    const stream = await respondToConversation(
      makeInput("完整流程测试"),
      makeWorkspaceCtx(),
    )
    const events = await readSseStream(stream)

    // 事件序列：started → status(planning) → status(composing) → status(evaluating) → delta* → completed
    expect(events[0].type).toBe("answer.started")

    const statusEvents = events.filter(
      (e) => e.type === "answer.status",
    ) as Array<Extract<AnswerStreamEvent, { type: "answer.status" }>>
    expect(statusEvents.length).toBeGreaterThanOrEqual(3)
    expect(statusEvents[0].status).toBe("planning")
    expect(statusEvents.some((e) => e.status === "composing")).toBe(true)
    expect(statusEvents.some((e) => e.status === "evaluating")).toBe(true)

    // 终事件
    expect(events[events.length - 1].type).toBe("answer.completed")
  })
})
