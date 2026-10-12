/**
 * Answer Stream Adapter —— 客户端 AnswerStreamEvent SSE 适配器
 *
 * HermesClaw V3 第 2 批新增。
 * 域：UI Projection（仅 stream adapter，无视觉变化）。
 *
 * 职责：
 * 1. 消费 /api/conversations/respond 的 SSE ReadableStream
 * 2. 逐帧用 AnswerStreamEventSchema 做 Zod runtime validation
 * 3. 按事件类型分派到类型安全的回调
 * 4. 终事件（completed/partial/failed/cancelled）后自动结束
 * 5. 支持 AbortSignal 取消（客户端断开 → 服务端发送 answer.cancelled）
 * 6. SSE 中断后可基于 requestId 查询最终快照（GET /api/conversations/answers/[requestId]）
 *
 * 禁止：
 * - 在 adapter 内决定回答状态、质量分、风险等级
 * - 在 adapter 内渲染 UI（仅输出事件，由上层 hook/component 决定渲染）
 * - 在 adapter 内直接调用 LLM provider
 * - 在 adapter 内伪造任何 AnswerViewModel 字段
 *
 * 使用示例：
 *   const response = await fetch("/api/conversations/respond", { method: "POST", ... })
 *   await consumeAnswerStream(response, {
 *     onStarted: (e) => setGovernance(e.governance),
 *     onDelta: (e) => appendSectionDelta(e.sectionId, e.delta),
 *     onCompleted: (e) => setAnswer(e.answer),
 *     onFailed: (e) => setError(e.error),
 *     onCancelled: (e) => setCancelled(true),
 *   })
 */
import {
  AnswerStreamEventSchema,
  type AnswerStreamEvent,
  type AnswerStartedEvent,
  type AnswerStatusEvent,
  type AnswerDeltaEvent,
  type AnswerReasoningEvent,
  type AnswerCompletedEvent,
  type AnswerPartialEvent,
  type AnswerFailedEvent,
  type AnswerCancelledEvent,
} from "@orrix/agent-os/event-contracts"
import { parseSSEStream } from "@/lib/sse-parser"
import { logger } from "@/lib/logger"

// ============================================================
// 回调类型定义
// ============================================================

export interface AnswerStreamCallbacks {
  /** answer.started：流开始，携带 governance */
  onStarted?: (event: AnswerStartedEvent) => void
  /** answer.status：阶段状态更新 */
  onStatus?: (event: AnswerStatusEvent) => void
  /** answer.delta：增量内容（按 sectionId 分块） */
  onDelta?: (event: AnswerDeltaEvent) => void
  /** answer.reasoning：思考过程增量（P2 新增，供前端思考折叠卡流式展示） */
  onReasoning?: (event: AnswerReasoningEvent) => void
  /** answer.completed：成功完成 */
  onCompleted?: (event: AnswerCompletedEvent) => void
  /** answer.partial：降级完成 */
  onPartial?: (event: AnswerPartialEvent) => void
  /** answer.failed：失败 */
  onFailed?: (event: AnswerFailedEvent) => void
  /** answer.cancelled：取消（第 2 批新增） */
  onCancelled?: (event: AnswerCancelledEvent) => void
  /** 每帧解析后回调（用于调试 / 全量记录） */
  onEvent?: (event: AnswerStreamEvent) => void
  /** Zod 校验失败时回调（不中断流，跳过该帧） */
  onValidationFailed?: (raw: unknown, errors: string[]) => void
  /** 流自然结束（终事件已收到或 [DONE]） */
  onDone?: () => void
}

// ============================================================
// 终事件类型集合
// ============================================================

const TERMINAL_EVENT_TYPES = new Set<AnswerStreamEvent["type"]>([
  "answer.completed",
  "answer.partial",
  "answer.failed",
  "answer.cancelled",
])

// ============================================================
// 主函数：consumeAnswerStream
// ============================================================

