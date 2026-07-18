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

import { useState, useCallback, useRef, useReducer } from "react"
import {
  consumeAnswerStream,
  fetchAnswerSnapshot,
} from "@/lib/client/answer-stream-adapter"
import type { AnswerStreamEvent, AnswerViewModel } from "@hermesclaw/event-contracts"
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
        lastEventAt: now,
      }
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
        label: "部分完成",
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
          // CHAT-P0-OBSERVABILITY：从错误体提取 traceId 并拼接到 message，
          // 让用户在失败时能看到追踪标识（原逻辑仅显示 status code，无法溯源）。
          const errBody = await response.json().catch(() => ({}))
          const traceId =
            typeof errBody.traceId === "string" ? errBody.traceId : null
          const baseMessage =
            errBody.message ?? `请求失败（${response.status}）`
          const err = {
            code: errBody.error ?? "REQUEST_FAILED",
            message: traceId
              ? `${baseMessage} · traceId: ${traceId}`
              : baseMessage,
            retryable: response.status >= 500,
          }
          setError(err)
          dispatch({ type: "FAILED", error: err })
          return null
        }

        // CHAT-P0-OBSERVABILITY：原 503 dead code 已删除。
        // `!response.ok` 已覆盖 503（FEATURE_DISABLED），原分支永远不会到达，
        // 保留只会制造"503 有特殊处理"的错觉。

        let finalAnswer: AnswerViewModel | null = null
        // CHAT-P0-OBSERVABILITY：局部变量跟踪 traceId/answerId，
        // 因为 useReducer 的 state 在 dispatch 后不立即更新，
        // 流结束时读 state.traceId 会得到 null（初始值）。
        let localTraceId: string | null = null
        let localAnswerId: string | null = null

        // CHAT-P0-OBSERVABILITY：非 SSE content-type 显式失败。
        // 原逻辑直接调用 consumeAnswerStream，若响应是 JSON 错误体（非 SSE），
        // parseSSEStream 找不到 `data: ` 前缀会静默结束，finalAnswer=null，
        // 流结束分支又仅标记 recoverable，导致用户看到永久 planning 卡片。
        const responseContentType =
          response.headers.get("content-type") || ""
        if (!responseContentType.includes("text/event-stream")) {
          const err = {
            code: "UNEXPECTED_CONTENT_TYPE",
            message: `响应非 SSE 流（content-type: ${responseContentType || "unknown"}）`,
            retryable: false,
          }
          setError(err)
          dispatch({ type: "FAILED", error: err })
          return null
        }

        await consumeAnswerStream(
          response,
          {
            onStarted: (e) => {
              localTraceId = e.traceId
              localAnswerId = e.answerId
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
            onCompleted: (e) => {
              finalAnswer = e.answer
              setAnswer(e.answer)
              dispatch({ type: "COMPLETED", answer: e.answer })
            },
            onPartial: (e) => {
              finalAnswer = e.answer
              setAnswer(e.answer)
              dispatch({ type: "PARTIAL", answer: e.answer })
            },
            onFailed: (e) => {
              setError(e.error)
              dispatch({ type: "FAILED", error: e.error })
            },
            onCancelled: (e) => {
              dispatch({
                type: "CANCELLED",
                answerId: e.answerId,
                traceId: e.traceId,
                reason: e.reason,
              })
            },
            onValidationFailed: (raw, errors) => {
              if (process.env.NODE_ENV === "development") {
                // eslint-disable-next-line no-console
                console.warn("[useAnswerRuntimeStream] SSE 帧校验失败", {
                  errors: errors.slice(0, 3),
                })
              }
            },
          },
          controller.signal,
        )

        // CHAT-P0-OBSERVABILITY：流结束但未收到终事件 → 显式失败。
        // 旧逻辑仅在 answerId 存在时标记 recoverable，answerId 不存在时静默通过，
        // 导致 optimistic AnswerCardMessage 停在 planning 阶段，用户看不到任何失败提示。
        // 新逻辑：无条件 dispatch FAILED 让 UI 显示 AnswerErrorCard；
        //         若 answerId 已建立，额外标记 recoverable 保留恢复能力。
        if (!finalAnswer && !controller.signal.aborted) {
          const traceIdSuffix = localTraceId
            ? ` · traceId: ${localTraceId}`
            : ""
          const err = {
            code: "STREAM_TERMINATED_WITHOUT_RESULT",
            message: `流提前结束，未收到完成事件${traceIdSuffix}`,
            retryable: true,
          }
          setError(err)
          dispatch({ type: "FAILED", error: err })
          if (localAnswerId) {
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
    [state.answerId],
  )

  const cancel = useCallback(() => {
    abortControllerRef.current?.abort()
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
