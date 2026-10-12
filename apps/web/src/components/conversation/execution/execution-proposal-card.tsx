/**
 * ExecutionProposalCard — 单张执行提案卡片
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — ExecutionProposalProjection 的受限投影。
 *
 * 展示四问的默认摘要 + 可展开的详情：
 * 1. 当前输入：userIntentSummary（禁止显示敏感 input/credential/完整第三方 payload）
 * 2. 当前 AI 决策：title, rationale, step 列表, status, riskLevel, automationLevel
 * 3. 当前执行证据：event count, receipt completeness, receipt summary, ExecutionSummary, evidence 引用
 * 4. 当前人工控制点：approvalStatus, approvalCheckpointId, auditTraceId, Task/Workflow ID, cancel/rollback 是否可用
 *
 * 默认摘要格式：
 *   执行提案
 *   状态：{status}  风险：{riskLevel}  自动化：{automationLevel}
 *   审批：{approvalStatus}  步骤：N  回执完整度：{receiptCompleteness}
 *   [查看计划] [查看证据] [查看追踪]
 *
 * 包含 ExecutionProposalStatusBadge 与 ExecutionProposalActionBar。
 *
 * 强制约束：
 * - 不调用 connector / OpenClaw API
 * - 不从 Markdown 或模型文本推断执行动作
 * - blocked 显示 BlockedState，不显示任何执行 CTA
 * - approved 仅显示"确认并提交 Hermes"，不显示"立即执行"
 */
"use client"

import { memo, useState, useCallback, useId } from "react"
import { ChevronDown, ListTree, FileText, ExternalLink } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type {
  ExecutionProposalProjection,
  ExecutionProposal,
  ExecutionEvent,
  EvidenceRef,
  ExecutionSummary,
} from "@orrix/agent-os/event-contracts"
import {
  getProposalStatusLabel,
  getRiskLevelLabel,
  getAutomationLevelLabel,
  getApprovalStatusLabel,
  getReceiptCompletenessLabel,
  isLiveStatus,
} from "./execution-proposal-utils"
import { ExecutionProposalStatusBadge } from "./execution-proposal-status-badge"
import { ExecutionProposalActionBar } from "./execution-proposal-action-bar"
import { ExecutionProposalGovernance } from "./execution-proposal-governance"
import { ExecutionProposalStepList } from "./execution-proposal-step-list"
import { ExecutionProposalEvidence } from "./execution-proposal-evidence"
import { ExecutionProposalEventTimeline } from "./execution-proposal-event-timeline"
import { ExecutionProposalReceiptSummary } from "./execution-proposal-receipt-summary"
import { ExecutionProposalBlockedState } from "./execution-proposal-blocked-state"
import { ExecutionProposalConfirmDialog } from "./execution-proposal-confirm-dialog"
import { ExecutionProposalCancelDialog } from "./execution-proposal-cancel-dialog"
import { ExecutionProposalRollbackPanel } from "./execution-proposal-rollback-panel"
import { RelativeTime } from "@/components/common/relative-time"

export interface ExecutionProposalCardProps {
  /** 执行提案 UI 投影（只读，Hermes projection） */
  proposal: ExecutionProposalProjection
  /** 完整提案详情（用于展开四问详情；不存在时仅显示默认摘要） */
  proposalDetail?: ExecutionProposal
  /** 执行事件列表（可选，用于时间线） */
  events?: ExecutionEvent[]
  /** 证据引用列表（可选） */
  evidenceRefs?: EvidenceRef[]
  /** 执行摘要（可选，completed 必须有真实 summary） */
  executionSummary?: ExecutionSummary | null
  /** 回执数量（可选） */
  receiptCount?: number
  /** 确认并提交 Hermes 回调（approved 状态） */
  onConfirmDispatch?: () => void
  /** 请求取消回调（queued/dispatching/running 状态） */
  onRequestCancel?: () => void
  /** 请求回滚回调（completed/partial/failed/rollback_required 状态） */
  onRequestRollback?: (reason: string) => void
  /** 审批入口回调 */
  onOpenApproval?: (approvalCheckpointId: string) => void
  /** 追踪入口回调 */
  onOpenTrace?: (auditTraceId: string) => void
  /** Task 入口回调 */
  onOpenTask?: (taskId: string) => void
  /** Workflow 入口回调 */
  onOpenWorkflow?: (workflowRunId: string) => void
  className?: string
}

