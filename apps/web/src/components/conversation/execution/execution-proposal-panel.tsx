/**
 * ExecutionProposalPanel — 执行提案主容器
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — AnswerViewModel.execution.proposals 的渲染容器。
 *
 * 接收 proposals: ExecutionProposalProjection[] 和回调，渲染多个 ExecutionProposalCard。
 *
 * 行为约束：
 * - explain-only answer（proposals 为空或不存在）不显示任何内容
 * - 同 proposal 的更新替换既有卡片，不重复插入（用 proposalId 做 key）
 * - 不从 Markdown 或模型文本推断执行动作
 * - 不调用 connector / OpenClaw API
 *
 * 可选恢复横幅：SSE 断开时为指定 proposalId 显示恢复入口，
 * 恢复仅拉取快照，绝不重新 dispatch。
 */
"use client"

import { memo, useMemo } from "react"
import { cn } from "@/lib/utils"
import type {
  ExecutionProposalProjection,
  ExecutionProposal,
  ExecutionEvent,
  EvidenceRef,
  ExecutionSummary,
} from "@orrix/agent-os/event-contracts"
import { ExecutionProposalCard } from "./execution-proposal-card"
import { ExecutionProposalRecoveryBanner } from "./execution-proposal-recovery-banner"

/** 单个提案的详情数据包 */
export interface ProposalDetailData {
  proposalDetail?: ExecutionProposal
  events?: ExecutionEvent[]
  evidenceRefs?: EvidenceRef[]
  executionSummary?: ExecutionSummary | null
  receiptCount?: number
}

/** 按 proposalId 索引的详情数据 */
export type ProposalDetailMap = Record<string, ProposalDetailData>

export interface ExecutionProposalPanelProps {
  /** 执行提案 UI 投影列表（Hermes projection，只读） */
  proposals: ExecutionProposalProjection[]
  /** 按 proposalId 索引的详情数据（可选） */
  details?: ProposalDetailMap
  /** 确认并提交 Hermes 回调 */
  onConfirmDispatch?: (proposalId: string) => void
  /** 请求取消回调 */
  onRequestCancel?: (proposalId: string) => void
  /** 请求回滚回调 */
  onRequestRollback?: (proposalId: string, reason: string) => void
  /** 审批入口回调 */
  onOpenApproval?: (proposalId: string, approvalCheckpointId: string) => void
  /** 追踪入口回调 */
  onOpenTrace?: (proposalId: string, auditTraceId: string) => void
  /** Task 入口回调 */
  onOpenTask?: (proposalId: string, taskId: string) => void
  /** Workflow 入口回调 */
  onOpenWorkflow?: (proposalId: string, workflowRunId: string) => void
  /** 恢复配置：SSE 断开时需显示恢复横幅的 proposalId 列表 */
  recovery?: {
    disconnectedProposalIds: string[]
    onRecover: (
      proposalId: string,
    ) => Promise<ExecutionProposalProjection | null | undefined>
    onRecovered?: (projection: ExecutionProposalProjection) => void
  }
  className?: string
}

export const ExecutionProposalPanel = memo(
  function ExecutionProposalPanel({
    proposals,
    details,
    onConfirmDispatch,
    onRequestCancel,
    onRequestRollback,
    onOpenApproval,
    onOpenTrace,
    onOpenTask,
    onOpenWorkflow,
    recovery,
    className,
  }: ExecutionProposalPanelProps) {
    // 用 proposalId 做 key：同 proposal 的更新替换既有卡片，不重复插入
    // 注意：hooks 必须在条件返回之前调用
    const disconnectedSet = useMemo(
      () => new Set(recovery?.disconnectedProposalIds ?? []),
      [recovery?.disconnectedProposalIds],
    )

    // explain-only answer：无提案不渲染任何内容
    if (!proposals || proposals.length === 0) {
      return null
    }

    return (
      <div className={cn("space-y-3", className)} aria-label="执行提案列表">
        {proposals.map((proposal) => {
          const detail = details?.[proposal.proposalId]
          const isDisconnected = disconnectedSet.has(proposal.proposalId)

          return (
            <div key={proposal.proposalId} className="space-y-2">
              {isDisconnected && recovery && (
                <ExecutionProposalRecoveryBanner
                  proposalId={proposal.proposalId}
                  onRecover={recovery.onRecover}
                  onRecovered={recovery.onRecovered}
                />
              )}
              <ExecutionProposalCard
                proposal={proposal}
                proposalDetail={detail?.proposalDetail}
                events={detail?.events}
                evidenceRefs={detail?.evidenceRefs}
                executionSummary={detail?.executionSummary}
                receiptCount={detail?.receiptCount}
                onConfirmDispatch={
                  onConfirmDispatch
                    ? () => onConfirmDispatch(proposal.proposalId)
                    : undefined
                }
                onRequestCancel={
                  onRequestCancel
                    ? () => onRequestCancel(proposal.proposalId)
                    : undefined
                }
                onRequestRollback={
                  onRequestRollback
                    ? (reason: string) =>
                        onRequestRollback(proposal.proposalId, reason)
                    : undefined
                }
                onOpenApproval={
                  onOpenApproval
                    ? (approvalCheckpointId: string) =>
                        onOpenApproval(proposal.proposalId, approvalCheckpointId)
                    : undefined
                }
                onOpenTrace={
                  onOpenTrace
                    ? (auditTraceId: string) =>
                        onOpenTrace(proposal.proposalId, auditTraceId)
                    : undefined
                }
                onOpenTask={
                  onOpenTask
                    ? (taskId: string) =>
                        onOpenTask(proposal.proposalId, taskId)
                    : undefined
                }
                onOpenWorkflow={
                  onOpenWorkflow
                    ? (workflowRunId: string) =>
                        onOpenWorkflow(proposal.proposalId, workflowRunId)
                    : undefined
                }
              />
            </div>
          )
        })}
      </div>
    )
  },
)
