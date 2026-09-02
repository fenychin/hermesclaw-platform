"use client";

/**
 * useSearchRun —— 联网搜索一次性 run 的协调 Hook
 *
 * MVP 收敛原则（CLAUDE.md §11 / AGENTS.md §10.3）：
 * - 仅一个真相源：taskId 由本 hook 内部生成，调用方只关心读 status 与操作
 * - 不维护跨任务的全局 map：每个组件持自己的 hook 实例，符合 MVP 入口单一交互假设
 * - 走原生 fetch + 浏览器 fetch，前端唯一可信的状态来自 /api/search/status/[id]
 *
 * 设计边界：
 * - 所有 dispatch 入口必须传 traceId（AGENTS.md 审计双向追溯）
 * - 轮询：3s 间隔，60s 上限，与现有 useSearchStatus 一致
 * - 高危门禁（L3/L4）：调用方自行读取 policy.requiresApproval 处理，本 hook 不阻塞
 * - 失败：状态栏 + 证据抽屉共用 status.snapshot，不重复轮询
 */

import { useCallback, useEffect, useRef, useState } from "react"
import { safeParseJsonResponse } from "@/lib/api-client"

export type SearchRunPhase =
  | "idle"
  | "pending"
  | "dispatched"
  | "running"
  | "handoff_required"
  | "succeeded"
  | "failed"
  | "polling"
  | "timeout"

export interface SearchRunSnapshot {
  taskId: string | null
  phase: SearchRunPhase
  riskLevel: string | null
  sourceUrls: string[]
  resultSnippets: string[]
  failureReason: string | null
  errorMessage: string | null
  handoffUrl: string | null
  approvalCheckpointId: string | null
  traceId: string | null
  durationMs: number | null
}

export type SearchDepthMode = "standard" | "enhanced"

interface DispatchRequest {
  query: string
  depth: SearchDepthMode
  /** L3 验证码接管时使用的浏览器 profileId（可选） */
  browserProfileId?: string
  /** 工作流运行 ID（独立搜索任务无需父工作流，可空） */
  workflowRunId?: string
  /** 幂等键（重发同一请求不会重复派发） */
  idempotencyKey?: string
}

interface DispatchResponse {
  taskId: string
  traceId: string
  workflowRunId?: string | null
  policy?: { riskLevel: string; requiresApproval: boolean }
  approvalCheckpointId?: string | null
  idempotentReplay?: boolean
}

const POLL_INTERVAL_MS = 3_000
const MAX_DURATION_MS = 60_000

const INITIAL_SNAPSHOT: SearchRunSnapshot = {
  taskId: null,
  phase: "idle",
  riskLevel: null,
  sourceUrls: [],
  resultSnippets: [],
  failureReason: null,
  errorMessage: null,
  handoffUrl: null,
  approvalCheckpointId: null,
  traceId: null,
  durationMs: null,
}

/**
 * 视图层组件（如 SearchEntryBar）使用本 hook 发起一次联网搜索 run。
 * 该 hook 不持久化历史（每个组件实例只跟踪当前 run），MVP 阶段足够。
 */