export const ExecutionProposalCard = memo(
  function ExecutionProposalCard({
    proposal,
    proposalDetail,
    events,
    evidenceRefs,
    executionSummary,
    receiptCount,
    onConfirmDispatch,
    onRequestCancel,
    onRequestRollback,
    onOpenApproval,
    onOpenTrace,
    onOpenTask,
    onOpenWorkflow,
    className,
  }: ExecutionProposalCardProps) {
    const [expanded, setExpanded] = useState(false)
    const [confirmOpen, setConfirmOpen] = useState(false)
    const [cancelOpen, setCancelOpen] = useState(false)
    const [rollbackOpen, setRollbackOpen] = useState(false)

    const contentId = useId()
    const buttonId = useId()

    const handleToggleExpand = useCallback(() => {
      setExpanded((v) => !v)
    }, [])

    const handleViewPlan = useCallback(() => {
      setExpanded(true)
    }, [])

    const handleViewEvidence = useCallback(() => {
      setExpanded(true)
    }, [])

    const handleViewTrace = useCallback(() => {
      if (proposalDetail?.auditTraceId && onOpenTrace) {
        onOpenTrace(proposalDetail.auditTraceId)
      }
    }, [proposalDetail, onOpenTrace])

    const handleDispatchClick = useCallback(() => {
      // 有详情时走确认弹窗；无详情时直接回调（由父层处理确认）
      if (proposalDetail) {
        setConfirmOpen(true)
      } else {
        onConfirmDispatch?.()
      }
    }, [proposalDetail, onConfirmDispatch])

    const handleConfirmDispatch = useCallback(() => {
      onConfirmDispatch?.()
    }, [onConfirmDispatch])

    const handleCancelClick = useCallback(() => {
      setCancelOpen(true)
    }, [])

    const handleConfirmCancel = useCallback(() => {
      onRequestCancel?.()
    }, [onRequestCancel])

    const handleRollbackClick = useCallback(() => {
      setRollbackOpen((v) => !v)
    }, [])

    const handleRequestRollback = useCallback(
      (reason: string) => {
        onRequestRollback?.(reason)
      },
      [onRequestRollback],
    )

    const isBlocked = proposal.status === "blocked"
    const stepCount = proposalDetail?.steps.length
    const eventCount = events?.length ?? 0
    const liveStatus = isLiveStatus(proposal.status)

    return (
      <div
        className={cn(
          "rounded-lg border border-border bg-card p-4 space-y-3",
          className,
        )}
        data-proposal-id={proposal.proposalId}
        role="article"
        aria-label="执行提案"
        aria-live={liveStatus ? "polite" : undefined}
      >
        {/* Header：标题 + 状态徽章 */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-semibold text-foreground break-words">
              执行提案
            </h4>
            <p className="text-xs text-muted-foreground mt-0.5 break-words">
              {proposal.title}
            </p>
          </div>
          <ExecutionProposalStatusBadge status={proposal.status} />
        </div>

        {/* 默认摘要 */}
        <div className="rounded-md border border-border bg-muted/20 p-3 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <SummaryField
              label="状态"
              value={getProposalStatusLabel(proposal.status)}
            />
            <SummaryField
              label="风险"
              value={getRiskLevelLabel(proposal.riskLevel)}
            />
            <SummaryField
              label="自动化"
              value={getAutomationLevelLabel(proposal.automationLevel)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <SummaryField
              label="审批"
              value={getApprovalStatusLabel(proposal.approvalStatus)}
            />
            <SummaryField
              label="步骤"
              value={stepCount != null ? `${stepCount}` : "—"}
            />
            <SummaryField
              label="回执完整度"
              value={getReceiptCompletenessLabel(proposal.receiptCompleteness)}
            />
          </div>

          {/* 操作按钮：查看计划 / 查看证据 / 查看追踪 */}
          <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-border/50">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleViewPlan}
              aria-label="查看执行计划"
            >
              <ListTree className="mr-1 h-3 w-3" aria-hidden="true" />
              查看计划
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleViewEvidence}
              aria-label="查看执行证据"
            >
              <FileText className="mr-1 h-3 w-3" aria-hidden="true" />
              查看证据
            </Button>
            {proposalDetail?.auditTraceId && onOpenTrace && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={handleViewTrace}
                aria-label="查看审计追踪"
              >
                <ExternalLink className="mr-1 h-3 w-3" aria-hidden="true" />
                查看追踪
              </Button>
            )}
            <button
              type="button"
              id={buttonId}
              onClick={handleToggleExpand}
              aria-expanded={expanded}
              aria-controls={contentId}
              className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {expanded ? "收起详情" : "展开详情"}
              <ChevronDown
                className={cn(
                  "h-3 w-3 transition-transform",
                  expanded ? "rotate-0" : "-rotate-90",
                )}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {/* 更新时间 */}
        <p className="text-xs text-muted-foreground/70">
          更新：<RelativeTime value={proposal.updatedAt} />
        </p>

        {/* 阻断状态（不显示任何执行 CTA） */}
        {isBlocked && proposalDetail?.blockedReason && (
          <ExecutionProposalBlockedState
            blockedReason={proposalDetail.blockedReason}
          />
        )}

        {/* 回滚面板（请求回滚时展开） */}
        {rollbackOpen && onRequestRollback && (
          <ExecutionProposalRollbackPanel
            rollbackReason={proposalDetail?.rollbackReason}
            onRequestRollback={handleRequestRollback}
            proposalTitle={proposal.title}
          />
        )}

        {/* 展开详情：四问 */}
        {expanded && (
          <div
            id={contentId}
            role="region"
            aria-labelledby={buttonId}
            className="space-y-3"
          >
            {/* 四问 1：当前输入 */}
            {proposalDetail?.userIntentSummary && (
              <div className="rounded-md border border-border bg-muted/20 p-3 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  当前输入
                </p>
                <p className="text-xs text-foreground/80 break-words">
                  {proposalDetail.userIntentSummary}
                </p>
                <p className="text-xs text-muted-foreground/60">
                  已脱敏，不包含 credential / 完整第三方 payload。
                </p>
              </div>
            )}

            {/* 四问 2：当前 AI 决策 */}
            {proposalDetail && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  当前 AI 决策
                </p>
                {proposalDetail.rationale && (
                  <div className="rounded-md border border-border bg-muted/20 p-3">
                    <p className="text-xs text-muted-foreground/70">理由</p>
                    <p className="text-xs text-foreground/80 break-words mt-0.5">
                      {proposalDetail.rationale}
                    </p>
                  </div>
                )}
                <ExecutionProposalStepList steps={proposalDetail.steps} />
              </div>
            )}

            {/* 四问 3：当前执行证据 */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                当前执行证据
              </p>
              <ExecutionProposalReceiptSummary
                receiptCompleteness={proposal.receiptCompleteness}
                receiptCount={receiptCount}
              />
              <ExecutionProposalEvidence
                eventCount={eventCount}
                receiptCompleteness={proposal.receiptCompleteness}
                receiptCount={receiptCount}
                evidenceRefs={evidenceRefs}
                executionSummary={executionSummary}
              />
              {events && events.length > 0 && (
                <ExecutionProposalEventTimeline
                  events={events}
                  auditTraceId={proposalDetail?.auditTraceId}
                  isLive={liveStatus}
                />
              )}
            </div>

            {/* 四问 4：当前人工控制点 */}
            {proposalDetail && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  当前人工控制点
                </p>
                <ExecutionProposalGovernance
                  automationLevel={proposal.automationLevel}
                  riskLevel={proposal.riskLevel}
                  approvalStatus={proposal.approvalStatus}
                  requiresHumanApproval={proposal.requiresHumanApproval}
                  approvalCheckpointId={proposalDetail.approvalCheckpointId}
                  auditTraceId={proposalDetail.auditTraceId}
                  taskId={proposal.taskId ?? proposalDetail.taskId}
                  workflowRunId={
                    proposal.workflowRunId ?? proposalDetail.workflowRunId
                  }
                  onOpenApproval={onOpenApproval}
                  onOpenTrace={onOpenTrace}
                  onOpenTask={onOpenTask}
                  onOpenWorkflow={onOpenWorkflow}
                />
              </div>
            )}
          </div>
        )}

        {/* 操作栏（blocked 不显示执行 CTA） */}
        {!isBlocked && (
          <ExecutionProposalActionBar
            status={proposal.status}
            onConfirmDispatch={onConfirmDispatch ? handleDispatchClick : undefined}
            onRequestCancel={onRequestCancel ? handleCancelClick : undefined}
            onRequestRollback={
              onRequestRollback ? handleRollbackClick : undefined
            }
          />
        )}

        {/* 确认并提交 Hermes 弹窗 */}
        {proposalDetail && (
          <ExecutionProposalConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            proposal={proposalDetail}
            onConfirmDispatch={handleConfirmDispatch}
          />
        )}

        {/* 取消确认弹窗 */}
        <ExecutionProposalCancelDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          onConfirmCancel={handleConfirmCancel}
          proposalTitle={proposal.title}
        />
      </div>
    )
  },
)

/** 摘要字段 */
function SummaryField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-1">
      <span className="text-muted-foreground/70">{label}：</span>
      <span className="text-foreground/90">{value}</span>
    </div>
  )
}
