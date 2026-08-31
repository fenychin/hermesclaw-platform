/**
 * useConversationAnswerRuntime — 对话级 Answer Runtime 管理 Hook
 *
 * HermesClaw V3 第 3 批新增。
 * 域：UI Projection — 管理对话级消息和发送流程。
 *
 * 职责：
 * 1. 管理 AnswerCardMessage[] + LegacyChatMessage[] 统一为 ConversationRenderableMessage[]
 * 2. 发送时创建 optimistic 用户消息 + AnswerCardMessage
 * 3. 调用 useAnswerRuntimeStream.respond() 并更新对应 AnswerCardMessage
 * 4. requestId 使用 crypto.randomUUID()
 * 5. optimistic assistant message 使用临时 client-answer-${requestId} ID
 * 6. 收到真实 answerId 后稳定映射到同一 React key，不重复插入
 * 7. 同一次发送只进入一个路径（/api/chat 或 /api/conversations/respond）
 *
 * 禁止：
 * - 同时调用 /api/chat 和 /api/conversations/respond
 * - 在前端构造 AnswerViewModel
 * - 在前端 append 自定义 governance
 * - 清空用户输入、历史消息或已持久化 AnswerRun
 */
"use client"

import { useState, useCallback, useMemo, useRef, useEffect } from "react"
import { useAnswerRuntimeStream } from "./use-answer-runtime-stream"
import { getAnswerRuntimeGate } from "@/lib/answer-runtime-gate"
import { apiClient } from "@/lib/api-client"
import {
  createPlanningStreamState,
  type AnswerCardMessage,
  type LegacyChatMessage,
  type ConversationRenderableMessage,
} from "@/types/answer-ui"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface UseConversationAnswerRuntimeResult {
  /** 统一可渲染消息数组 */
  renderableMessages: ConversationRenderableMessage[]
  /** 新 Answer Runtime 是否启用 */
  isEnabled: boolean
  /** 是否正在流式 */
  isStreaming: boolean
  /** 当前流式错误 */
  error: { code: string; message: string; retryable: boolean } | null
  /** 当前活跃的 answerId（流式中） */
  activeAnswerId: string | null
  /** 当前活跃的 requestId */
  activeRequestId: string | null
  /**
   * 发送消息（新 Answer Runtime 路径）
   * 创建 optimistic 用户消息 + AnswerCardMessage，调用 SSE
   * @returns 最终 AnswerViewModel 或 null
   */
  sendMessage: (params: {
    conversationId: string
    userQuery: string
    selectedModelId?: string
  }) => Promise<AnswerViewModel | null>
  /** 取消当前流式 */
  cancel: () => void
  /** 恢复回答快照 */
  recover: (requestId: string) => Promise<AnswerViewModel | null>
  /** 重置状态 */
  reset: () => void
  /** 清空消息 */
  clearMessages: () => void
  /** 从旧 useChat 的 Message[] 加载历史消息 */
  loadLegacyMessages: (messages: LegacyChatMessage[]) => void
  /** 当前持久化会话 ID（供报告镜像推送前查重） */
  conversationId: string | null
  /**
   * 直接推送 legacy assistant 消息（绕过 LLM 二次加工）。
   * 用于深度研究报告等需要保留完整章节结构的场景。
   * 若提供 userContent，先推送 user 消息再推送 assistant 消息。
   */
  addAssistantMessage: (content: string, userContent?: string) => Promise<LegacyChatMessage | null>
  /**
   * Persist and render only the user turn. Long-running progress belongs to a
   * temporary task card, not to a permanent assistant Markdown message.
   */
  addUserMessage: (content: string) => Promise<LegacyChatMessage | null>
}

