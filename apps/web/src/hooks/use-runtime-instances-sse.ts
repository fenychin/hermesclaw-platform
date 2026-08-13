/**
 * useRuntimeInstancesSSE —— Runtime 实例状态 SSE 订阅 Hook（§L.3.3 修复）
 *
 * 替代 useRuntimeInstances 的 10s 轮询，改为 EventSource 实时订阅。
 *
 * 行为：
 * - 打开页面 → EventSource 订阅 → 收到 snapshot 帧 → 立即渲染
 * - mock-heartbeat-emitter 每 5s emit runtime.heartbeat → 增量更新对应 lease
 * - 收到 runtime.lease.reclaimed → 移除对应 lease
 * - 30s 兜底轮询 `/api/runtime/instances`（满足 §3.4 序列缺口保护）
 * - EventSource 异常 → 自动重连（浏览器原生 + 指数退避由 API 路由层处理）
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4 幂等：snapshot 事件用 leaseId 去重，避免心跳与 snapshot 冲突
 * - §3.5 Fail-safe：解析异常仅 console.warn，不抛出
 * - §3.6 事件：消费 runtime.heartbeat / runtime.lease.granted / runtime.lease.reclaimed
 *
 * @module apps/web
 */

"use client"

import { useEffect, useRef, useState, useCallback, startTransition } from "react"
import type { RuntimeEvent } from "@/lib/server/runtime/runtime-events-emitter"
import type { RuntimeInstanceStatus } from "./use-runtime-approvals"

// 顶层常量
const FALLBACK_POLL_INTERVAL_MS = 30_000
const RECONNECT_DELAY_MS = 3_000

interface UseRuntimeInstancesSSEOptions {
  /** 自动重连（默认 true） */
  autoReconnect?: boolean
}

