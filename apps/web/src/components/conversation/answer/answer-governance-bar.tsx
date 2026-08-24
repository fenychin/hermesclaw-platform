/**
 * AnswerGovernanceBar — 治理状态条
 *
 * 卡片底部常驻可见。显示五类核心字段 + 追踪区域。
 * 颜色不是唯一状态表达方式，必须有文本标签。
 */
"use client"

import { AlertCircle, Ban } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import {
  getAutomationLevelLabel,
  getRiskLevelLabel,
  getApprovalStatusLabel,
  getEventStreamStatusLabel,
  getReceiptCompletenessLabel,
} from "./answer-card-utils"
import { AnswerTraceLink } from "./answer-trace-link"

export interface AnswerGovernanceBarProps {
  governance: AnswerViewModel["governance"]
  onOpenApproval?: (approvalCheckpointId: string) => void
  onOpenTrace?: (auditTraceId: string) => void
  onOpenTask?: (taskId: string) => void
  onOpenWorkflow?: (workflowRunId: string) => void
  className?: string
}

/** 字段显示项 */
function FieldItem({
  label,
  value,
  tone = "neutral",
}: {
  label: string
  value: string
  tone?: "neutral" | "warning" | "danger" | "success"
}) {
  const toneClass = {
    neutral: "text-muted-foreground",
    warning: "text-amber-400",
    danger: "text-red-400",
    success: "text-emerald-400",
  }[tone]

  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="text-muted-foreground/70">{label}：</span>
      <span className={toneClass}>{value}</span>
    </div>
  )
}

export function AnswerGovernanceBar({
  governance,
  onOpenApproval,
  onOpenTrace,
  onOpenTask,
  onOpenWorkflow,
  className,
}: AnswerGovernanceBarProps) {
  const isBlocked = governance.approvalStatus === "blocked"
  const isPending = governance.approvalStatus === "pending"
  const isHighRisk = governance.riskLevel === "high" || governance.riskLevel === "critical"

  return (
    <div
      className={cn(
        "rounded-md border border-border bg-muted/20 p-3 space-y-2",
        className,
      )}
      aria-label="治理信息"
    >
      {/* 核心字段 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <FieldItem
          label="自动化等级"
          value={getAutomationLevelLabel(governance.automationLevel)}
        />
        <FieldItem
          label="风险等级"
          value={getRiskLevelLabel(governance.riskLevel)}
          tone={isHighRisk ? "danger" : "neutral"}
        />
        <FieldItem
          label="审批状态"
          value={getApprovalStatusLabel(governance.approvalStatus)}
          tone={isBlocked ? "danger" : isPending ? "warning" : "neutral"}
        />
        <FieldItem
          label="事件流"
          value={getEventStreamStatusLabel(governance.eventStreamStatus)}
        />
        <FieldItem
          label="回执完整度"
          value={getReceiptCompletenessLabel(governance.receiptCompleteness)}
        />
      </div>

      {/* 阻断/待审批提示 */}
      {isBlocked && (
        <div
          role="alert"
          className="flex items-center gap-2 text-xs text-red-400"
        >
          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
          <span>未执行，已阻断。下一步应通过受控工作流进入审批或执行。</span>
        </div>
      )}
      {isPending && (
        <div className="flex items-center gap-2 text-xs text-amber-400">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>等待人工审批</span>
          {governance.approvalCheckpointId && onOpenApproval && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="ml-1"
              onClick={() => onOpenApproval(governance.approvalCheckpointId!)}
            >
              前往审批
            </Button>
          )}
          {governance.approvalCheckpointId && !onOpenApproval && (
            <span className="text-muted-foreground">（审批入口不可用）</span>
          )}
        </div>
      )}

      {/* 追踪区域 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 border-t border-border/50">
        <AnswerTraceLink
          traceId={governance.auditTraceId}
          onOpenTrace={onOpenTrace}
        />
        {governance.taskId && (
          <div className="flex items-center gap-1 text-xs">
            <span className="text-muted-foreground/70">Task：</span>
            {onOpenTask ? (
              <button
                type="button"
                onClick={() => onOpenTask(governance.taskId!)}
                className="font-mono text-blue-400 hover:underline"
              >
                {governance.taskId.slice(0, 12)}…
              </button>
            ) : (
              <code className="font-mono text-muted-foreground">
                {governance.taskId.slice(0, 12)}…
              </code>
            )}
          </div>
        )}
        {governance.workflowRunId && (
          <div className="flex items-center gap-1 text-xs">
            <span className="text-muted-foreground/70">Workflow：</span>
            {onOpenWorkflow ? (
              <button
                type="button"
                onClick={() => onOpenWorkflow(governance.workflowRunId!)}
                className="font-mono text-blue-400 hover:underline"
              >
                {governance.workflowRunId.slice(0, 12)}…
              </button>
            ) : (
              <code className="font-mono text-muted-foreground">
                {governance.workflowRunId.slice(0, 12)}…
              </code>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
