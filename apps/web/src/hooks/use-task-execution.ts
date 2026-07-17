/**
 * useTaskExecution / useReasoningChain
 *
 * HermesClaw V3 P0-M11：让"任务执行"和"查看 AI 推理过程"两个面板真正打通数据。
 * 数据来源：
 *   1. /api/workflow-runs/[id]/status（DeliveryPlan.steps + StepRun.status + ActionReceipt + Memory）
 *   2. msgTrace（SSE 实时推送的 ReasoningTrace）
 *   3. /api/reasoning-traces/[traceId]（回放补全的完整 trace）
 *
 * 设计原则：
 *   - workflowRunId 优先：deliverable 任务从 DeliveryPlan 拉真实任务清单
 *   - 无 workflowRunId 时：退化为 msgTrace.steps（纯 chat 的内部步骤）
 *   - 三态齐全：loading / error / empty，避免假数据
 */

"use client"

import { useEffect, useState, useCallback } from "react"
import { apiClient, type WorkflowRunStatusResponse } from "@/lib/api-client"
// ─────────────────────────────────────────────
//  1. 任务清单（TaskExecution）数据契约
// ─────────────────────────────────────────────

export type TaskExecutionStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "blocked"

export interface TaskExecutionItem {
  /** 唯一 id：deliverable 用 plan step id；trace 用 step id；fallback 用 hash */
  id: string
  /** 任务名（人类可读） */
  label: string
  /** 任务描述（plan 节点的 actionType / trace 的 reasoning） */
  description?: string
  /** 任务状态 */
  status: TaskExecutionStatus
  /** 数据来源标识（用于 UI 标签：plan / trace / inferred） */
  source: "plan" | "trace" | "inferred"
  /** 节点类型（agent-call / skill-call / connector-call / llm.generate / ...） */
  nodeType?: string
  /** 责任人/执行人 */
  owner?: string
  /** 开始时间（ISO） */
  startedAt?: string
  /** 完成时间（ISO） */
  completedAt?: string
  /** 耗时（毫秒） */
  durationMs?: number
  /** 错误信息（失败时） */
  errorMessage?: string
  /** 是否有外部副作用（影响 UI 风险标签） */
  hasExternalSideEffect?: boolean
}

export interface UseTaskExecutionResult {
  /** 是否正在加载（拉取 workflowRun 状态） */
  loading: boolean
  /** 加载/解析错误 */
  error: string | null
  /** 任务清单 */
  items: TaskExecutionItem[]
  /** 整体进度（0-100） */
  progress: number
  /** 是否来自交付计划（deliverable） */
  fromPlan: boolean
  /** 关联的 workflowRunId（供跳转"查看工作流"使用） */
  workflowRunId: string | null
  /** 手动重试 */
  refetch: () => void
}

// ─────────────────────────────────────────────
//  2. 推理链（ReasoningChain）数据契约
// ─────────────────────────────────────────────

export interface ReasoningStepView {
  id: string
  type: string
  label: string
  status: string
  reasoning?: string
  modelUsed?: string
  durationMs?: number
  startedAt?: string
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
  dataSources?: Array<{
    type: "memory" | "skill" | "connector" | "policy" | "knowledge" | "document" | "other"
    id: string
    label: string
    excerpt?: string
  }>
  errorMessage?: string
}

export interface ReasoningReferenceView {
  id: string
  type: "memory" | "skill" | "connector" | "policy" | "knowledge" | "document" | "action_receipt" | "other"
  label: string
  excerpt?: string
  source?: string
  timestamp?: string
  meta?: Record<string, unknown>
}

export interface UseReasoningChainResult {
  loading: boolean
  error: string | null
  steps: ReasoningStepView[]
  references: ReasoningReferenceView[]
  traceId: string | null
  workflowRunId: string | null
  refetch: () => void
}

// ─────────────────────────────────────────────
//  3. 工具函数：把 plan + stepRun 合并成 todo
// ─────────────────────────────────────────────

/**
 * 从 /api/workflow-runs/[id]/status 响应中提取任务清单。
 * 优先 plan.steps（带语义和验收标准），回退 StepRun（带运行时状态）。
 */
