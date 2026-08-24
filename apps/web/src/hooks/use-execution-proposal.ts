/**
 * useExecutionProposal — 单个执行提案的状态管理与操作
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 管理单个执行提案的获取与操作。
 *
 * 职责：
 * - 获取 proposal 详情（GET /api/execution-proposals/:proposalId）
 * - dispatch 操作（POST /dispatch）
 * - cancel 操作（POST /cancel）
 * - rollback 操作（POST /rollback）
 * - loading/error 状态管理
 *
 * 禁止：
 * - 调用 connector execute API
 * - 生成 TaskEnvelope/WorkflowRun/Lease/Event/Receipt/Summary
 * - 前端拼装 action payload
 */
"use client"

import { useState, useCallback, useRef, useEffect, startTransition } from "react"
import type { ExecutionProposal } from "@orrix/agent-os/event-contracts"

export interface UseExecutionProposalOptions {
  proposalId: string | null
  /** 默认 true */
  enabled?: boolean
}

export interface UseExecutionProposalReturn {
  proposal: ExecutionProposal | null
  isLoading: boolean
  error: { code: string; message: string; retryable: boolean } | null
  dispatch: (
    confirmationToken?: string,
  ) => Promise<{ accepted: boolean; reason?: string }>
  cancel: () => Promise<{ accepted: boolean; reason?: string }>
  rollback: (
    rollbackReason: string,
  ) => Promise<{ accepted: boolean; reason?: string }>
  refresh: () => Promise<void>
}

// ============================================================
// 工具函数
// ============================================================

function generateClientRequestId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

interface ApiErrorBody {
  error?: string
  message?: string
}

function mapHttpError(
  status: number,
  body: ApiErrorBody | null,
): { code: string; message: string; retryable: boolean } {
  switch (status) {
    case 404:
      return {
        code: body?.error ?? "PROPOSAL_NOT_FOUND",
        message: body?.message ?? "提案不存在",
        retryable: false,
      }
    case 403:
      return {
        code: "FORBIDDEN",
        message: body?.message ?? "无权访问该提案",
        retryable: false,
      }
    case 409:
      return {
        code: body?.error ?? "DISPATCH_REJECTED",
        message: body?.message ?? "操作被拒绝",
        retryable: false,
      }
    default:
      return {
        code: body?.error ?? "REQUEST_FAILED",
        message: body?.message ?? `请求失败（${status}）`,
        retryable: status >= 500,
      }
  }
}

interface ProposalDetailResponse {
  success?: boolean
  data?: ExecutionProposal
  error?: string
  message?: string
}

interface MutationResponse {
  success?: boolean
  data?: {
    accepted?: boolean
    rejectionReason?: string | null
  }
  error?: string
  message?: string
}

// ============================================================
// Hook
// ============================================================

