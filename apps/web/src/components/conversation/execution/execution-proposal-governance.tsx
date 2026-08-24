/**
 * ExecutionProposalGovernance — 治理信息面板
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 当前人工控制点可视化。
 *
 * 展示治理信息：automationLevel, riskLevel, approvalStatus, requiresHumanApproval。
 * 审批入口按钮（跳转到审批页面）。
 * 追踪 ID 展示（auditTraceId, taskId, workflowRunId）。
 *
 * 颜色不是唯一状态表达方式，必须有文本标签。
 * 长 ID 可复制。
 */
"use client"

import { memo } from "react"
import { AlertCircle, Ban, Copy, Check, ExternalLink } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useClipboard } from "@/hooks/use-clipboard"
import { toast } from "@/components/ui/sonner"
import type {
  AutomationLevel,
  RiskLevel,
  ProposalApprovalStatus,
} from "@orrix/agent-os/event-contracts"
import {
  getAutomationLevelLabel,
  getRiskLevelLabel,
  getRiskLevelTone,
  getApprovalStatusLabel,
  getApprovalStatusTone,
  truncateProposalId,
  type ProposalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalGovernanceProps {
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  approvalStatus: ProposalApprovalStatus
  requiresHumanApproval: boolean
  /** 审批检查点 ID（approval_required 时存在） */
  approvalCheckpointId?: string | null
  /** 审计追踪 ID */
  auditTraceId?: string | null
  /** 关联任务 ID（dispatch 后存在） */
  taskId?: string | null
  /** 关联工作流运行 ID（dispatch 后存在） */
  workflowRunId?: string | null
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

const TONE_TEXT: Record<ProposalStatusTone, string> = {
  success: "text-emerald-400",
  warning: "text-amber-400",
  danger: "text-red-400",
  neutral: "text-muted-foreground",
  info: "text-blue-400",
}

/** 字段显示项 */
function FieldItem({
  label,
  value,
  tone = "neutral",
}: {
  label: string
  value: string
  tone?: ProposalStatusTone
}) {
  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="text-muted-foreground/70">{label}：</span>
      <span className={TONE_TEXT[tone]}>{value}</span>
    </div>
  )
}

/** 可复制的 ID 项 */
function CopyableIdItem({
  label,
  id,
  onOpen,
}: {
  label: string
  id: string
  onOpen?: (id: string) => void
}) {
  const { copied, copy } = useClipboard(2000)

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await copy(id)
      toast.success(`${label} 已复制`)
    } catch {
      toast.error("复制失败")
    }
  }

  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="text-muted-foreground/70">{label}：</span>
      <code className="font-mono text-muted-foreground">
        {truncateProposalId(id)}
      </code>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center p-0.5 text-muted-foreground hover:text-foreground"
        aria-label={`复制${label}`}
      >
        {copied ? (
          <Check className="h-3 w-3" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
      {onOpen && (
        <button
          type="button"
          onClick={() => onOpen(id)}
          className="inline-flex items-center p-0.5 text-blue-400 hover:underline"
          aria-label={`查看${label}详情`}
        >
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export const ExecutionProposalGovernance = memo(
  function ExecutionProposalGovernance({
    automationLevel,
    riskLevel,
    approvalStatus,
    requiresHumanApproval,
    approvalCheckpointId,
    auditTraceId,
    taskId,
    workflowRunId,
    onOpenApproval,
    onOpenTrace,
    onOpenTask,
    onOpenWorkflow,
    className,
  }: ExecutionProposalGovernanceProps) {
    const isBlocked = approvalStatus === "blocked"
    const isPending = approvalStatus === "pending"
    const isHighRisk = riskLevel === "high" || riskLevel === "critical"

    return (
      <div
        className={cn(
          "rounded-md border border-border bg-muted/20 p-3 space-y-2",
          className,
        )}
        aria-label="执行提案治理信息"
      >
        {/* 核心字段 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <FieldItem
            label="自动化等级"
            value={getAutomationLevelLabel(automationLevel)}
          />
          <FieldItem
            label="风险等级"
            value={getRiskLevelLabel(riskLevel)}
            tone={getRiskLevelTone(riskLevel)}
          />
          <FieldItem
            label="审批状态"
            value={getApprovalStatusLabel(approvalStatus)}
            tone={getApprovalStatusTone(approvalStatus)}
          />
          <FieldItem
            label="需人工审批"
            value={requiresHumanApproval ? "是" : "否"}
            tone={requiresHumanApproval ? "warning" : "neutral"}
          />
        </div>

        {/* 阻断/待审批提示 */}
        {isBlocked && (
          <div
            role="alert"
            className="flex items-center gap-2 text-xs text-red-400"
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            <span>未执行，已阻断。需通过受控工作流进入审批或执行。</span>
          </div>
        )}
        {isPending && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-amber-400">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>等待人工审批</span>
            {approvalCheckpointId && onOpenApproval && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="ml-1"
                onClick={() => onOpenApproval(approvalCheckpointId)}
              >
                前往审批
              </Button>
            )}
            {approvalCheckpointId && !onOpenApproval && (
              <span className="text-muted-foreground">（审批入口不可用）</span>
            )}
          </div>
        )}
        {isHighRisk && !isBlocked && (
          <div className="flex items-center gap-2 text-xs text-red-400">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>高风险执行，需受控审批与可追踪回执。</span>
          </div>
        )}

        {/* 追踪区域 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 border-t border-border/50">
          {auditTraceId && (
            <CopyableIdItem
              label="审计追踪"
              id={auditTraceId}
              onOpen={onOpenTrace}
            />
          )}
          {taskId && (
            <CopyableIdItem label="Task" id={taskId} onOpen={onOpenTask} />
          )}
          {workflowRunId && (
            <CopyableIdItem
              label="Workflow"
              id={workflowRunId}
              onOpen={onOpenWorkflow}
            />
          )}
          {approvalCheckpointId && (
            <CopyableIdItem label="审批检查点" id={approvalCheckpointId} />
          )}
        </div>
      </div>
    )
  },
)
