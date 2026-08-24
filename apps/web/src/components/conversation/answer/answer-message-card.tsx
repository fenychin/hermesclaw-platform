/**
 * AnswerMessageCard — AnswerViewModel 驱动的结构化回答卡片
 *
 * HermesClaw V3 第 3 批核心组件。
 * 域：UI Projection — AnswerViewModel 的受限投影。
 *
 * 以 AnswerViewModel 为唯一结构化回答渲染源。
 * 不从 content 字符串推导治理、证据或状态。
 * MarkdownRenderer 仅用于渲染 section.bodyMarkdown。
 *
 * 视觉区块顺序：
 * 1. Answer header（title + status badge）
 * 2. Executive summary
 * 3. Main answer sections
 * 4. Structured tables
 * 5. Unverified claims（存在时）
 * 6. Evidence panel
 * 7. Quality panel（可折叠）
 * 8. Governance bar
 * 9. Execution proposal panel（第 4 批-4.3 新增）
 * 10. Action bar
 */
"use client"

import { useState, useCallback, memo } from "react"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import type { AnswerStreamUiState } from "@/types/answer-ui"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

import { AnswerStatusBadge } from "./answer-status-badge"
import { AnswerSummary } from "./answer-summary"
import { AnswerSectionList } from "./answer-section-list"
import { AnswerTable } from "./answer-table"
import { AnswerUnverifiedClaims } from "./answer-unverified-claims"
import { AnswerEvidencePanel } from "./answer-evidence-panel"
import { AnswerEvidenceDrawer } from "./answer-evidence-drawer"
import { AnswerQualityPanel } from "./answer-quality-panel"
import { AnswerGovernanceBar } from "./answer-governance-bar"
import { AnswerDecisionTrail } from "./answer-decision-trail"
import { AnswerCopyButton } from "./answer-copy-button"
import { AnswerCardErrorBoundary } from "./answer-card-error-boundary"
import { extractCopyableText } from "./answer-card-utils"
import { ExecutionProposalPanel } from "../execution/execution-proposal-panel"

export interface AnswerMessageCardProps {
  answer: AnswerViewModel
  userQuerySummary?: string
  isStreaming?: boolean
  streamState?: AnswerStreamUiState
  onRetry?: () => void
  onOpenApproval?: (approvalCheckpointId: string) => void
  onOpenTrace?: (traceId: string) => void
  onOpenWorkflow?: (workflowRunId: string) => void
  onOpenTask?: (taskId: string) => void
  /** 确认并提交 Hermes（dispatch）回调 */
  onConfirmDispatch?: (proposalId: string) => void
  /** 请求取消回调 */
  onRequestProposalCancel?: (proposalId: string) => void
  /** 请求回滚回调 */
  onRequestProposalRollback?: (proposalId: string, reason: string) => void
  className?: string
}

export const AnswerMessageCard = memo(function AnswerMessageCard({
  answer,
  userQuerySummary,
  streamState,
  onRetry,
  onOpenApproval,
  onOpenTrace,
  onOpenWorkflow,
  onOpenTask,
  onConfirmDispatch,
  onRequestProposalCancel,
  onRequestProposalRollback,
  className,
}: AnswerMessageCardProps) {
  const [evidenceDrawerOpen, setEvidenceDrawerOpen] = useState(false)

  const handleOpenEvidence = useCallback(() => {
    setEvidenceDrawerOpen(true)
  }, [])

  const handleRetry = useCallback(() => {
    onRetry?.()
  }, [onRetry])

  const canRetry =
    (answer.status === "failed" || answer.status === "partial") && onRetry

  return (
    <AnswerCardErrorBoundary traceId={answer.governance.auditTraceId}>
      <div
        className={cn(
          "rounded-lg border border-border bg-card p-4 space-y-4",
          className,
        )}
        data-answer-id={answer.answerId}
        role="article"
        aria-label="结构化回答"
      >
        {/* 1. Answer Header */}
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">
            {answer.title ?? "回答"}
          </h3>
          <AnswerStatusBadge
            status={answer.status}
            fallbackApplied={answer.quality.fallbackApplied}
          />
        </div>

        {/* 用户问题摘要 */}
        {userQuerySummary && (
          <p className="text-xs text-muted-foreground border-l-2 border-border pl-2">
            {userQuerySummary}
          </p>
        )}

        {/* 2. Executive Summary */}
        <AnswerSummary summary={answer.executiveSummary} />

        {/* 3. Main Answer Sections */}
        <AnswerSectionList sections={answer.sections} />

        {/* 4. Structured Tables */}
        {answer.tables.length > 0 && (
          <div className="space-y-3">
            {answer.tables.map((table) => (
              <AnswerTable key={table.tableId} table={table} />
            ))}
          </div>
        )}

        {/* 5. Unverified Claims */}
        <AnswerUnverifiedClaims claims={answer.unverifiedClaims} />

        {/* 6. Evidence Panel */}
        <AnswerEvidencePanel
          evidence={answer.evidence}
          receiptCompleteness={answer.governance.receiptCompleteness}
          eventStreamStatus={answer.governance.eventStreamStatus}
          onOpenEvidence={handleOpenEvidence}
        />

        {/* 7. Quality Panel */}
        <AnswerQualityPanel
          quality={answer.quality}
        />

        {/* Decision Trail */}
        <AnswerDecisionTrail
          status={answer.status}
          governance={answer.governance}
          quality={answer.quality}
          streamState={streamState}
          traceId={answer.governance.auditTraceId}
          evidenceCount={answer.evidence.length}
          onOpenTrace={onOpenTrace}
        />

        {/* 8. Governance Bar */}
        <AnswerGovernanceBar
          governance={answer.governance}
          onOpenApproval={onOpenApproval}
          onOpenTrace={onOpenTrace}
          onOpenTask={onOpenTask}
          onOpenWorkflow={onOpenWorkflow}
        />

        {/* 9. Execution Proposal Panel（第 4 批-4.3 新增） */}
        {answer.execution?.proposals && answer.execution.proposals.length > 0 && (
          <ExecutionProposalPanel
            proposals={answer.execution.proposals}
            onConfirmDispatch={onConfirmDispatch}
            onRequestCancel={onRequestProposalCancel}
            onRequestRollback={onRequestProposalRollback}
            onOpenApproval={(_pid, checkpointId) => onOpenApproval?.(checkpointId)}
            onOpenTrace={(_pid, traceId) => onOpenTrace?.(traceId)}
            onOpenTask={(_pid, taskId) => onOpenTask?.(taskId)}
            onOpenWorkflow={(_pid, runId) => onOpenWorkflow?.(runId)}
          />
        )}

        {/* 10. Action Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/50">
          <AnswerCopyButton text={extractCopyableText(answer)} />
          {canRetry && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleRetry}
            >
              重试
            </Button>
          )}
        </div>

        {/* Evidence Drawer */}
        <AnswerEvidenceDrawer
          open={evidenceDrawerOpen}
          onOpenChange={setEvidenceDrawerOpen}
          evidence={answer.evidence}
          governance={answer.governance}
        />
      </div>
    </AnswerCardErrorBoundary>
  )
})