function extractTaskItems(data: WorkflowRunStatusResponse | null): TaskExecutionItem[] {
  if (!data) return []

  const stepRunMap = new Map<string, { status: string; outputData: unknown; errorMessage: string | null }>()
  for (const sr of data.steps) {
    stepRunMap.set(sr.nodeId, {
      status: sr.status,
      outputData: sr.outputData,
      errorMessage: sr.errorMessage,
    })
  }

  if (data.plan?.steps?.length) {
    return data.plan.steps.map((s, idx) => {
      const sr = stepRunMap.get(s.id)
      const status: TaskExecutionStatus = (() => {
        if (!sr) return "pending"
        const m = sr.status.toLowerCase()
        if (m === "completed" || m === "success" || m === "succeeded") return "completed"
        if (m === "failed" || m === "error") return "failed"
        if (m === "running" || m === "in_progress") return "running"
        if (m === "skipped" || m === "cancelled") return "skipped"
        if (m === "waiting" || m === "blocked") return "blocked"
        return "pending"
      })()
      return {
        id: s.id || `plan-step-${idx}`,
        label: s.label,
        description: s.actionType,
        status,
        source: "plan" as const,
        nodeType: s.actionType,
        hasExternalSideEffect: s.hasExternalSideEffect,
        errorMessage: sr?.errorMessage || undefined,
      }
    })
  }

  // 兜底：只有 StepRun 没有 plan
  if (data.steps.length > 0) {
    return data.steps.map((sr, idx) => {
      const status: TaskExecutionStatus = (() => {
        const m = sr.status.toLowerCase()
        if (m === "completed" || m === "success" || m === "succeeded") return "completed"
        if (m === "failed" || m === "error") return "failed"
        if (m === "running" || m === "in_progress") return "running"
        if (m === "skipped" || m === "cancelled") return "skipped"
        if (m === "waiting" || m === "blocked") return "blocked"
        return "pending"
      })()
      return {
        id: sr.nodeId || `steprun-${idx}`,
        label: sr.nodeId || `节点 ${idx + 1}`,
        description: sr.nodeType,
        status,
        source: "trace" as const,
        nodeType: sr.nodeType,
        errorMessage: sr.errorMessage || undefined,
      }
    })
  }

  return []
}

// ─────────────────────────────────────────────
//  4. 工具函数：从 workflow 状态抽取参考资料
// ─────────────────────────────────────────────

function extractReferences(data: WorkflowRunStatusResponse | null): ReasoningReferenceView[] {
  if (!data) return []
  const refs: ReasoningReferenceView[] = []

  // Memory 引用
  for (const m of data.memories) {
    refs.push({
      id: m.id,
      type: "memory",
      label: m.summary || `记忆 ${m.id.slice(0, 8)}`,
      excerpt: m.summary,
      source: m.source,
      timestamp: m.createdAt,
      meta: { memoryType: m.type },
    })
  }

  // ActionReceipt 引用（真实外部执行证据）
  for (const r of data.actionReceipts) {
    refs.push({
      id: r.receiptId,
      type: "action_receipt",
      label: `${r.connectorId || "连接器"} ${r.outcome === "success" ? "✓" : "✗"}`,
      excerpt: r.failureReason || `耗时 ${r.durationMs ?? "?"}ms`,
      source: r.receiptHash,
      timestamp: r.executedAt,
      meta: {
        outcome: r.outcome,
        connectorId: r.connectorId,
        durationMs: r.durationMs,
        errorCode: r.errorCode,
        retryable: r.retryable,
      },
    })
  }

  return refs
}

// ─────────────────────────────────────────────
//  5. 工具函数：从 msgTrace 抽取步骤 + 数据源
// ─────────────────────────────────────────────

interface RawTraceStep {
  id?: string
  type?: string
  status?: string
  label?: string
  reasoning?: string
  modelUsed?: string
  durationMs?: number
  startedAt?: string
  completedAt?: string
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
  dataSources?: Array<{ type?: string; id?: string; label?: string; excerpt?: string }>
  blockedReason?: string
  fallbackReason?: string
  errorMessage?: string
}

interface RawTrace {
  traceId?: string
  steps?: RawTraceStep[]
}