/**
 * 消费 /api/conversations/respond 的 SSE Response。
 *
 * - 逐帧解析并用 AnswerStreamEventSchema 校验
 * - 校验失败的帧跳过（不中断流），调用 onValidationFailed
 * - 收到终事件后自动结束（无需等待 [DONE]）
 * - 支持 AbortSignal 取消
 *
 * @param response fetch 返回的 Response（body 为 SSE ReadableStream）
 * @param callbacks 事件回调
 * @param signal 可选 AbortSignal（客户端取消时触发）
 * @returns Promise<void>，在流结束或取消时 resolve
 */
export async function consumeAnswerStream(
  response: Response,
  callbacks: AnswerStreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    logger.warn("[answer-stream-adapter] Response 没有 body，无法消费 SSE")
    callbacks.onDone?.()
    return
  }

  const reader = response.body.getReader()
  let terminalReceived = false

  // 如果外部 signal 已 aborted，立即取消 reader
  if (signal?.aborted) {
    try {
      await reader.cancel()
    } catch {
      // reader 可能已被释放
    }
    callbacks.onDone?.()
    return
  }

  // 监听外部 signal 取消
  const onAbort = () => {
    try {
      reader.cancel()
    } catch {
      // reader 可能已被释放
    }
  }
  signal?.addEventListener("abort", onAbort)

  try {
    await parseSSEStream(reader, {
      onData: (raw) => {
        // Zod runtime validation
        const parseResult = AnswerStreamEventSchema.safeParse(raw)
        if (!parseResult.success) {
          const errors = parseResult.error.issues.map(
            (i) => `${i.path.join(".")}: ${i.message}`,
          )
          callbacks.onValidationFailed?.(raw, errors)
          return
        }

        const event = parseResult.data
        callbacks.onEvent?.(event)

        // 按类型分派
        switch (event.type) {
          case "answer.started":
            callbacks.onStarted?.(event)
            break
          case "answer.status":
            callbacks.onStatus?.(event)
            break
          case "answer.delta":
            callbacks.onDelta?.(event)
            break
          case "answer.reasoning":
            callbacks.onReasoning?.(event)
            break
          case "answer.completed":
            callbacks.onCompleted?.(event)
            terminalReceived = true
            break
          case "answer.partial":
            callbacks.onPartial?.(event)
            terminalReceived = true
            break
          case "answer.failed":
            callbacks.onFailed?.(event)
            terminalReceived = true
            break
          case "answer.cancelled":
            callbacks.onCancelled?.(event)
            terminalReceived = true
            break
        }
      },
      onDone: () => {
        callbacks.onDone?.()
      },
    })
  } finally {
    signal?.removeEventListener("abort", onAbort)

    // 如果流结束但未收到终事件（可能 SSE 中断），也调用 onDone
    if (!terminalReceived) {
      callbacks.onDone?.()
    }
  }
}

// ============================================================
// 快照恢复：SSE 中断后查询最终回答
// ============================================================

/**
 * 基于 requestId 查询已持久化的回答快照。
 *
 * 用途：SSE 中断后客户端可调用此函数获取最终 AnswerViewModel。
 *
 * @param requestId 客户端幂等键
 * @returns 快照记录或 null（不存在 / 跨 workspace）
 */
export async function fetchAnswerSnapshot(requestId: string): Promise<{
  answerViewModel: AnswerCompletedEvent["answer"]
  status: string
  traceId: string
  answerId: string
} | null> {
  try {
    const response = await fetch(
      `/api/conversations/answers/${encodeURIComponent(requestId)}`,
      { method: "GET" },
    )

    if (!response.ok) {
      return null
    }

    const json = (await response.json()) as {
      success: boolean
      data?: {
        answerViewModel: AnswerCompletedEvent["answer"]
        status: string
        traceId: string
        answerId: string
      }
    }

    if (!json.success || !json.data) {
      return null
    }

    return json.data
  } catch (error) {
    logger.warn("[answer-stream-adapter] 快照查询失败", {
      requestId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return null
  }
}

// ============================================================
// 辅助：判断事件是否为终事件
// ============================================================

/**
 * 判断 AnswerStreamEvent 是否为终事件。
 *
 * 终事件类型：answer.completed / answer.partial / answer.failed / answer.cancelled
 */
export function isTerminalEvent(event: AnswerStreamEvent): boolean {
  return TERMINAL_EVENT_TYPES.has(event.type)
}