export function useConversationAnswerRuntime(
  conversationId: string | null,
): UseConversationAnswerRuntimeResult {
  // conversationId 保留参数位以维持 API 稳定，实际由 sendMessage 传入
  void conversationId
  const gate = useMemo(() => getAnswerRuntimeGate(), [])
  const [messages, setMessages] = useState<ConversationRenderableMessage[]>([])
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const stream = useAnswerRuntimeStream()

  // 修复（深度研究报告丢失 bug）：维护 conversationIdRef，供 addAssistantMessage
  // 在 sendMessage 之外被调用时（如深度研究最终报告推送）持久化 legacy 消息。
  // 之前 addAssistantMessage 完全不持久化，导致刷新/切页后报告永久丢失。
  const conversationIdRef = useRef<string | null>(conversationId)
  useEffect(() => {
    conversationIdRef.current = conversationId
  }, [conversationId])

  const sendMessage = useCallback(
    async (params: {
      conversationId: string
      userQuery: string
      selectedModelId?: string
    }): Promise<AnswerViewModel | null> => {
      if (!gate.enabled) {
        return null
      }

      // 生成 requestId
      const requestId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`
      setActiveRequestId(requestId)

      // 创建 optimistic 用户消息
      const userMessage: LegacyChatMessage = {
        kind: "legacy-chat",
        id: `user-${requestId}`,
        role: "user",
        content: params.userQuery,
        timestamp: new Date(),
      }

      // 创建 optimistic AnswerCardMessage（answer 为 undefined，stream 为 planning）
      const optimisticAnswerId = `client-answer-${requestId}`
      const answerCard: AnswerCardMessage = {
        kind: "answer-runtime",
        answerId: optimisticAnswerId,
        conversationId: params.conversationId,
        messageId: `msg-${requestId}`,
        stream: createPlanningStreamState(),
        createdAt: new Date(),
        userQuerySummary: params.userQuery.slice(0, 200),
      }

      // 追加到消息列表
      setMessages((prev) => [...prev, userMessage, answerCard])

      // 调用 SSE
      const result = await stream.respond({
        conversationId: params.conversationId,
        userQuery: params.userQuery,
        requestId,
        selectedModelId: params.selectedModelId,
      })

      // 更新 AnswerCardMessage
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.kind !== "answer-runtime") return msg
          if (msg.answerId !== optimisticAnswerId) return msg

          // 如果收到真实 answerId，更新它
          const realAnswerId = stream.state.answerId ?? optimisticAnswerId

          return {
            ...msg,
            answerId: realAnswerId,
            answer: result ?? undefined,
            stream: stream.state,
          }
        }),
      )

      return result
    },
    [gate.enabled, stream],
  )

  const cancel = useCallback(() => {
    stream.cancel()
  }, [stream])

  const recover = useCallback(
    async (requestId: string): Promise<AnswerViewModel | null> => {
      const result = await stream.recover(requestId)

      // 更新对应的 AnswerCardMessage
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.kind !== "answer-runtime") return msg

          // 匹配 requestId 对应的 optimistic answerId
          const optimisticId = `client-answer-${requestId}`
          const realId = stream.state.answerId

          if (
            msg.answerId === optimisticId ||
            (realId && msg.answerId === realId)
          ) {
            return {
              ...msg,
              answer: result ?? undefined,
              stream: stream.state,
            }
          }

          return msg
        }),
      )

      return result
    },
    [stream],
  )

  const reset = useCallback(() => {
    stream.reset()
    setActiveRequestId(null)
  }, [stream])

  const clearMessages = useCallback(() => {
    setMessages([])
    stream.reset()
    setActiveRequestId(null)
  }, [stream])

  const loadLegacyMessages = useCallback(
    (legacyMessages: LegacyChatMessage[]) => {
      setMessages(legacyMessages)
    },
    [],
  )

  /**
   * 直接推送 legacy assistant 消息（绕过 LLM 二次加工）。
   *
   * 用于深度研究报告等需要保留完整章节结构的场景：
   * - ## 研究方法 / ## 研究局限性 章节
   * - ### 社交媒体抓取统计 段落
   * - Mermaid 图表 / 表格 / [n] 交叉引用
   *
   * 将消息作为 LegacyChatMessage 推到 renderableMessages，
   * ConversationArea 按 kind="legacy-chat" 渲染（MarkdownRenderer）。
   *
   * 修复（深度研究报告丢失 bug）：同步持久化到后端 ConversationMessage 表。
   * 之前仅更新 React state，导致用户刷新页面或从【最近】列表返回查找时
   * 深度研究最终报告永久丢失（连进度消息也丢失）。
   */
  const addAssistantMessage = useCallback(
    async (content: string, userContent?: string): Promise<LegacyChatMessage | null> => {
      const ts = new Date()
      const rand = Math.random().toString(36).slice(2)
      const newMessages: LegacyChatMessage[] = []

      if (userContent) {
        newMessages.push({
          kind: "legacy-chat",
          id: `legacy-user-${ts.getTime()}-${rand}`,
          role: "user",
          content: userContent.trim(),
          timestamp: ts,
        })
      }

      const assistantMessage: LegacyChatMessage = {
        kind: "legacy-chat",
        id: `legacy-assistant-${ts.getTime()}-${rand}`,
        role: "assistant",
        content,
        timestamp: new Date(ts.getTime() + 1),
      }
      newMessages.push(assistantMessage)

      setMessages((prev) => [...prev, ...newMessages])

      // 持久化到后端：深度研究进度消息、最终报告、错误消息都需要落库，
      // 否则用户刷新页面或从【最近】返回查找时报告会永久丢失。
      // 关键：必须 await 持久化完成再返回，否则调用方立刻刷新页面会导致
      // 进行中的 fetch 被中止（"Failed to fetch"），报告仍然丢失。
      const convId = conversationIdRef.current
      if (convId) {
        const safeUser = userContent?.trim() || ""
        const safeAssistant = content || "（空）"
        try {
          if (safeUser) {
            await apiClient.addMessage(convId, "user", safeUser)
          }
          await apiClient.addMessage(
            convId,
            "assistant",
            safeAssistant,
            undefined,
            { taskId: null, workflowRunId: null, traceId: null },
          )
          window.dispatchEvent(new CustomEvent("conversation-saved"))
        } catch (err) {
          console.error(
            "[useConversationAnswerRuntime] addAssistantMessage 持久化失败",
            err,
          )
        }
      }

      return assistantMessage
    },
    [],
  )

  const addUserMessage = useCallback(
    async (content: string): Promise<LegacyChatMessage | null> => {
      const safeContent = content.trim()
      if (!safeContent) return null

      const userMessage: LegacyChatMessage = {
        kind: "legacy-chat",
        id: `legacy-user-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        content: safeContent,
        timestamp: new Date(),
      }
      setMessages((prev) => [...prev, userMessage])

      const convId = conversationIdRef.current
      if (convId) {
        try {
          await apiClient.addMessage(convId, "user", safeContent)
          window.dispatchEvent(new CustomEvent("conversation-saved"))
        } catch (err) {
          console.error(
            "[useConversationAnswerRuntime] addUserMessage 持久化失败",
            err,
          )
        }
      }

      return userMessage
    },
    [],
  )

  // 实时更新流式中的 AnswerCardMessage
  // 当 stream.state 变化时，更新对应的 optimistic card
  const renderableMessages = useMemo(() => {
    if (!stream.isStreaming && !stream.state.answerId) {
      return messages
    }

    const optimisticId = activeRequestId
      ? `client-answer-${activeRequestId}`
      : null

    return messages.map((msg) => {
      if (msg.kind !== "answer-runtime") return msg
      if (msg.answer) return msg // 已有最终 answer，不更新

      // 更新流式中的 card
      if (
        (optimisticId && msg.answerId === optimisticId) ||
        (stream.state.answerId && msg.answerId === stream.state.answerId)
      ) {
        return {
          ...msg,
          answerId: stream.state.answerId ?? msg.answerId,
          stream: stream.state,
        }
      }

      return msg
    })
  }, [messages, stream.state, stream.isStreaming, activeRequestId])

  return {
    renderableMessages,
    isEnabled: gate.enabled,
    isStreaming: stream.isStreaming,
    error: stream.error,
    activeAnswerId: stream.state.answerId,
    activeRequestId,
    /** 当前持久化会话 ID（供报告镜像推送前查重） */
    conversationId,
    sendMessage,
    cancel,
    recover,
    reset,
    clearMessages,
    loadLegacyMessages,
    addAssistantMessage,
    addUserMessage,
  }
}
