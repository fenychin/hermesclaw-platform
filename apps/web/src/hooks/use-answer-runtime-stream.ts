/**
 * useAnswerRuntimeStream — Answer Runtime SSE 流式状态 Hook
 *
 * HermesClaw V3 第 3 批新增。
 * 域：UI Projection — 管理前端流式状态，不裁决治理。
 *
 * 职责：
 * 1. 调用 POST /api/conversations/respond 并消费 SSE
 * 2. 将 AnswerStreamEvent 转换为 AnswerStreamUiState
 * 3. 支持 AbortSignal 取消
 * 4. 支持 SSE 中断后恢复（GET 快照查询）
 *
 * 禁止：
 * - 在 hook 内决定风险、回答状态或质量分
 * - 在 hook 内构造 AnswerViewModel
 * - 在 hook 内伪造 governance / evidence
 */
"use client"

import { useState, useCallback, useRef, useReducer, useEffect } from "react"
import {
  consumeAnswerStream,
  fetchAnswerSnapshot,
} from "@/lib/client/answer-stream-adapter"
import type { AnswerStreamEvent, AnswerViewModel } from "@orrix/agent-os/event-contracts"
import {
  createInitialStreamState,
  type AnswerStreamUiState,
} from "@/types/answer-ui"

// ============================================================
// Reducer
// ============================================================

type StreamAction =
  | { type: "RESET" }
  | { type: "STARTED"; answerId: string; traceId: string; governance: AnswerStreamUiState["traceId"] extends string ? never : Record<string, unknown> }
  | { type: "STATUS"; phase: string; label: string }
  | { type: "DELTA"; sectionId: string; delta: string }
  | { type: "REASONING"; delta: string }
  | { type: "COMPLETED"; answer: AnswerViewModel }
  | { type: "PARTIAL"; answer: AnswerViewModel }
  | { type: "FAILED"; error: { code: string; message: string; retryable: boolean } }
  | { type: "CANCELLED"; answerId: string; traceId: string; reason: string }
  | { type: "RECOVERING" }
  | { type: "SET_RECOVERABLE"; recoverable: boolean }

function streamReducer(state: AnswerStreamUiState, action: StreamAction): AnswerStreamUiState {
  const now = new Date()

  switch (action.type) {
    case "RESET":
      return createInitialStreamState()

    case "STARTED":
      return {
        ...state,
        phase: "planning",
        label: "已接收请求",
        answerId: action.answerId,
        traceId: action.traceId,
        startedAt: now,
        lastEventAt: now,
        recoverable: false,
      }

    case "STATUS": {
      // 映射 answer.status 事件到 phase
      const phaseMap: Record<string, AnswerStreamUiState["phase"]> = {
        planning: "planning",
        approval_required: "approval_required",
        composing: "composing",
        evaluating: "evaluating",
        completed: "completed",
        partial: "partial",
        failed: "failed",
      }
      return {
        ...state,
        phase: phaseMap[action.phase] ?? state.phase,
        label: action.label,
        lastEventAt: now,
      }
    }

    case "DELTA": {
      // 确保 phase 至少是 composing
      const phase = state.phase === "planning" ? "composing" : state.phase
      const existingDelta = state.deltaBySection[action.sectionId] ?? ""
      return {
        ...state,
        phase,
        deltaBySection: {
          ...state.deltaBySection,
          [action.sectionId]: existingDelta + action.delta,
        },
        activeSectionId: action.sectionId,
        lastEventAt: now,
      }
    }

    case "REASONING":
      // 思考过程累积：仅追加临时 reasoning，不改变 phase/label
      return {
        ...state,
        reasoning: state.reasoning + action.delta,
        lastEventAt: now,
      }

    case "COMPLETED":
      return {
        ...state,
        phase: "completed",
        label: "已完成",
        deltaBySection: {}, // 清除临时 delta
        lastEventAt: now,
        recoverable: false,
      }

    case "PARTIAL":
      return {
        ...state,
        phase: "partial",
        // 修复 v2：partial 阶段用业务语言提示用户，避免暴露内部状态。
        // 真实原因已写入 AnswerViewModel.quality.issues，UI 投影层不泄露。
        label: "已生成部分内容，部分能力需要其他通道完成",
        deltaBySection: {},
        lastEventAt: now,
        recoverable: false,
      }

    case "FAILED":
      return {
        ...state,
        phase: "failed",
        label: "生成失败",
        error: action.error,
        deltaBySection: {},
        lastEventAt: now,
        recoverable: false,
      }

    case "CANCELLED":
      return {
        ...state,
        phase: "cancelled",
        label: "已取消",
        deltaBySection: {},
        lastEventAt: now,
        recoverable: false,
      }

    case "RECOVERING":
      return {
        ...state,
        phase: "recovering",
        label: "正在恢复",
        lastEventAt: now,
      }

    case "SET_RECOVERABLE":
      return {
        ...state,
        recoverable: action.recoverable,
      }

    default:
      return state
  }
}

