/**
 * M8 Hooks —— Runtime 审批数据获取
 *
 * 项目约定：原生 fetch + useEffect（不使用 SWR/React Query，与 use-foreign-trade-capabilities.ts 保持一致）
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState, useCallback } from "react"

// ============================================================
// 类型定义（与后端契约保持一致）
// ============================================================

export type CapabilityEffectiveStatus =
  | "available"
  | "partial"
  | "unavailable"
  | "unbound"

export type RuntimeHealthStatus =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "unknown"

export interface CapabilityStatus {
  capabilityKey: string
  capabilityType?: string
  version?: string | null
  workspaceId: string
  boundRuntimeId: string | null
  runtimeHealthStatus: RuntimeHealthStatus | null
  capabilityEffectiveStatus: CapabilityEffectiveStatus
  reason?: string
  activeLeaseCount: number | null
  lastHeartbeatAt: Date | null
  boundAt: Date | null
}

export interface RuntimeInstanceStatus {
  runtimeId: string
  workspaceId: string
  capabilityKey: string | null
  runtimeHealthStatus: RuntimeHealthStatus
  lastHeartbeatAt: Date | null
  isDraining: boolean
  activeLeaseCount: number
  executionDomain: "hermes" | "openclaw" | null
  cpuPct?: number | null
  memoryMb?: number | null
  queueDepth?: number | null
  fdCount?: number | null
  leaseMode?: string | null
  openIncidentCount?: number | null
  grantedAt?: string | null
  expiresAt?: string | null
  /** §L.3.1：M11 新增 — 当前活跃 leaseId（用于断开/终止 API 路径参数） */
  leaseId?: string | null
}

export type RuntimeApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "executing"
  | "executed"
  | "failed"

export interface RuntimeApprovalItem {
  checkpointId: string
  operationType: string
  domain: "hermes" | "openclaw"
  requestedBy: string
  workspaceId: string
  requestedAt: string
  expiresAt: string
  status: RuntimeApprovalStatus
  riskLevel: "low" | "medium" | "high" | "critical"
  automationLevel: "L1" | "L2" | "L3" | "L4"
  actionSummary: string
  payload: Record<string, unknown>
  decidedBy?: string
  decidedAt?: string
  rejectionReason?: string
  executionResult?: Record<string, unknown>
  executionError?: string
  compensationStatus?: "not_needed" | "in_progress" | "completed" | "failed"
  compensationError?: string
  executedAt?: string
  completedAt?: string
  source?: "memory" | "db"
}

// ============================================================
// useCapabilityStatus —— Capability × Runtime 绑定状态查询
// ============================================================

interface UseCapabilityStatusOptions {
  /** 是否自动刷新（默认 true，每 30s 轮询） */
  autoRefresh?: boolean
  /** 刷新间隔（毫秒） */
  refreshIntervalMs?: number
}

export function useCapabilityStatus(
  workspaceId: string,
  options?: UseCapabilityStatusOptions,
) {
  const [data, setData] = useState<{
    capabilities: CapabilityStatus[]
    isLoading: boolean
    error: string | null
  }>({
    capabilities: [],
    isLoading: true,
    error: null,
  })

  const fetchData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setData((prev) => ({ ...prev, isLoading: true, error: null }))
      }
      try {
        const res = await fetch(
          `/api/capabilities/binding-status?workspaceId=${encodeURIComponent(workspaceId)}`,
        )
        if (!res.ok) {
          throw new Error(`HTTP error! status: ${res.status}`)
        }
        const body = await res.json()
        const capabilities: CapabilityStatus[] = (
          (body.data?.capabilities ?? []) as Array<Omit<CapabilityStatus, "lastHeartbeatAt" | "boundAt"> & {
            lastHeartbeatAt?: string | null
            boundAt?: string | null
          }>
        ).map(
          (c) => ({
            ...c,
            lastHeartbeatAt: c.lastHeartbeatAt ? new Date(c.lastHeartbeatAt) : null,
            boundAt: c.boundAt ? new Date(c.boundAt) : null,
          }),
        )
        setData({ capabilities, isLoading: false, error: null })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setData({ capabilities: [], isLoading: false, error: message })
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    fetchData()
    if (options?.autoRefresh === false) return
    const ms = options?.refreshIntervalMs ?? 30000
    const timer = setInterval(() => fetchData(true), ms)
    return () => clearInterval(timer)
  }, [fetchData, options?.autoRefresh, options?.refreshIntervalMs])

  return { ...data, refresh: () => fetchData(false) }
}

// ============================================================
// useRuntimeInstances —— Runtime 实例状态查询
// ============================================================

export function useRuntimeInstances(
  workspaceId: string,
  options?: UseCapabilityStatusOptions,
) {
  const [data, setData] = useState<{
    instances: RuntimeInstanceStatus[]
    isLoading: boolean
    error: string | null
  }>({
    instances: [],
    isLoading: true,
    error: null,
  })

  const fetchData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setData((prev) => ({ ...prev, isLoading: true, error: null }))
      }
      try {
        const res = await fetch(
          `/api/runtime/instances?workspaceId=${encodeURIComponent(workspaceId)}`,
        )
        if (!res.ok) {
          throw new Error(`HTTP error! status: ${res.status}`)
        }
        const body = await res.json()
        const instances: RuntimeInstanceStatus[] = (
          (body.data?.instances ?? []) as Array<Omit<RuntimeInstanceStatus, "lastHeartbeatAt"> & {
            lastHeartbeatAt?: string | null
          }>
        ).map(
          (i) => ({
            ...i,
            lastHeartbeatAt: i.lastHeartbeatAt ? new Date(i.lastHeartbeatAt) : null,
          }),
        )
        setData({ instances, isLoading: false, error: null })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setData({ instances: [], isLoading: false, error: message })
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    fetchData()
    if (options?.autoRefresh === false) return
    const ms = options?.refreshIntervalMs ?? 10000 // runtime 心跳更频繁
    const timer = setInterval(() => fetchData(true), ms)
    return () => clearInterval(timer)
  }, [fetchData, options?.autoRefresh, options?.refreshIntervalMs])

  return { ...data, refresh: () => fetchData(false) }
}