export function useExecutionProposal(
  options: UseExecutionProposalOptions,
): UseExecutionProposalReturn {
  const { proposalId, enabled = true } = options

  const [proposal, setProposal] = useState<ExecutionProposal | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<UseExecutionProposalReturn["error"]>(null)

  const abortControllerRef = useRef<AbortController | null>(null)

  const fetchProposal = useCallback(async () => {
    if (!proposalId || !enabled) return

    // 取消上一个请求
    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller

    setIsLoading(true)
    setError(null)

    try {
      const res = await fetch(
        `/api/execution-proposals/${encodeURIComponent(proposalId)}`,
        { signal: controller.signal },
      )
      const body = (await res.json().catch(() => null)) as ProposalDetailResponse | null

      if (!res.ok || !body?.success) {
        const err = mapHttpError(res.status, body ?? null)
        setError(err)
        setProposal(null)
        return
      }

      setProposal(body.data ?? null)
      setError(null)
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return
      setError({
        code: "REQUEST_FAILED",
        message: e instanceof Error ? e.message.slice(0, 200) : "网络错误",
        retryable: true,
      })
    } finally {
      // 只有当前 controller 仍是活跃的时才更新 loading 状态
      if (abortControllerRef.current === controller) {
        setIsLoading(false)
        abortControllerRef.current = null
      }
    }
  }, [proposalId, enabled])

  // 初始加载 + proposalId 变化时刷新
  useEffect(() => {
    if (!proposalId || !enabled) {
      startTransition(() => {
        setProposal(null)
        setError(null)
        setIsLoading(false)
      })
      return
    }

    // 包装在 startTransition 中以避免 cascading renders
    startTransition(() => {
      void fetchProposal()
    })

    return () => {
      abortControllerRef.current?.abort()
    }
  }, [proposalId, enabled, fetchProposal])

  const refresh = useCallback(async () => {
    await fetchProposal()
  }, [fetchProposal])

  const dispatch = useCallback(
    async (
      confirmationToken?: string,
    ): Promise<{ accepted: boolean; reason?: string }> => {
      if (!proposalId) {
        return { accepted: false, reason: "PROPOSAL_NOT_FOUND" }
      }
      try {
        const res = await fetch(
          `/api/execution-proposals/${encodeURIComponent(proposalId)}/dispatch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              clientRequestId: generateClientRequestId(),
              ...(confirmationToken ? { confirmationToken } : {}),
            }),
          },
        )
        const body =
          (await res.json().catch(() => null)) as MutationResponse | null

        if (!res.ok || !body?.success) {
          const err = mapHttpError(res.status, body ?? null)
          setError(err)
          return { accepted: false, reason: err.code }
        }

        // 成功后刷新提案状态
        await fetchProposal()
        return { accepted: true }
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          return { accepted: false, reason: "ABORTED" }
        }
        const err = {
          code: "REQUEST_FAILED",
          message: e instanceof Error ? e.message.slice(0, 200) : "网络错误",
          retryable: true,
        }
        setError(err)
        return { accepted: false, reason: err.code }
      }
    },
    [proposalId, fetchProposal],
  )

  const cancel = useCallback(async (): Promise<{
    accepted: boolean
    reason?: string
  }> => {
    if (!proposalId) {
      return { accepted: false, reason: "PROPOSAL_NOT_FOUND" }
    }
    try {
      const res = await fetch(
        `/api/execution-proposals/${encodeURIComponent(proposalId)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientRequestId: generateClientRequestId() }),
        },
      )
      const body =
        (await res.json().catch(() => null)) as MutationResponse | null

      if (!res.ok || !body?.success) {
        const err = mapHttpError(res.status, body ?? null)
        setError(err)
        return { accepted: false, reason: err.code }
      }

      await fetchProposal()
      return { accepted: true }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        return { accepted: false, reason: "ABORTED" }
      }
      const err = {
        code: "REQUEST_FAILED",
        message: e instanceof Error ? e.message.slice(0, 200) : "网络错误",
        retryable: true,
      }
      setError(err)
      return { accepted: false, reason: err.code }
    }
  }, [proposalId, fetchProposal])

  const rollback = useCallback(
    async (
      rollbackReason: string,
    ): Promise<{ accepted: boolean; reason?: string }> => {
      if (!proposalId) {
        return { accepted: false, reason: "PROPOSAL_NOT_FOUND" }
      }
      try {
        const res = await fetch(
          `/api/execution-proposals/${encodeURIComponent(proposalId)}/rollback`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              clientRequestId: generateClientRequestId(),
              rollbackReason,
            }),
          },
        )
        const body =
          (await res.json().catch(() => null)) as MutationResponse | null

        if (!res.ok || !body?.success) {
          const err = mapHttpError(res.status, body ?? null)
          setError(err)
          return { accepted: false, reason: err.code }
        }

        await fetchProposal()
        return { accepted: true }
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          return { accepted: false, reason: "ABORTED" }
        }
        const err = {
          code: "REQUEST_FAILED",
          message: e instanceof Error ? e.message.slice(0, 200) : "网络错误",
          retryable: true,
        }
        setError(err)
        return { accepted: false, reason: err.code }
      }
    },
    [proposalId, fetchProposal],
  )

  return {
    proposal,
    isLoading,
    error,
    dispatch,
    cancel,
    rollback,
    refresh,
  }
}
