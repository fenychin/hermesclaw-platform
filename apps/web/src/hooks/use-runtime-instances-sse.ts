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

/** SSE snapshot 帧内单条 runtime lease 的扁平结构（与 /api/runtime/instances 响应一致）。 */
interface RuntimeSnapshotLease {
  runtimeId: string
  workspaceId: string
  capabilityKey?: string | null
  runtimeStatus?: string
  lastHeartbeatAt?: string | null
  cpuPct?: number | null
  memoryMb?: number | null
  queueDepth?: number | null
  leaseMode?: string
  grantedAt?: string
  expiresAt?: string
  leaseId?: string
}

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

  /**
   * 兜底轮询：拉取完整列表并智能合并到当前状态。
   *
   * B1 修复（2026-07-30）：此前仅当 prev.instances.length === 0 时覆盖，
   *   导致 SSE 已有数据后用户点击「刷新」按钮完全无效（刷新按钮直接调用此函数）。
   *   现改为按 leaseId 集合智能合并：
   *   - 新增的 lease（SSE 漏掉的）→ 加入
   *   - 已不存在的 lease（SSE 漏掉 reclaimed 的）→ 移除
   *   - 已存在的 lease → 用最新数据更新（heartbeat 等字段）
   *   - 保留 SSE 增量事件的实时性（不重置整个数组）
   */
  const fetchFallback = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/runtime/instances?workspaceId=${encodeURIComponent(workspaceId)}`,
      )
      if (!res.ok) return
      const body = await res.json()
      const rawInstances = (body.data?.instances ?? []) as Array<
        Omit<RuntimeInstanceStatus, "lastHeartbeatAt"> & { lastHeartbeatAt?: string | null }
      >
      const freshInstances: RuntimeInstanceStatus[] = rawInstances.map((i) => ({
        ...i,
        lastHeartbeatAt: i.lastHeartbeatAt ? new Date(i.lastHeartbeatAt) : null,
      }))
      setData((prev) => {
        // 首次加载：直接覆盖
        if (prev.instances.length === 0) {
          return { ...prev, instances: freshInstances, isLoading: false, error: null }
        }
        // 智能合并：按 leaseId 索引
        const freshMap = new Map(freshInstances.map((i) => [i.leaseId, i]))
        const prevMap = new Map(prev.instances.map((i) => [i.leaseId, i]))
        const merged: RuntimeInstanceStatus[] = []
        // 1. 保留 prev 中仍存在的 lease（用 fresh 数据更新字段）
        for (const prevInst of prev.instances) {
          const fresh = freshMap.get(prevInst.leaseId)
          if (fresh) {
            merged.push(fresh)
          }
          // fresh 中没有 → lease 已被回收 → 移除（不加入 merged）
        }
        // 2. 追加 fresh 中新增的 lease（SSE 漏掉的）
        for (const freshInst of freshInstances) {
          if (!prevMap.has(freshInst.leaseId)) {
            merged.push(freshInst)
          }
        }
        return { ...prev, instances: merged, isLoading: false, error: null }
      })
    } catch {
      // 静默失败
    }
  }, [workspaceId])

  /** 应用 RuntimeEvent 到本地 state。 */
  const applyEvent = useCallback((event: RuntimeEvent) => {
    setData((prev) => {
      const next = { ...prev }

      // B3 修复：独立 runtime.snapshot eventType（不再复用 runtime.lease.granted + payload.kind）
      if (event.eventType === "runtime.snapshot") {
        const payload = event.payload as { leases?: RuntimeSnapshotLease[] }
        if (Array.isArray(payload.leases)) {
          // Snapshot 事件：全量覆盖
          next.instances = payload.leases.map((l) => ({
            runtimeId: l.runtimeId,
            workspaceId: l.workspaceId,
            capabilityKey: l.capabilityKey ?? null,
            runtimeHealthStatus: deriveHealth(l.runtimeStatus, l.lastHeartbeatAt),
            lastHeartbeatAt: l.lastHeartbeatAt ? new Date(l.lastHeartbeatAt) : null,
            isDraining: false,
            activeLeaseCount: 1,
            executionDomain: l.runtimeId?.startsWith("openclaw-") ? "openclaw" : "hermes",
            cpuPct: l.cpuPct ?? null,
            memoryMb: l.memoryMb ?? null,
            queueDepth: l.queueDepth ?? null,
            fdCount: null,
            leaseMode: l.leaseMode ?? null,
            openIncidentCount: 0,
            grantedAt: l.grantedAt,
            expiresAt: l.expiresAt,
            leaseId: l.leaseId,
          }))
          next.isLoading = false
          next.error = null
        }
        return next
      }

      if (event.eventType === "runtime.lease.granted") {
        const payload = event.payload as {
          capabilityKey?: string | null
          leaseMode?: string
          grantedAt?: string
          expiresAt?: string
          leaseId?: string
        }
        // 单条 lease 新增（snapshot 已拆到独立 eventType）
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

    let isMounted = true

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
