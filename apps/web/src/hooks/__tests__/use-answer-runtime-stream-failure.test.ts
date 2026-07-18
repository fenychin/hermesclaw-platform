// @vitest-environment jsdom
/**
 * CHAT-P0-OBSERVABILITY: useAnswerRuntimeStream 失败可见性回归测试
 *
 * 验收标准:
 * - 503 不会导致空白对话（error + state.phase=failed）
 * - 非 SSE content-type 不静默完成（UNEXPECTED_CONTENT_TYPE）
 * - 空 SSE 流不生成空 assistant message（STREAM_TERMINATED_WITHOUT_RESULT）
 * - 无终事件不静默标记 recoverable（STREAM_TERMINATED_WITHOUT_RESULT + traceId）
 * - 网络错误有明确失败状态（STREAM_ERROR）
 *
 * 对应 A-J 计划 H 节"失败后的回滚/降级路径"中的 answer runtime 列。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useAnswerRuntimeStream } from "../use-answer-runtime-stream"

// Mock fetch
const fetchMock = vi.fn()
global.fetch = fetchMock as unknown as typeof fetch

beforeEach(() => {
  fetchMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 创建 SSE ReadableStream，按序写入事件后关闭。
 * @param events SSE 事件对象数组
 * @param includeDone 是否追加 `data: [DONE]`（默认 true）
 */
function createSseStream(
  events: object[],
  includeDone = true,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        )
      }
      if (includeDone) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      }
      controller.close()
    },
  })
}

/** 创建立即关闭的空流（模拟空 SSE body） */
function createEmptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close()
    },
  })
}

describe("CHAT-P0-OBSERVABILITY: useAnswerRuntimeStream 失败可见性", () => {
  it("503 → error.code=FEATURE_DISABLED, message 含 traceId, state.phase=failed", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "FEATURE_DISABLED",
          message: "回答运行时 V1 未启用",
          traceId: "trace-503-test",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json" },
        },
      ),
    )

    const { result } = renderHook(() => useAnswerRuntimeStream())

    await act(async () => {
      await result.current.respond({
        conversationId: "conv-1",
        userQuery: "test query",
        requestId: "req-503",
      })
    })

    expect(result.current.error).not.toBeNull()
    expect(result.current.error!.code).toBe("FEATURE_DISABLED")
    expect(result.current.error!.message).toContain("trace-503-test")
    expect(result.current.state.phase).toBe("failed")
    expect(result.current.isStreaming).toBe(false)
  })

  it("非 SSE content-type → error.code=UNEXPECTED_CONTENT_TYPE, state.phase=failed", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ unexpected: "json" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    )

    const { result } = renderHook(() => useAnswerRuntimeStream())

    await act(async () => {
      await result.current.respond({
        conversationId: "conv-1",
        userQuery: "test query",
        requestId: "req-json",
      })
    })

    expect(result.current.error).not.toBeNull()
    expect(result.current.error!.code).toBe("UNEXPECTED_CONTENT_TYPE")
    expect(result.current.state.phase).toBe("failed")
    expect(result.current.isStreaming).toBe(false)
  })

  it("空 SSE 流 → error.code=STREAM_TERMINATED_WITHOUT_RESULT, state.phase=failed", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(createEmptyStream(), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    )

    const { result } = renderHook(() => useAnswerRuntimeStream())

    await act(async () => {
      await result.current.respond({
        conversationId: "conv-1",
        userQuery: "test query",
        requestId: "req-empty",
      })
    })

    expect(result.current.error).not.toBeNull()
    expect(result.current.error!.code).toBe(
      "STREAM_TERMINATED_WITHOUT_RESULT",
    )
    expect(result.current.state.phase).toBe("failed")
    expect(result.current.isStreaming).toBe(false)
  })

  it("无终事件（有 started 无 completed）→ STREAM_TERMINATED_WITHOUT_RESULT + traceId", async () => {
    // CHAT-P0-OBSERVABILITY：governance 必须通过 AnswerGovernanceSchema 校验，
    // 否则 onStarted 不会被调用（仅触发 onValidationFailed dev 警告），
    // localTraceId 永远为 null，断言 "trace-no-terminal" 必然失败。
    // 合法字段集：automationLevel/riskLevel/approvalStatus/eventStreamStatus/
    // receiptCompleteness/auditTraceId（详见 answer-composition.ts）。
    fetchMock.mockResolvedValueOnce(
      new Response(
        createSseStream(
          [
            {
              type: "answer.started",
              answerId: "ans-no-terminal",
              traceId: "trace-no-terminal",
              governance: {
                automationLevel: "L1",
                riskLevel: "low",
                approvalStatus: "not_required",
                eventStreamStatus: "streaming",
                receiptCompleteness: "not_applicable",
                auditTraceId: "trace-no-terminal",
              },
            },
          ],
          false, // 不发 [DONE]，模拟流提前结束
        ),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      ),
    )

    const { result } = renderHook(() => useAnswerRuntimeStream())

    await act(async () => {
      await result.current.respond({
        conversationId: "conv-1",
        userQuery: "test query",
        requestId: "req-no-terminal",
      })
    })

    expect(result.current.error).not.toBeNull()
    expect(result.current.error!.code).toBe(
      "STREAM_TERMINATED_WITHOUT_RESULT",
    )
    expect(result.current.error!.message).toContain("trace-no-terminal")
    expect(result.current.state.phase).toBe("failed")
    expect(result.current.isStreaming).toBe(false)
  })

  it("网络错误 → error.code=STREAM_ERROR, state.phase=failed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Network error"))

    const { result } = renderHook(() => useAnswerRuntimeStream())

    await act(async () => {
      await result.current.respond({
        conversationId: "conv-1",
        userQuery: "test query",
        requestId: "req-network",
      })
    })

    expect(result.current.error).not.toBeNull()
    expect(result.current.error!.code).toBe("STREAM_ERROR")
    expect(result.current.state.phase).toBe("failed")
    expect(result.current.isStreaming).toBe(false)
  })
})
