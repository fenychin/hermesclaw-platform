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
  /**
   * P2-2.2: 提交人工接管决策 — 调用 /api/search/handoff/[id]/resolve。
   * 用户在 LiveBrowser 中完成 captcha 后, 前端调用此函数提交 captured content。
   * approved + capturedHtml → 后端写 SearchEvidenceRecord + 更新 SearchTask 为 succeeded。
   */
  resolveHandoff: (input: {
    decision: "approved" | "rejected" | "continue" | "cancel"
    capturedHtml?: string
    capturedScreenshot?: string
    finalUrl?: string
    note?: string
  }) => Promise<boolean>
} {
  const [snapshot, setSnapshot] = useState<SearchRunSnapshot>(INITIAL_SNAPSHOT)
  const startedAtRef = useRef<number | null>(null)
  const stopRef = useRef<(() => void) | null>(null)
  // P3-3.1: SSE 订阅 AbortController — 组件卸载或 clear() 时中止
  const sseAbortRef = useRef<AbortController | null>(null)

  const stop = useCallback(() => {
    if (stopRef.current) {
      stopRef.current()
      stopRef.current = null
    }
    // P3-3.1: 同时中止 SSE 订阅
    if (sseAbortRef.current) {
      sseAbortRef.current.abort()
      sseAbortRef.current = null
    }
  }, [])

  const clear = useCallback(() => {
    stop()
    startedAtRef.current = null
    setSnapshot(INITIAL_SNAPSHOT)
  }, [stop])

  /**
   * P3-3.1: 启动 SSE 订阅 /api/openclaw/events?taskId=xxx
   * 收到 run.completed / run.failed / run.cancelled 事件时调用 onTerminal 回调,
   * 触发一次立即轮询拉取最终态 (避免 3s 轮询延迟)。
   * SSE 失败静默降级, 轮询兜底。
   *
   * P1-5 修复（2026-07-17，CLAUDE.md §14.2/§14.4）：dev 模式跳过 EventSource 建立，
   *   仅靠已有轮询兜底，避免冷编译触发全站雪崩。生产模式正常建立。
   */
  function startSSESubscription(taskId: string, onTerminal: () => void) {
    if (typeof window === "undefined" || typeof EventSource === "undefined") return
    // dev 模式短路：仅靠轮询兜底，不建立 SSE
    if (process.env.NODE_ENV !== "production") {
      // eslint-disable-next-line no-console
      console.info("[useSearchRun] dev 模式：跳过 EventSource 连接，仅依赖轮询兜底")
      return
    }
    // 中止之前的 SSE 连接
    if (sseAbortRef.current) {
      sseAbortRef.current.abort()
    }
    const controller = new AbortController()
    sseAbortRef.current = controller
    try {
      const url = `/api/openclaw/events?taskId=${encodeURIComponent(taskId)}`
      const eventSource = new EventSource(url)
      controller.signal.addEventListener("abort", () => {
        eventSource.close()
      })
      eventSource.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as {
            eventType?: string
            status?: string
            taskId?: string
          }
          // 仅处理匹配 taskId 的事件 (后端已过滤, 双保险)
          if (data.taskId && data.taskId !== taskId) return
          // 终态事件 → 触发立即轮询
          if (
            data.eventType === "run.completed" ||
            data.eventType === "run.failed" ||
            data.eventType === "run.cancelled"
          ) {
            onTerminal()
          }
        } catch {
          // 解析失败忽略, 心跳帧不是 JSON
        }
      }
      eventSource.onerror = () => {
        // SSE 连接错误 → 静默关闭, 轮询兜底
        eventSource.close()
      }
    } catch {
      // EventSource 创建失败 → 静默降级到轮询
    }
  }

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
        const json = await res.json()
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

    // P3-3.1: 启动 SSE 订阅 (按 taskId 过滤) — 实时接收 ExecutionEvent,
    //   收到 run.completed/run.failed 时立即触发一次轮询拉取最终态,
    //   收到 run.progress 时更新 phase=running (避免轮询延迟)。
    //   SSE 失败不阻断主流程, 轮询仍会按 3s 间隔兜底。
    startSSESubscription(taskId, () => {
      if (!cancelled) {
        // SSE 收到终态事件 → 立即触发一次轮询拉取最新状态
        tick()
      }
    })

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
        const json = await res.json()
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
      } catch {
        if (!cancelled) {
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
      // P2-2.2 修复(2026-07-17): handoff_pending 是非阻塞 captcha 接管的中间态,
      // 由 captcha-handoff-impl.onHandoff 设置; 前端需识别此状态并展示接管 UI。
      case "handoff_pending":
        return "handoff_required"
      case "succeeded":
      case "completed":
        return "succeeded"
      case "failed":
        return "failed"
      case "cancelled":
      // P2-3.1 修复(2026-07-17): cancel 后 SearchTask.executionStatus=failed 已是终态,
      // 不能再回退到 handoff_required, 否则会再次弹出接管面板。
      // 原逻辑：approvalCheckpointId 存在时返回 handoff_required — 隐藏 BUG
        return "failed"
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

  /**
   * P2-2.2: 提交人工接管决策 — 调用 /api/search/handoff/[taskId]/resolve。
   *
   * 调用契约（与 route.ts ResolveSchema 对齐）：
   * - decision: "approved" | "rejected"
   * - approved + capturedHtml → 后端 upsert SearchEvidenceRecord + SearchTask → succeeded
   * - approved 但无 capturedHtml → SearchTask → failed (browser_session_lost, 接受失败优于接受谎言)
   * - rejected → SearchTask → failed (cancelled_by_user)
   *
   * 成功时本地切 phase 为 polling 以便轮询拉取最新 evidence/resultSnippets；
   * 失败时返回 false 让调用方决定是否弹 toast（不在此处强提示，避免与 SearchEntryBoard 状态条重复）。
   */
  const resolveHandoff = useCallback(
    async (input: {
      decision: "approved" | "rejected" | "continue" | "cancel"
      capturedHtml?: string
      capturedScreenshot?: string
      finalUrl?: string
      note?: string
    }): Promise<boolean> => {
      const taskId = snapshot.taskId
      if (!taskId) return false

      try {
        const res = await fetch(
          `/api/search/handoff/${encodeURIComponent(taskId)}/resolve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify(input),
          },
        )
        const json = await res.json().catch(() => ({}))
        if (!res.ok || !json.success) {
          return false
        }
        // P2-2.2: 切回 polling 让 startPolling 拉取 resolve 后的最终状态
        //   (succeeded / failed)。此处不直接置 succeeded/failed, 因为后端可能因
        //   captured content 缺失而落 failed (browser_session_lost), 由轮询权威反映。
        const traceIdForPoll = snapshot.traceId ?? ""
        if (!startedAtRef.current) {
          startedAtRef.current = Date.now()
        }
        setSnapshot((prev) => ({
          ...prev,
          phase: "polling",
        }))
        startPolling(taskId, traceIdForPoll)
        return true
      } catch {
        return false
      }
    },
    [snapshot.taskId, snapshot.traceId],
  )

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
    resolveHandoff,
    clear,
    liveBrowserUrl: snapshot.handoffUrl,
  }
}