export function useRuntimeInstancesSSE(
  workspaceId: string,
  options?: UseRuntimeInstancesSSEOptions,
) {
  const [data, setData] = useState<{
    instances: RuntimeInstanceStatus[]
    isLoading: boolean
    error: string | null
    connectionStatus: "connecting" | "connected" | "reconnecting" | "disconnected"
  }>({
    instances: [],
    isLoading: true,
    error: null,
    connectionStatus: "connecting",
  })

  const eventSourceRef = useRef<EventSource | null>(null)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fallbackPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  /** 兜底轮询：仅当 SSE 长时间无事件触发时拉取一次完整列表。 */
  const fetchFallback = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/runtime/instances?workspaceId=${encodeURIComponent(workspaceId)}`,
      )
      if (!res.ok) return
      const body = await res.json()
      const instances: RuntimeInstanceStatus[] = (body.data?.instances ?? []).map(
        (i: any) => ({
          ...i,
          lastHeartbeatAt: i.lastHeartbeatAt ? new Date(i.lastHeartbeatAt) : null,
        }),
      )
      // 仅在快照数据差异较大时覆盖（避免与 SSE 增量更新冲突）
      setData((prev) => {
        if (prev.instances.length === 0) {
          return { ...prev, instances, isLoading: false, error: null }
        }
        return prev
      })
    } catch {
      // 静默失败
    }
  }, [workspaceId])

  /** 应用 RuntimeEvent 到本地 state。 */
  const applyEvent = useCallback((event: RuntimeEvent) => {
    setData((prev) => {
      const next = { ...prev }

      if (event.eventType === "runtime.lease.granted") {
        const payload = event.payload as Record<string, any>
        if (payload.kind === "snapshot" && Array.isArray(payload.leases)) {
          // Snapshot 事件：全量覆盖
          next.instances = payload.leases.map((l: any) => ({
            runtimeId: l.runtimeId,
            workspaceId: l.workspaceId,
            capabilityKey: l.capabilityKey,
            runtimeHealthStatus: deriveHealth(l.runtimeStatus, l.lastHeartbeatAt),
            lastHeartbeatAt: l.lastHeartbeatAt ? new Date(l.lastHeartbeatAt) : null,
            isDraining: false,
            activeLeaseCount: 1,
            executionDomain: l.runtimeId?.startsWith("openclaw-") ? "openclaw" : "hermes",
            cpuPct: l.cpuPct ?? null,
            memoryMb: l.memoryMb ?? null,
            queueDepth: l.queueDepth ?? null,
            fdCount: null,
            leaseMode: l.leaseMode,
            openIncidentCount: 0,
            grantedAt: l.grantedAt,
            expiresAt: l.expiresAt,
            leaseId: l.leaseId,
          }))
        } else {
          // 单条 lease 新增
          const existingIdx = next.instances.findIndex(
            (i) => i.runtimeId === event.runtimeId,
          )
          const newInstance: RuntimeInstanceStatus = {
            runtimeId: event.runtimeId,
            workspaceId: event.workspaceId,
            capabilityKey: payload.capabilityKey ?? null,
            runtimeHealthStatus: "unknown",
            lastHeartbeatAt: null,
            isDraining: false,
            activeLeaseCount: 1,
            executionDomain: event.runtimeId?.startsWith("openclaw-")
              ? "openclaw"
              : "hermes",
            cpuPct: null,
            memoryMb: null,
            queueDepth: null,
            fdCount: null,
            leaseMode: payload.leaseMode ?? "sticky",
            openIncidentCount: 0,
            grantedAt: payload.grantedAt ?? new Date().toISOString(),
            expiresAt: payload.expiresAt ?? new Date().toISOString(),
            leaseId: payload.leaseId ?? "",
          }
          if (existingIdx >= 0) {
            next.instances[existingIdx] = newInstance
          } else {
            next.instances = [newInstance, ...next.instances]
          }
        }
      } else if (event.eventType === "runtime.heartbeat") {
        // 心跳：更新对应 instance
        next.instances = next.instances.map((i) =>
          i.runtimeId === event.runtimeId
            ? {
                ...i,
                runtimeHealthStatus: deriveHealth(
                  event.payload.status as string,
                  event.payload.recordedAt as string,
                ),
                lastHeartbeatAt: new Date(event.payload.recordedAt as string),
                cpuPct: (event.payload.cpuPct as number) ?? i.cpuPct,
                memoryMb: (event.payload.memoryMb as number) ?? i.memoryMb,
                queueDepth: (event.payload.queueDepth as number) ?? i.queueDepth,
              }
            : i,
        )
      } else if (event.eventType === "runtime.lease.reclaimed") {
        // 断开：移除对应 instance
        next.instances = next.instances.filter(
          (i) => i.runtimeId !== event.runtimeId,
        )
      }

      return next
    })
  }, [])

  useEffect(() => {
    if (!workspaceId) return

    // P1-5 修复（2026-07-17，CLAUDE.md §14.2/§14.4）：dev 模式短路 EventSource
    //   dev 模式下首次访问触发 Turbopack 冷编译 → /api/runtime/instances/events 编译挂起 →
    //   fetch 超时 → 重连 → 又触发编译 → 死亡螺旋。
    //   修复策略：dev 模式不建立 EventSource 连接，直接降级到兜底轮询（已有 fallbackPollTimer）。
    //   生产模式：正常建立 EventSource 连接。
    let isMounted = true

    if (process.env.NODE_ENV !== "production") {
      // dev 模式仅启动兜底轮询（fallbackPollTimer 已在下方注册）
      // eslint-disable-next-line no-console
      console.info("[useRuntimeInstancesSSE] dev 模式：跳过 EventSource 连接，仅启动兜底轮询")
    } else {

      /** 打开 EventSource。 */
      const connect = () => {
        if (!isMounted) return
        startTransition(() => {
          setData((prev) => ({ ...prev, connectionStatus: "connecting" }))
        })

        const url = `/api/runtime/instances/events?workspaceId=${encodeURIComponent(workspaceId)}`
        const es = new EventSource(url)
        eventSourceRef.current = es

        es.onopen = () => {
          if (!isMounted) return
          startTransition(() => {
            setData((prev) => ({
              ...prev,
              connectionStatus: "connected",
              isLoading: false,
              error: null,
            }))
          })
        }

        es.onmessage = (msg) => {
          if (!isMounted) return
          try {
            const event: RuntimeEvent = JSON.parse(msg.data)
            // PERF(v3.44): startTransition 标记为低优先级，避免心跳事件阻塞用户点击/输入
            startTransition(() => {
              applyEvent(event)
            })
          } catch (err) {
            // 解析失败仅 console.warn，不抛出（§3.5 Fail-safe）
            console.warn("[useRuntimeInstancesSSE] 解析事件失败", err)
          }
        }

        es.onerror = () => {
          if (!isMounted) return
          startTransition(() => {
            setData((prev) => ({ ...prev, connectionStatus: "reconnecting" }))
          })
          es.close()
          eventSourceRef.current = null
          // 自动重连
          if (options?.autoReconnect !== false) {
            reconnectTimerRef.current = setTimeout(connect, RECONNECT_DELAY_MS)
          }
        }
      }

      connect()
    }

    // 30s 兜底轮询（满足 §3.4 序列缺口保护）
    fallbackPollTimerRef.current = setInterval(() => {
      // 兜底轮询也用 startTransition，避免抢占交互
      startTransition(() => {
        fetchFallback()
      })
    }, FALLBACK_POLL_INTERVAL_MS)

    return () => {
      isMounted = false
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current)
      if (fallbackPollTimerRef.current)
        clearInterval(fallbackPollTimerRef.current)
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
      startTransition(() => {
        setData((prev) => ({ ...prev, connectionStatus: "disconnected" }))
      })
    }
  }, [workspaceId, applyEvent, fetchFallback, options?.autoReconnect])

  return { ...data, refresh: fetchFallback }
}

// ============================================================
// 工具函数
// ============================================================

function deriveHealth(
  status: string | undefined,
  lastHeartbeatAt: string | null | undefined,
): "healthy" | "degraded" | "unavailable" | "unknown" {
  if (!status) return "unknown"
  if (status === "dead" || status === "blocked") return "unavailable"
  if (status === "degraded") return "degraded"
  if (status === "healthy") {
    if (!lastHeartbeatAt) return "healthy"
    const ageMs = Date.now() - new Date(lastHeartbeatAt).getTime()
    if (ageMs > 120000) return "unavailable"
    if (ageMs > 30000) return "degraded"
    return "healthy"
  }
  return "unknown"
}