// ============================================================
// useRuntimeApprovals —— Runtime 审批状态查询（持久化版本）
// ============================================================

export interface UseRuntimeApprovalsOptions extends UseCapabilityStatusOptions {
  status?: RuntimeApprovalStatus
  domain?: "hermes" | "openclaw"
  page?: number
  pageSize?: number
}

export function useRuntimeApprovals(
  workspaceId: string,
  options?: UseRuntimeApprovalsOptions,
) {
  const [data, setData] = useState<{
    approvals: RuntimeApprovalItem[]
    total: number
    isLoading: boolean
    error: string | null
  }>({
    approvals: [],
    total: 0,
    isLoading: true,
    error: null,
  })

  const fetchData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setData((prev) => ({ ...prev, isLoading: true, error: null }))
      }
      try {
        const params = new URLSearchParams({ workspaceId })
        if (options?.status) params.set("status", options.status)
        if (options?.domain) params.set("domain", options.domain)
        if (options?.page) params.set("page", String(options.page))
        if (options?.pageSize) params.set("pageSize", String(options.pageSize))

        const res = await fetch(
          `/api/runtime/approvals?${params.toString()}`,
        )
        if (!res.ok) {
          throw new Error(`HTTP error! status: ${res.status}`)
        }
        const body = await res.json()
        const approvals: RuntimeApprovalItem[] = body.data?.approvals ?? []
        const total: number = body.data?.total ?? 0
        setData({ approvals, total, isLoading: false, error: null })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setData({ approvals: [], total: 0, isLoading: false, error: message })
      }
    },
    [workspaceId, options?.status, options?.domain, options?.page, options?.pageSize],
  )

  useEffect(() => {
    fetchData()
    if (options?.autoRefresh === false) return
    const ms = options?.refreshIntervalMs ?? 30000
    const timer = setInterval(() => fetchData(true), ms)
    return () => clearInterval(timer)
  }, [
    fetchData,
    options?.autoRefresh,
    options?.refreshIntervalMs,
    options?.status,
    options?.domain,
    options?.page,
    options?.pageSize,
  ])

  return { ...data, refresh: () => fetchData(false) }
}

// ============================================================
// useAuditTrace —— 审计追溯查询（任务 5）
// ============================================================

export interface AuditTraceItem {
  id: string
  action: string
  detail?: string | null
  actor: string
  targetType: string
  targetId: string
  riskLevel?: string | null
  workflowRunId?: string | null
  createdAt: string
  workspaceId: string
}

/**
 * 审计追溯 Hook：根据 targetId（checkpointId/runtimeId/capabilityKey 等）查询审计链。
 *
 * 任务 5 要求：每个关键状态展示旁边提供 auditTraceId 跳转/复制入口。
 * 此 Hook 提供给"审计追溯"详情面板使用。
 */
export function useAuditTrace(targetId: string, workspaceId: string) {
  const [data, setData] = useState<{
    traces: AuditTraceItem[]
    isLoading: boolean
    error: string | null
  }>({
    traces: [],
    isLoading: true,
    error: null,
  })

  useEffect(() => {
    if (!targetId || !workspaceId) {
      setData({ traces: [], isLoading: false, error: null })
      return
    }
    let active = true
    setData((prev) => ({ ...prev, isLoading: true, error: null }))

    fetch(
      `/api/audit/trace?targetId=${encodeURIComponent(targetId)}&workspaceId=${encodeURIComponent(workspaceId)}`,
    )
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`)
        return res.json()
      })
      .then((body) => {
        if (!active) return
        setData({
          traces: body.data?.traces ?? [],
          isLoading: false,
          error: null,
        })
      })
      .catch((err: unknown) => {
        if (!active) return
        const message = err instanceof Error ? err.message : String(err)
        setData({ traces: [], isLoading: false, error: message })
      })

    return () => {
      active = false
    }
  }, [targetId, workspaceId])

  return data
}

// ============================================================
// useRuntimeApprovalActions —— 审批决策提交 Hook
// ============================================================

/**
 * Runtime 审批决策提交 Hook（任务 3）：
 * 调用 API 提交 approved/rejected 决策，自动刷新。
 */
export function useRuntimeApprovalActions(workspaceId: string) {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const decide = useCallback(
    async (
      checkpointId: string,
      decision: "approved" | "rejected",
      decidedBy: string,
      reason?: string,
    ): Promise<boolean> => {
      setIsSubmitting(true)
      setError(null)
      try {
        const res = await fetch(
          `/api/runtime/approvals/${encodeURIComponent(checkpointId)}/decide`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              decision,
              decidedBy,
              reason: reason ?? "",
              workspaceId,
            }),
          },
        )
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(body.message ?? body.error ?? `审批失败 (${res.status})`)
        }
        return true
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        return false
      } finally {
        setIsSubmitting(false)
      }
    },
    [workspaceId],
  )

  return { decide, isSubmitting, error }
}
