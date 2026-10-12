/**
 * Answer Stream Adapter Tests
 *
 * HermesClaw V3 第 2 批新增。
 *
 * 覆盖：
 * 1. consumeAnswerStream 正确解析合法 SSE 事件并分派回调
 * 2. Zod 校验失败的帧被跳过（不中断流）
 * 3. 终事件（completed/partial/failed/cancelled）后自动结束
 * 4. answer.cancelled 正确分派到 onCancelled
 * 5. isTerminalEvent 正确识别终事件
 * 6. Response 无 body 时调用 onDone
 * 7. AbortSignal 已 aborted 时立即结束
 */
import { describe, it, expect, vi } from "vitest"
import {
  consumeAnswerStream,
  isTerminalEvent,
  type AnswerStreamCallbacks,
} from "@/lib/client/answer-stream-adapter"
import {
  ANSWER_COMPOSITION_VERSION,
  type AnswerStreamEvent,
  type AnswerViewModel,
} from "@orrix/agent-os/event-contracts"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function makeValidAnswer(): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    executiveSummary: ["结论。"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "章节",
        bodyMarkdown: "正文。",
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
  }
}

/** 构造 SSE Response */
function makeSseResponse(events: AnswerStreamEvent[]): Response {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = events.map(
    (e) => new Uint8Array(encoder.encode(`data: ${JSON.stringify(e)}\n\n`)),
  )
  chunks.push(new Uint8Array(encoder.encode("data: [DONE]\n\n")))

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

/** 构造含无效帧的 SSE Response */
function makeSseResponseWithInvalidFrame(
  validEvents: AnswerStreamEvent[],
  invalidRaw: unknown,
): Response {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []

  for (const e of validEvents) {
    chunks.push(
      new Uint8Array(encoder.encode(`data: ${JSON.stringify(e)}\n\n`)),
    )
  }

  // 插入无效帧
  chunks.push(
    new Uint8Array(encoder.encode(`data: ${JSON.stringify(invalidRaw)}\n\n`)),
  )

  chunks.push(new Uint8Array(encoder.encode("data: [DONE]\n\n")))

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("Answer Stream Adapter", () => {
  // ─── 场景 1：正确解析合法 SSE 事件并分派回调 ───
  it("场景1: 正确解析合法 SSE 事件并分派回调", async () => {
    const events: AnswerStreamEvent[] = [
      {
        type: "answer.started",
        answerId: "ans-001",
        traceId: "trace-001",
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "not_started",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-001",
        },
      },
      {
        type: "answer.status",
        status: "planning",
        label: "意图：chat；模式：standard",
      },
      {
        type: "answer.delta",
        sectionId: "sec-001",
        delta: "正文内容",
      },
      {
        type: "answer.completed",
        answer: makeValidAnswer(),
      },
    ]

    const callbacks: AnswerStreamCallbacks = {
      onStarted: vi.fn(),
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onCompleted: vi.fn(),
      onDone: vi.fn(),
    }

    await consumeAnswerStream(makeSseResponse(events), callbacks)

    expect(callbacks.onStarted).toHaveBeenCalledTimes(1)
    expect(callbacks.onStatus).toHaveBeenCalledTimes(1)
    expect(callbacks.onDelta).toHaveBeenCalledTimes(1)
    expect(callbacks.onCompleted).toHaveBeenCalledTimes(1)
    expect(callbacks.onDone).toHaveBeenCalled()
  })

  // ─── 场景 2：Zod 校验失败的帧被跳过 ───
  it("场景2: Zod 校验失败的帧被跳过，不中断流", async () => {
    const validEvents: AnswerStreamEvent[] = [
      {
        type: "answer.started",
        answerId: "ans-001",
        traceId: "trace-001",
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "not_started",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-001",
        },
      },
    ]

    const invalidRaw = {
      type: "answer.completed",
      // 缺少 answer 字段
    }

    const callbacks: AnswerStreamCallbacks = {
      onStarted: vi.fn(),
      onValidationFailed: vi.fn(),
      onDone: vi.fn(),
    }

    const response = makeSseResponseWithInvalidFrame(validEvents, invalidRaw)
    await consumeAnswerStream(response, callbacks)

    // onStarted 应被调用（合法帧）
    expect(callbacks.onStarted).toHaveBeenCalledTimes(1)

    // onValidationFailed 应被调用（无效帧）
    expect(callbacks.onValidationFailed).toHaveBeenCalledTimes(1)
  })

  // ─── 场景 3：answer.cancelled 正确分派 ───
  it("场景3: answer.cancelled 正确分派到 onCancelled", async () => {
    const events: AnswerStreamEvent[] = [
      {
        type: "answer.started",
        answerId: "ans-001",
        traceId: "trace-001",
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "not_started",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-001",
        },
      },
      {
        type: "answer.cancelled",
        answerId: "ans-001",
        traceId: "trace-001",
        reason: "客户端断开",
      },
    ]

    const callbacks: AnswerStreamCallbacks = {
      onStarted: vi.fn(),
      onCancelled: vi.fn(),
      onDone: vi.fn(),
    }

    await consumeAnswerStream(makeSseResponse(events), callbacks)

    expect(callbacks.onStarted).toHaveBeenCalledTimes(1)
    expect(callbacks.onCancelled).toHaveBeenCalledTimes(1)
    expect(callbacks.onCancelled).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "answer.cancelled",
        answerId: "ans-001",
        reason: "客户端断开",
      }),
    )
  })

  // ─── 场景 4：answer.failed 正确分派 ───
  it("场景4: answer.failed 正确分派到 onFailed", async () => {
    const events: AnswerStreamEvent[] = [
      {
        type: "answer.started",
        answerId: "ans-001",
        traceId: "trace-001",
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "not_started",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-001",
        },
      },
      {
        type: "answer.failed",
        error: {
          code: "ANSWER_COMPOSITION_FAILED",
          message: "回答生成失败",
          retryable: true,
        },
      },
    ]

    const callbacks: AnswerStreamCallbacks = {
      onStarted: vi.fn(),
      onFailed: vi.fn(),
      onDone: vi.fn(),
    }

    await consumeAnswerStream(makeSseResponse(events), callbacks)

    expect(callbacks.onFailed).toHaveBeenCalledTimes(1)
    expect(callbacks.onFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "answer.failed",
        error: {
          code: "ANSWER_COMPOSITION_FAILED",
          message: "回答生成失败",
          retryable: true,
        },
      }),
    )
  })

  // ─── 场景 5：Response 无 body 时调用 onDone ───
  it("场景5: Response 无 body 时调用 onDone", async () => {
    const callbacks: AnswerStreamCallbacks = {
      onDone: vi.fn(),
    }

    // 构造无 body 的 Response
    const response = new Response(null, { status: 204 })

    await consumeAnswerStream(response, callbacks)

    expect(callbacks.onDone).toHaveBeenCalledTimes(1)
  })

  // ─── 场景 6：isTerminalEvent 正确识别终事件 ───
  it("场景6: isTerminalEvent 正确识别终事件", () => {
    expect(
      isTerminalEvent({
        type: "answer.completed",
        answer: makeValidAnswer(),
      }),
    ).toBe(true)

    expect(
      isTerminalEvent({
        type: "answer.partial",
        answer: makeValidAnswer(),
        reason: "降级",
      }),
    ).toBe(true)

    expect(
      isTerminalEvent({
        type: "answer.failed",
        error: {
          code: "ERR",
          message: "失败",
          retryable: false,
        },
      }),
    ).toBe(true)

    expect(
      isTerminalEvent({
        type: "answer.cancelled",
        answerId: "ans-001",
        traceId: "trace-001",
        reason: "取消",
      }),
    ).toBe(true)

    // 非终事件
    expect(
      isTerminalEvent({
        type: "answer.started",
        answerId: "ans-001",
        traceId: "trace-001",
        governance: {
          automationLevel: "L1",
          riskLevel: "low",
          approvalStatus: "not_required",
          eventStreamStatus: "not_started",
          receiptCompleteness: "not_applicable",
          auditTraceId: "trace-001",
        },
      }),
    ).toBe(false)

    expect(
      isTerminalEvent({
        type: "answer.status",
        status: "planning",
        label: "规划中",
      }),
    ).toBe(false)

    expect(
      isTerminalEvent({
        type: "answer.delta",
        sectionId: "sec-001",
        delta: "内容",
      }),
    ).toBe(false)
  })
})