function normalizeStep(s: RawTraceStep, idx: number): ReasoningStepView {
  return {
    id: s.id || `step-${idx}`,
    type: s.type || "unknown",
    label: s.label || s.type || `步骤 ${idx + 1}`,
    status: s.status || "pending",
    reasoning: s.reasoning,
    modelUsed: s.modelUsed,
    durationMs: s.durationMs,
    startedAt: s.startedAt,
    inputs: s.inputs,
    outputs: s.outputs,
    dataSources: (s.dataSources || []).map((ds) => ({
      type: (ds.type as ReasoningStepView["dataSources"] extends Array<infer T> ? T : never)["type"] || "other",
      id: ds.id || "unknown",
      label: ds.label || ds.id || "数据源",
      excerpt: ds.excerpt,
    })),
    errorMessage: s.blockedReason || s.fallbackReason || s.errorMessage,
  }
}

function extractStepsFromTrace(trace: RawTrace | null | undefined): ReasoningStepView[] {
  if (!trace?.steps) return []
  return trace.steps.map((s, idx) => normalizeStep(s, idx))
}

function extractReferencesFromTrace(trace: RawTrace | null | undefined): ReasoningReferenceView[] {
  if (!trace?.steps) return []
  const refs: ReasoningReferenceView[] = []
  for (const s of trace.steps) {
    for (const ds of s.dataSources || []) {
      refs.push({
        id: ds.id || `${s.id || "step"}-${ds.type || "ds"}`,
        type: (ds.type as ReasoningReferenceView["type"]) || "other",
        label: ds.label || ds.id || "数据源",
        excerpt: ds.excerpt,
        timestamp: s.startedAt,
      })
    }
  }
  return refs
}

function extractItemsFromTrace(trace: RawTrace | null | undefined): TaskExecutionItem[] {
  if (!trace?.steps) return []
  return trace.steps.map((s, idx) => {
    const status: TaskExecutionStatus = (() => {
      const m = (s.status || "").toLowerCase()
      if (m === "completed" || m === "passed" || m === "success") return "completed"
      if (m === "failed" || m === "error") return "failed"
      if (m === "running" || m === "in_progress") return "running"
      if (m === "blocked" || m === "fallback") return "blocked"
      return "pending"
    })()
    return {
      id: s.id || `trace-step-${idx}`,
      label: s.label || s.type || `步骤 ${idx + 1}`,
      description: s.reasoning?.slice(0, 200) || s.type,
      status,
      source: "trace" as const,
      nodeType: s.type,
      startedAt: s.startedAt,
      completedAt: s.completedAt,
      durationMs: s.durationMs,
      modelUsed: s.modelUsed,
      errorMessage: s.blockedReason || s.fallbackReason || s.errorMessage,
    }
  })
}

// ─────────────────────────────────────────────
//  6. useTaskExecution：优先 workflowRun，否则 trace
// ─────────────────────────────────────────────

export function useTaskExecution(params: {
  workflowRunId?: string | null
  /** 退化路径：SSE 推送的 trace */
  trace?: RawTrace | null
  /** 是否流式中（流式中使用 SSE 实时 trace） */
  streaming?: boolean
}): UseTaskExecutionResult {
  const { workflowRunId, trace } = params
  // 仅作未使用占位（保持对外语义，提示流式中应优先用 trace）
  void params.streaming

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<WorkflowRunStatusResponse | null>(null)
  const [tick, setTick] = useState(0)

  const refetch = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    if (!workflowRunId) return
    let alive = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setError(null)
    apiClient
      .getWorkflowRunStatus(workflowRunId)
      .then((res) => {
        if (!alive) return
        const payload = res as WorkflowRunStatusResponse
        // P2-3.2 修复(2026-07-17): 后端对未找到的 workflowRun 返回 status='not_found'
        //   (而非 404), 让前端走「暂无任务」占位而非「加载失败」红色错误。
        if (payload?.status === "not_found") {
          // 视为数据空, 不设 error
          setData(payload)
        } else {
          setData(payload)
        }
      })
      .catch((err) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!alive) return
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [workflowRunId, tick])

  // 计算任务清单：优先 plan，退化 trace
  // P2-3.2: 后端 status='not_found' 时 plan=null + steps=[] → extractTaskItems 返回 [],
  //   此时若 trace 流式存在, 退化到 extractItemsFromTrace (用上游 SSE 已推的 steps)。
  const items = (() => {
    if (workflowRunId && data?.status !== "not_found") {
      return extractTaskItems(data)
    }
    return extractItemsFromTrace(trace)
  })()

  // 计算进度
  const progress = (() => {
    if (!workflowRunId) {
      if (items.length === 0) return 0
      const done = items.filter((i) => i.status === "completed").length
      return Math.round((done / items.length) * 100)
    }
    return data?.progress ?? (items.length > 0
      ? Math.round((items.filter((i) => i.status === "completed").length / items.length) * 100)
      : 0)
  })()

  return {
    loading: !!workflowRunId && loading,
    // P2-3.2 修复(2026-07-17): data.status='not_found' 视为「数据空」, 不算 error;
    //   只有真正的网络 / 解析失败才抛 error 给前端展示红色「加载失败」。
    error:
      !!workflowRunId && data?.status !== "not_found" ? error : null,
    items,
    progress,
    fromPlan: !!workflowRunId && data?.status !== "not_found" && !!data?.plan,
    workflowRunId: workflowRunId || null,
    refetch,
  }
}

