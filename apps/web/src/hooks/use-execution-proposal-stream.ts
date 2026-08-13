/**
 * useExecutionProposalStream — SSE 订阅执行提案事件流
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 订阅执行提案 SSE 事件流。
 *
 * 职责：
 * - 通过 EventSource 订阅 GET /api/execution-proposals/:proposalId/stream
 * - 接收安全的 ExecutionProposalEvent（不接收 raw payload）
 * - 断线自动重连（3s 退避，最多 5 次）
 * - 断线时显示恢复状态
 *
 * 禁止：
 * - 不使用 setInterval 模拟进度
 * - 不在 localStorage 保存 proposal、receipt、event、trace
 * - 恢复绝不重新 dispatch
 * - 不打印完整 SSE 内容到 console
 */
"use client"

import { useState, useCallback, useRef, useEffect, startTransition } from "react"
import type { ExecutionProposalProjection } from "@hermesclaw/event-contracts"
// P2-3 修复：从公共模块导入重连常量（原 MAX_RECONNECT_ATTEMPTS=5，统一为 6）
import { MAX_RECONNECT_ATTEMPTS } from "@/lib/streaming-constants"

export interface UseExecutionProposalStreamOptions {
  proposalId: string | null
  /** 默认 true */
  enabled?: boolean
  /** 默认 true */
  autoReconnect?: boolean
}

export interface ProposalStreamEvent {
  type: "snapshot" | "event"
  /** event.eventType */
  eventType?: string
  createdAt?: string
  traceId?: string
  /** snapshot 帧中的提案投影 */
  proposal?: ExecutionProposalProjection
}

export interface UseExecutionProposalStreamReturn {
  events: ProposalStreamEvent[]
  connectionStatus:
    | "connecting"
    | "connected"
    | "disconnected"
    | "reconnecting"
  lastEventAt: Date | null
  reconnect: () => void
  clearEvents: () => void
}

// ============================================================
// 常量
// ============================================================

// P2-3 修复：MAX_RECONNECT_ATTEMPTS 已从 streaming-constants 导入（统一为 6）
const RECONNECT_DELAY_MS = 3_000
const MAX_EVENTS = 100

// ============================================================
// Hook
// ============================================================

export function useExecutionProposalStream(
  options: UseExecutionProposalStreamOptions,
): UseExecutionProposalStreamReturn {
  const { proposalId, enabled = true, autoReconnect = true } = options

  const [events, setEvents] = useState<ProposalStreamEvent[]>([])
  const [connectionStatus, setConnectionStatus] =
    useState<UseExecutionProposalStreamReturn["connectionStatus"]>(
      "disconnected",
    )
  const [lastEventAt, setLastEventAt] = useState<Date | null>(null)

  const eventSourceRef = useRef<EventSource | null>(null)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reconnectCountRef = useRef(0)
  /** 持有当前 effect 内部的 connect 函数，供外部 reconnect 调用 */
  const connectRef = useRef<(() => void) | null>(null)

  const appendEvent = useCallback((event: ProposalStreamEvent) => {
    setEvents((prev) => {
      const next = [...prev, event]
      // 限制最多 100 条，防止内存泄漏
      if (next.length > MAX_EVENTS) {
        return next.slice(next.length - MAX_EVENTS)
      }
      return next
    })
    setLastEventAt(new Date())
  }, [])

  useEffect(() => {
    let isMounted = true

    if (!proposalId || !enabled) {
      startTransition(() => {
        setConnectionStatus("disconnected")
      })
      connectRef.current = null
      return
    }

    // P1-5 修复（2026-07-17，CLAUDE.md §14.2/§14.4）：dev 模式短路 EventSource，
    //   防止执行提案页面首次访问触发 Turbopack 冷编译 → SSE 超时 → 重连死亡螺旋。
    //   dev 模式：标记为 disconnected，UI 走兜底轮询（如有）。
    //   生产模式：正常建立连接。
    if (process.env.NODE_ENV !== "production") {
      // eslint-disable-next-line no-console
      console.info("[useExecutionProposalStream] dev 模式：跳过 EventSource 连接")
      setConnectionStatus("disconnected")
      connectRef.current = null
      return
    }

    reconnectCountRef.current = 0

    const connect = () => {
      if (!isMounted) return
      if (!proposalId || !enabled) return

      // 关闭既有连接
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }

      setConnectionStatus(
        reconnectCountRef.current > 0 ? "reconnecting" : "connecting",
      )

      const url = `/api/execution-proposals/${encodeURIComponent(proposalId)}/stream`
      const es = new EventSource(url)
      eventSourceRef.current = es

      es.onopen = () => {
        if (!isMounted) return
        // 重连成功，重置计数
        reconnectCountRef.current = 0
        setConnectionStatus("connected")
      }

      es.onmessage = (msg) => {
        if (!isMounted) return
        try {
          const parsed = JSON.parse(msg.data) as ProposalStreamEvent
          if (!parsed || typeof parsed !== "object") return
          // 防御性过滤：只接受 snapshot / event 两种类型
          if (parsed.type !== "snapshot" && parsed.type !== "event") return
          appendEvent(parsed)
        } catch {
          // 解析失败静默忽略，不打印完整 SSE 内容
        }
      }

      es.onerror = () => {
        if (!isMounted) return
        es.close()
        eventSourceRef.current = null

        if (!autoReconnect) {
          setConnectionStatus("disconnected")
          return
        }

        if (reconnectCountRef.current >= MAX_RECONNECT_ATTEMPTS) {
          // 超过最大重连次数，标记为断开
          setConnectionStatus("disconnected")
          return
        }

        reconnectCountRef.current += 1
        setConnectionStatus("reconnecting")
        // 仅 warn 连接错误，不打印 SSE 内容
        if (process.env.NODE_ENV === "development") {
          console.warn(
            "[useExecutionProposalStream] 连接断开，尝试重连",
            {
              proposalId,
              attempt: reconnectCountRef.current,
            },
          )
        }
        reconnectTimerRef.current = setTimeout(() => {
          if (!isMounted) return
          connect()
        }, RECONNECT_DELAY_MS)
      }
    }

    connectRef.current = connect
    connect()

    return () => {
      isMounted = false
      connectRef.current = null
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current)
        reconnectTimerRef.current = null
      }
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
      setConnectionStatus("disconnected")
    }
  }, [proposalId, enabled, autoReconnect, appendEvent])

  const reconnect = useCallback(() => {
    if (!proposalId || !enabled) return
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
    reconnectCountRef.current = 0
    connectRef.current?.()
  }, [proposalId, enabled])

  const clearEvents = useCallback(() => {
    setEvents([])
    setLastEventAt(null)
  }, [])

  return {
    events,
    connectionStatus,
    lastEventAt,
    reconnect,
    clearEvents,
  }
}