// ============================================================
// Hook
// ============================================================

export interface UseAnswerRuntimeStreamResult {
  /** 当前流式状态 */
  state: AnswerStreamUiState
  /** 最终 AnswerViewModel（收到 completed/partial 后填充） */
  answer: AnswerViewModel | null
  /** 是否正在流式 */
  isStreaming: boolean
  /** 是否发生错误 */
  error: { code: string; message: string; retryable: boolean } | null
  /**
   * 发送回答请求并消费 SSE 流
   * @returns 最终 AnswerViewModel 或 null（失败/取消时）
   */
  respond: (params: {
    conversationId: string
    userQuery: string
    requestId: string
    selectedModelId?: string
    answerModeHint?: string
  }) => Promise<AnswerViewModel | null>
  /** 取消当前请求 */
  cancel: () => void
  /** 恢复已保存的回答快照 */
  recover: (requestId: string) => Promise<AnswerViewModel | null>
  /** 重置状态 */
  reset: () => void
}

export function useAnswerRuntimeStream(): UseAnswerRuntimeStreamResult {
  const [state, dispatch] = useReducer(streamReducer, createInitialStreamState())
  const [answer, setAnswer] = useState<AnswerViewModel | null>(null)
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState<UseAnswerRuntimeStreamResult["error"]>(null)

  const abortControllerRef = useRef<AbortController | null>(null)

  // P3⑪：reasoning 高频事件 RAF 节流（对齐 legacy useChat 的合并模式）。
  // reasoning 帧可能比正文 delta 密集得多；每帧直接 dispatch 会造成
  // reducer 空转 + AnswerStreamCard 连锁重渲染。缓冲后同帧合并为一次更新。
  const reasoningBufferRef = useRef("")
  const reasoningRafIdRef = useRef<number | null>(null)

  const flushReasoningBuffer = useCallback(() => {
    reasoningRafIdRef.current = null
    const buffered = reasoningBufferRef.current
    if (!buffered) return
    reasoningBufferRef.current = ""
    dispatch({ type: "REASONING", delta: buffered })
  }, [])

  const queueReasoningDelta = useCallback(
    (delta: string) => {
      reasoningBufferRef.current += delta
      if (reasoningRafIdRef.current !== null) return
      if (typeof window === "undefined") {
        flushReasoningBuffer()
        return
      }
      reasoningRafIdRef.current = window.requestAnimationFrame(flushReasoningBuffer)
    },
    [flushReasoningBuffer],
  )

  // 终事件（completed/partial/failed/cancelled）同步 flush，保证最终状态
  // 不残留 buffer；新请求开始（RESET）也清空，避免上一轮内容串扰。
  const flushReasoningBefore = useCallback(() => {
    if (reasoningRafIdRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(reasoningRafIdRef.current)
    }
    flushReasoningBuffer()
  }, [flushReasoningBuffer])

  // 卸载清理：防止卸载后 RAF 仍触发 dispatch（React 18 对卸载组件 dispatch 静默
  // 忽略，但 RAF 句柄本身应当释放）
  useEffect(() => {
    return () => {
      if (reasoningRafIdRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(reasoningRafIdRef.current)
        reasoningRafIdRef.current = null
      }
      reasoningBufferRef.current = ""
    }
  }, [])

  const respond = useCallback(
    async (params: {
      conversationId: string
      userQuery: string
      requestId: string
      selectedModelId?: string
      answerModeHint?: string
    }): Promise<AnswerViewModel | null> => {
      // 创建 AbortController
      const controller = new AbortController()
      abortControllerRef.current = controller

      // 新请求：清掉上一轮残留的 reasoning 缓冲，避免内容串扰
      reasoningBufferRef.current = ""

      dispatch({ type: "RESET" })
      setAnswer(null)
      setError(null)
      setIsStreaming(true)

      try {
        const response = await fetch("/api/conversations/respond", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: params.conversationId,
            userQuery: params.userQuery,
            requestId: params.requestId,
            selectedModelId: params.selectedModelId,
            answerModeHint: params.answerModeHint,
          }),
          signal: controller.signal,
        })

        if (!response.ok) {
          const errBody = await response.json().catch(() => ({}))
          // 修复 v2：识别 426 + Link 头的"显式降级"信号，
          // 与 5xx 不可重试区分开。
          const isFallbackSignal = response.status === 426
          const err = {
            code: errBody.error ?? (isFallbackSignal ? "FALLBACK_TO_LEGACY" : "REQUEST_FAILED"),
            message: isFallbackSignal
              ? "已自动切换到兼容通道"
              : (errBody.message ?? `请求失败（${response.status}）`),
            retryable: !isFallbackSignal && response.status >= 500,
          }
          setError(err)
          dispatch({ type: "FAILED", error: err })
          return null
        }

        let finalAnswer: AnswerViewModel | null = null

        await consumeAnswerStream(
          response,
          {
            onStarted: (e) => {
              dispatch({
                type: "STARTED",
                answerId: e.answerId,
                traceId: e.traceId,
                governance: {} as never,
              })
            },
            onStatus: (e) => {
              dispatch({
                type: "STATUS",
                phase: e.status,
                label: e.label,
              })
            },
            onDelta: (e) => {
              dispatch({
                type: "DELTA",
                sectionId: e.sectionId,
                delta: e.delta,
              })
            },
            onReasoning: (e) => {
              queueReasoningDelta(e.delta)
            },
            onCompleted: (e) => {
              flushReasoningBefore()
              finalAnswer = e.answer
              setAnswer(e.answer)
              dispatch({ type: "COMPLETED", answer: e.answer })
            },
            onPartial: (e) => {
              flushReasoningBefore()
              finalAnswer = e.answer
              setAnswer(e.answer)
              dispatch({ type: "PARTIAL", answer: e.answer })
            },
            onFailed: (e) => {
              flushReasoningBefore()
              setError(e.error)
              dispatch({ type: "FAILED", error: e.error })
            },
            onCancelled: (e) => {
              flushReasoningBefore()
              dispatch({
                type: "CANCELLED",
                answerId: e.answerId,
                traceId: e.traceId,
                reason: e.reason,
              })
            },
            onValidationFailed: (raw, errors) => {
              if (process.env.NODE_ENV === "development") {
                 
                console.warn("[useAnswerRuntimeStream] SSE 帧校验失败", {
                  errors: errors.slice(0, 3),
                })
              }
            },
          },
          controller.signal,
        )

        // 如果流结束但没有终事件，标记为可恢复
        if (!finalAnswer && !controller.signal.aborted) {
          if (state.answerId) {
            dispatch({ type: "SET_RECOVERABLE", recoverable: true })
          }
        }

        return finalAnswer
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          // 用户取消，不视为错误
          return null
        }

        const err = {
          code: "STREAM_ERROR",
          message: e instanceof Error ? e.message.slice(0, 200) : "未知错误",
          retryable: true,
        }
        setError(err)
        dispatch({ type: "FAILED", error: err })
        return null
      } finally {
        setIsStreaming(false)
        abortControllerRef.current = null
      }
    },
    [state.answerId, queueReasoningDelta, flushReasoningBefore],
  )

  const cancel = useCallback(() => {
    abortControllerRef.current?.abort()
    // 修复：直接复位 isStreaming，不依赖 abort 触发的 finally。
    // 否则 abort 时若 fetch 已自然结束 / 存在竞态，isStreaming 会永久卡 true。
    setIsStreaming(false)
  }, [])

  const recover = useCallback(async (requestId: string): Promise<AnswerViewModel | null> => {
    dispatch({ type: "RECOVERING" })

    try {
      const snapshot = await fetchAnswerSnapshot(requestId)
      if (snapshot?.answerViewModel) {
        setAnswer(snapshot.answerViewModel)
        if (snapshot.status === "completed") {
          dispatch({ type: "COMPLETED", answer: snapshot.answerViewModel })
        } else {
          dispatch({ type: "PARTIAL", answer: snapshot.answerViewModel })
        }
        return snapshot.answerViewModel
      }

      const err = {
        code: "RECOVERY_FAILED",
        message: "未找到对应的回答快照",
        retryable: false,
      }
      setError(err)
      dispatch({ type: "FAILED", error: err })
      return null
    } catch (e) {
      const err = {
        code: "RECOVERY_ERROR",
        message: e instanceof Error ? e.message.slice(0, 200) : "恢复失败",
        retryable: true,
      }
      setError(err)
      dispatch({ type: "FAILED", error: err })
      return null
    }
  }, [])

  const reset = useCallback(() => {
    dispatch({ type: "RESET" })
    setAnswer(null)
    setError(null)
    setIsStreaming(false)
  }, [])

  return {
    state,
    answer,
    isStreaming,
    error,
    respond,
    cancel,
    recover,
    reset,
  }
}