// ─────────────────────────────────────────────
//  7. useReasoningChain：组合 trace + workflowRun 状态
// ─────────────────────────────────────────────

export function useReasoningChain(params: {
  traceId?: string | null
  workflowRunId?: string | null
  /** SSE 实时推送的 trace（流式中以这个为准） */
  liveTrace?: RawTrace | null
  /** 是否流式中 */
  streaming?: boolean
}): UseReasoningChainResult {
  const { traceId, workflowRunId, liveTrace, streaming } = params

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [storedTrace, setStoredTrace] = useState<RawTrace | null>(null)
  const [workflowData, setWorkflowData] = useState<WorkflowRunStatusResponse | null>(null)
  const [tick, setTick] = useState(0)

  const refetch = useCallback(() => setTick((t) => t + 1), [])

  // 1) 拉取持久化的完整 trace（仅在非流式 + 有 traceId 时）
  useEffect(() => {
    if (streaming) return
    if (!traceId) return
    let alive = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    fetch(`/api/reasoning-traces/${encodeURIComponent(traceId)}`)
      .then((r) => r.json())
      .then((json) => {
        if (!alive) return
        // P2-3.2 修复(2026-07-17): 后端对未找到的 trace 返回 success=true + data=null
        //   而不是 404 "Trace not found"。避免前端展示「推理链路加载失败」红色错误
        //   误导用户认为系统故障——这其实是数据缺失(SSE 丢包 / 刷新页面 / 流中断)。
        if (json?.success && json.data) {
          setStoredTrace(json.data as RawTrace)
          setError(null)
        } else if (json?.success && json.data === null) {
          // 数据空 — 视为「暂无推理轨迹」, 不设 error
          setStoredTrace(null)
          setError(null)
        } else {
          // success=false 才是真正的服务器错误
          setError(json?.error || "trace 加载失败")
        }
      })
      .catch((err) => {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!alive) return
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [traceId, streaming, tick])

  // 2) 拉取 workflow 状态（用于补全 ActionReceipt / Memory 引用）
  useEffect(() => {
    if (!workflowRunId) return
    let alive = true
    apiClient
      .getWorkflowRunStatus(workflowRunId)
      .then((res) => {
        if (!alive) return
        setWorkflowData(res as WorkflowRunStatusResponse)
      })
      .catch(() => {
        if (!alive) return
        // 容错：拉取失败不影响主链路
        setWorkflowData(null)
      })
    return () => {
      alive = false
    }
  }, [workflowRunId, tick])

  // 决定主 trace：流式 → liveTrace；否则 storedTrace；再否则 liveTrace（兼容回放）
  const effectiveTrace: RawTrace | null | undefined = streaming
    ? liveTrace
    : storedTrace || liveTrace

  const steps = extractStepsFromTrace(effectiveTrace)
  const traceRefs = extractReferencesFromTrace(effectiveTrace)
  const workflowRefs = extractReferences(workflowData)
  // 去重（按 id+type）
  const refMap = new Map<string, ReasoningReferenceView>()
  for (const r of [...traceRefs, ...workflowRefs]) {
    const key = `${r.type}:${r.id}`
    if (!refMap.has(key)) refMap.set(key, r)
  }
  const references = Array.from(refMap.values())

  return {
    loading,
    error,
    steps,
    references,
    traceId: effectiveTrace?.traceId || traceId || null,
    workflowRunId: workflowRunId || null,
    refetch,
  }
}
