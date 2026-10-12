/**
 * useAnswerExecutionProposal — Answer 级别的执行提案管理
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — Answer 级别执行提案管理与创建。
 *
 * 职责：
 * - 从 AnswerViewModel.execution 读取 proposals 投影
 * - 创建新的执行提案（POST /api/conversations/execution-proposals）
 * - 合并 SSE 更新的 proposals
 * - explain-only answer（无 execution 或 proposals 为空）不显示 CTA
 *
 * 禁止：
 * - UI 不得 patch proposals（只来自 Hermes 聚合）
 * - 不得从 Markdown 或模型文本推断执行动作
 * - 不得生成 TaskEnvelope/WorkflowRun
 */
"use client"

import { useState, useCallback, useMemo, useRef, useEffect, startTransition } from "react"
import { getAnswerRuntimeGate } from "@/lib/answer-runtime-gate"
import type {
  AnswerViewModel,
  ExecutionProposalProjection,
  ExecutionProposalStatus,
  ProposalApprovalStatus,
  AutomationLevel,
  RiskLevel,
} from "@orrix/agent-os/event-contracts"

export interface UseAnswerExecutionProposalOptions {
  answer: AnswerViewModel | null
  conversationId: string | null
  /** 默认 true */
  enabled?: boolean
}

export interface UseAnswerExecutionProposalReturn {
  proposals: ExecutionProposalProjection[]
  hasProposals: boolean
  /** executionCandidates.length > 0 && feature gate enabled */
  canCreateProposal: boolean
  createProposal: (input: {
    userIntentSummary: string
    selectedActionIds: string[]
  }) => Promise<{ proposalId?: string; error?: string }>
  isCreating: boolean
  createError: string | null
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

/**
 * 从提案状态推导审批状态（用于乐观投影）。
 * 真实审批状态由 Hermes 聚合，此函数仅在创建后暂未收到 SSE 更新时使用。
 */
function deriveApprovalStatus(
  status: ExecutionProposalStatus,
): ProposalApprovalStatus {
  switch (status) {
    case "approval_required":
      return "pending"
    case "blocked":
      return "blocked"
    default:
      return "not_required"
  }
}

interface CreateProposalApiResponse {
  success?: boolean
  data?: {
    proposalId?: string
    status?: ExecutionProposalStatus
    automationLevel?: AutomationLevel
    riskLevel?: RiskLevel
    requiresHumanApproval?: boolean
    approvalCheckpointId?: string | null
    blockedReason?: string | null
    auditTraceId?: string
  }
  error?: string
  message?: string
}

/**
 * 合并 proposals：以 server proposals 为准（按 proposalId 替换），
 * 保留 prev 中 server 尚未返回的本地条目。
 */
function mergeProposals(
  prev: ExecutionProposalProjection[],
  serverProposals: ExecutionProposalProjection[],
): ExecutionProposalProjection[] {
  if (serverProposals.length === 0) return prev
  const serverIds = new Set(serverProposals.map((p) => p.proposalId))
  const localOnly = prev.filter((p) => !serverIds.has(p.proposalId))
  return [...serverProposals, ...localOnly]
}

// ============================================================
// Hook
// ============================================================

export function useAnswerExecutionProposal(
  options: UseAnswerExecutionProposalOptions,
): UseAnswerExecutionProposalReturn {
  const { answer, conversationId, enabled = true } = options

  const gate = useMemo(() => getAnswerRuntimeGate(), [])

  // proposals 初始值来自 answer.execution.proposals
  const [proposals, setProposals] = useState<ExecutionProposalProjection[]>(
    () => answer?.execution?.proposals ?? [],
  )
  const [isCreating, setIsCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // 跟踪当前 answerId，用于区分 answer 切换与 SSE 更新
  const lastAnswerIdRef = useRef<string | null>(answer?.answerId ?? null)

  // answer 变化时同步 proposals
  // - answer 切换（answerId 变化）→ 重置 proposals
  // - 同一 answer 的 SSE 更新 → 合并 Hermes 聚合的 proposals（UI 不得 patch）
  useEffect(() => {
    const currentAnswerId = answer?.answerId ?? null
    const serverProposals = answer?.execution?.proposals ?? []

    if (currentAnswerId !== lastAnswerIdRef.current) {
      // answer 切换，重置 proposals
      lastAnswerIdRef.current = currentAnswerId
      startTransition(() => {
        setProposals(serverProposals)
        setCreateError(null)
      })
    } else if (currentAnswerId !== null) {
      // 同一 answer，合并 Hermes 聚合的 proposals
      startTransition(() => {
        setProposals((prev) => mergeProposals(prev, serverProposals))
      })
    }
  }, [answer])

  const canCreateProposal = useMemo(() => {
    if (!enabled || !gate.enabled) return false
    if (!answer?.answerId || !conversationId) return false
    return (answer.executionCandidates?.length ?? 0) > 0
  }, [enabled, gate.enabled, answer, conversationId])

  const createProposal = useCallback(
    async (input: {
      userIntentSummary: string
      selectedActionIds: string[]
    }): Promise<{ proposalId?: string; error?: string }> => {
      if (!enabled) {
        return { error: "Hook 未启用" }
      }
      if (!gate.enabled) {
        return { error: "FEATURE_DISABLED" }
      }
      if (!answer?.answerId) {
        return { error: "ANSWER_NOT_FOUND" }
      }
      if (!conversationId) {
        return { error: "CONVERSATION_REQUIRED" }
      }
      if (
        !input.userIntentSummary?.trim() ||
        !input.selectedActionIds?.length
      ) {
        return { error: "INVALID_INPUT" }
      }

      setIsCreating(true)
      setCreateError(null)

      try {
        const res = await fetch("/api/conversations/execution-proposals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            answerId: answer.answerId,
            conversationId,
            intent: {
              userIntentSummary: input.userIntentSummary,
              selectedActionIds: input.selectedActionIds,
            },
            clientRequestId: generateClientRequestId(),
          }),
        })

        const body =
          (await res.json().catch(() => null)) as CreateProposalApiResponse | null

        if (!res.ok || !body?.success) {
          const errCode = body?.error ?? "CREATE_FAILED"
          const errMsg = body?.message ?? errCode
          setCreateError(errMsg)
          return { error: errCode }
        }

        const data = body.data
        if (data?.proposalId) {
          // 成功后将新 proposal 添加到 proposals 列表（乐观投影）
          // 真实投影由后续 SSE / Hermes 聚合更新覆盖
          const optimisticProposal: ExecutionProposalProjection = {
            proposalId: data.proposalId,
            title: input.userIntentSummary.slice(0, 200),
            status: data.status ?? "draft",
            automationLevel: data.automationLevel ?? "L3",
            riskLevel: data.riskLevel ?? "low",
            approvalStatus: deriveApprovalStatus(data.status ?? "draft"),
            requiresHumanApproval: data.requiresHumanApproval ?? false,
            taskId: null,
            workflowRunId: null,
            executionSummaryId: null,
            receiptCompleteness: "not_applicable",
            updatedAt: new Date().toISOString(),
          }
          setProposals((prev) =>
            mergeProposals(prev, [optimisticProposal]),
          )
          return { proposalId: data.proposalId }
        }

        return {}
      } catch (e) {
        const errMsg = e instanceof Error ? e.message.slice(0, 200) : "创建失败"
        setCreateError(errMsg)
        return { error: "REQUEST_FAILED" }
      } finally {
        setIsCreating(false)
      }
    },
    [enabled, gate.enabled, answer, conversationId],
  )

  return {
    proposals,
    hasProposals: proposals.length > 0,
    canCreateProposal,
    createProposal,
    isCreating,
    createError,
  }
}