export function useSearchRun(): {
  snapshot: SearchRunSnapshot
  dispatch: (input: DispatchRequest) => Promise<DispatchResponse | null>
  requestHandoff: () => void
  clear: () => void
  liveBrowserUrl: string | null
} {
  const [snapshot, setSnapshot] = useState<SearchRunSnapshot>(INITIAL_SNAPSHOT)
  const startedAtRef = useRef<number | null>(null)
  const stopRef = useRef<(() => void) | null>(null)

  const stop = useCallback(() => {
    if (stopRef.current) {
      stopRef.current()
      stopRef.current = null
    }
  }, [])

  const clear = useCallback(() => {
    stop()
    startedAtRef.current = null
    setSnapshot(INITIAL_SNAPSHOT)
  }, [stop])

  const dispatch = useCallback(
    async (input: DispatchRequest): Promise<DispatchResponse | null> => {
      // 1. 前端生成 traceId，保证审计双向追溯（AGENTS.md §6.2）
      const traceId = crypto.randomUUID()
      stop() // 取消任何进行中的轮询
      startedAtRef.current = Date.now()

      setSnapshot({
        ...INITIAL_SNAPSHOT,
        phase: "pending",
        traceId,
      })

      try {
        // MVP 收敛版入口：POST /api/search/runs（接 depthMode="standard"|"enhanced"），
        // 服务端通过 mapDepthModeToInternal 转 depth="standard"|"deep"。
        // 不再走 /api/search/dispatch（接 depth 三档），避免 SearchDepthMode 语义不一致。
        const res = await fetch("/api/search/runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: input.query,
            depthMode: input.depth,
            traceId,
            workflowRunId: input.workflowRunId,
            browserProfileId: input.browserProfileId,
            idempotencyKey: input.idempotencyKey,
          }),
        })
        const json = (await safeParseJsonResponse(res, "search/runs")) as {
          success: boolean
          data?: DispatchResponse
          error?: string
        } & Record<string, unknown>
        if (!res.ok || !json.success || !json.data) {
          setSnapshot((prev) => ({
            ...prev,
            phase: "failed",
            errorMessage: json.error || `dispatch HTTP ${res.status}`,
          }))
          return null
        }
        const data = json.data as DispatchResponse
        const requiresApproval = data.policy?.requiresApproval ?? false
        const riskLevel = data.policy?.riskLevel ?? null
        const approvalCheckpointId = data.approvalCheckpointId ?? null

        setSnapshot((prev) => ({
          ...prev,
          taskId: data.taskId,
          phase: requiresApproval ? "handoff_required" : "dispatched",
          riskLevel,
          approvalCheckpointId,
          traceId: data.traceId,
        }))

        if (requiresApproval) {
          return data
        }

        // 2. 启动轮询
        startPolling(data.taskId, traceId)
        return data
      } catch (err) {
        setSnapshot((prev) => ({
          ...prev,
          phase: "failed",
          errorMessage: err instanceof Error ? err.message : String(err),
        }))
        return null
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  function startPolling(taskId: string, traceId: string) {
    let cancelled = false
    let attempts = 0

    const tick = async () => {
      if (cancelled) return
      const elapsed = Date.now() - (startedAtRef.current ?? Date.now())
      if (elapsed >= MAX_DURATION_MS) {
        setSnapshot((prev) => ({
          ...prev,
          phase: "timeout",
          durationMs: elapsed,
        }))
        return
      }
      attempts += 1
      try {
        // MVP 收敛版状态查询：与 POST /api/search/runs 配套
        const res = await fetch(
          `/api/search/runs/${encodeURIComponent(taskId)}`,
        )
        if (!res.ok || cancelled) return
        const json = (await safeParseJsonResponse(res, "search/runs/status")) as {
          success: boolean
          data?: Record<string, unknown>
          error?: string
        } & Record<string, unknown>
        if (!json.success || !json.data) return
        const d = json.data as {
          executionStatus: string
          sourceUrls?: string[]
          resultSnippets?: string[]
          evidencePackLinks?: { sourceUrls?: string[] }
          riskLevel?: string | null
          executionSummary?: {
            lastErrorMessage?: string
            failureReason?: string
            handoffUrl?: string
          }
          approvalCheckpointId?: string | null
        }

        if (cancelled) return

        const phase = mapExecutionStatus(
          d.executionStatus,
          d.approvalCheckpointId ?? null,
        )
        setSnapshot((prev) => ({
          ...prev,
          phase,
          taskId,
          traceId,
          sourceUrls: d.evidencePackLinks?.sourceUrls ?? d.sourceUrls ?? prev.sourceUrls,
          resultSnippets: d.resultSnippets ?? prev.resultSnippets,
          riskLevel: d.riskLevel ?? prev.riskLevel,
          failureReason:
            d.executionSummary?.failureReason ?? prev.failureReason,
          errorMessage:
            d.executionSummary?.lastErrorMessage ?? prev.errorMessage,
          handoffUrl: d.executionSummary?.handoffUrl ?? prev.handoffUrl,
          approvalCheckpointId:
            d.approvalCheckpointId ?? prev.approvalCheckpointId,
          durationMs: elapsed,
        }))

        if (
          phase === "succeeded" ||
          phase === "failed" ||
          phase === "handoff_required"
        ) {
          return
        }

        if (!cancelled) {
          setTimeout(tick, POLL_INTERVAL_MS)
        }
      } catch (err) {
        if (!cancelled) {
          // 轮询端点返回非 JSON（如生产平台超时 HTML 错误页/500）时，视为最终失败，
          // 避免一直重试到 60s 上限；瞬时网络错误仍按原逻辑继续轮询。
          const meta = err as { isNonJson?: boolean; isParseError?: boolean }
          if (meta?.isNonJson || meta?.isParseError) {
            setSnapshot((prev) => ({
              ...prev,
              phase: "failed",
              errorMessage: err instanceof Error ? err.message : String(err),
              durationMs: Date.now() - (startedAtRef.current ?? Date.now()),
            }))
            return
          }
          setTimeout(tick, POLL_INTERVAL_MS)
        }
      }
    }

    cancelled = false
    stopRef.current = () => {
      cancelled = true
    }
    // 立即开始第一次轮询（dispatch 后 3s 一次）
    setTimeout(tick, POLL_INTERVAL_MS)
  }

  function mapExecutionStatus(
    status: string,
    approvalCheckpointId: string | null,
  ): SearchRunPhase {
    if (approvalCheckpointId) return "handoff_required"
    switch (status) {
      case "dispatched":
        return "dispatched"
      case "running":
        return "running"
      case "succeeded":
      case "completed":
        return "succeeded"
      case "failed":
        return "failed"
      case "cancelled":
        return approvalCheckpointId ? "handoff_required" : "failed"
      default:
        return "running"
    }
  }

  /**
   * 进入 L3 人机接管阶段。
   *
   * 该函数只设置本地状态为 "handoff_required"。实际触发 L3 接管窗口由
   * LiveBrowserButton 组件调用（POST /api/browser/sessions 创建 LiveBrowserSession）
   * —— 该 hook 不主动调用 handoff 决策端点，因为 handoff/[id]/resolve 是用户接管后
   * 提交的"决策端点"（approved/rejected + capturedScreenshot），不是发起端点。
   */
  const requestHandoff = useCallback(() => {
    setSnapshot((prev) => ({
      ...prev,
      phase: "handoff_required",
      failureReason: "captcha_handoff_triggered",
      errorMessage:
        "本次搜索遇到验证码，请使用实时浏览器接管完成后续操作",
    }))
  }, [])

  // handoff URL 派生：浏览器 session 接管时打开新窗口
  useEffect(() => {
    if (snapshot.handoffUrl && snapshot.phase === "handoff_required") {
      // 不自动打开，等用户点 LiveBrowserButton 才打开
    }
  }, [snapshot.handoffUrl, snapshot.phase])

  // 卸载时清理
  useEffect(() => {
    return () => stop()
  }, [stop])

  return {
    snapshot,
    dispatch,
    requestHandoff,
    clear,
    liveBrowserUrl: snapshot.handoffUrl,
  }
}
