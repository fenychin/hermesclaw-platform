/**
 * ExecutionProposalStepList — 执行步骤列表
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 当前 AI 决策可视化。
 *
 * 展示 steps 列表，每个 step 显示：
 * label, description, riskLevel, capabilityType, isExternalAction, isIrreversible 标记。
 * 折叠式（默认收起，点击展开）。
 *
 * 强制约束：
 * - 不显示敏感 input、credential、完整第三方 payload
 * - inputSummary 已由契约层脱敏，仅展示其摘要文本
 * - 不可逆步骤必须可见标记
 */
"use client"

import { memo, useState, useCallback, useId } from "react"
import { ChevronDown, ExternalLink, Lock, AlertTriangle } from "lucide-react"
import { cn } from "@/lib/utils"
import type { ExecutionProposalStep } from "@orrix/agent-os/event-contracts"
import {
  getRiskLevelLabel,
  getRiskLevelTone,
  getCapabilityTypeLabel,
  getCompensationStrategyLabel,
  truncateProposalId,
  type ProposalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalStepListProps {
  steps: ExecutionProposalStep[]
  /** 默认展开（默认 false 收起） */
  defaultExpanded?: boolean
  className?: string
}

const RISK_TONE_CLASS: Record<ProposalStatusTone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
  neutral: "text-muted-foreground",
  info: "text-info",
}

export const ExecutionProposalStepList = memo(
  function ExecutionProposalStepList({
    steps,
    defaultExpanded = false,
    className,
  }: ExecutionProposalStepListProps) {
    const [expanded, setExpanded] = useState(defaultExpanded)
    const contentId = useId()
    const buttonId = useId()

    const handleToggle = useCallback(() => {
      setExpanded((v) => !v)
    }, [])

    if (!steps || steps.length === 0) {
      return null
    }

    return (
      <div className={cn("rounded-md border border-border", className)}>
        <button
          type="button"
          id={buttonId}
          onClick={handleToggle}
          aria-expanded={expanded}
          aria-controls={contentId}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/30"
        >
          <span>执行步骤（{steps.length}）</span>
          <ChevronDown
            className={cn(
              "h-4 w-4 transition-transform",
              expanded ? "rotate-0" : "-rotate-90",
            )}
            aria-hidden="true"
          />
        </button>

        {expanded && (
          <div
            id={contentId}
            role="region"
            aria-labelledby={buttonId}
            className="space-y-2 px-3 pb-3"
          >
            {steps.map((step, index) => (
              <StepItem key={step.stepId} step={step} index={index} />
            ))}
          </div>
        )}
      </div>
    )
  },
)

/** 单个步骤项 */
const StepItem = memo(function StepItem({
  step,
  index,
}: {
  step: ExecutionProposalStep
  index: number
}) {
  const riskTone = getRiskLevelTone(step.riskLevel)

  return (
    <div className="rounded-md border border-border bg-card p-3 space-y-2">
      {/* 头部：序号 + 标签 + 能力类型 */}
      <div className="flex items-start gap-2">
        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground break-words">
            {step.label}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {getCapabilityTypeLabel(step.capabilityType)}
          </p>
        </div>
      </div>

      {/* 描述 */}
      <p className="text-xs text-muted-foreground break-words">
        {step.description}
      </p>

      {/* 标记区 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "inline-flex items-center rounded-md border border-border bg-muted/30 px-1.5 py-0.5 text-xs",
            RISK_TONE_CLASS[riskTone],
          )}
        >
          {getRiskLevelLabel(step.riskLevel)}
        </span>

        {step.isExternalAction && (
          <span className="inline-flex items-center gap-0.5 rounded-md border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            外部副作用
          </span>
        )}

        {step.isIrreversible && (
          <span className="inline-flex items-center gap-0.5 rounded-md border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive">
            <Lock className="h-3 w-3" aria-hidden="true" />
            不可逆
          </span>
        )}

        {step.compensationStrategy !== "none" && (
          <span className="inline-flex items-center rounded-md border border-border bg-muted/30 px-1.5 py-0.5 text-xs text-muted-foreground">
            {getCompensationStrategyLabel(step.compensationStrategy)}
          </span>
        )}
      </div>

      {/* 脱敏输入摘要 */}
      <div className="rounded-md bg-muted/20 px-2 py-1.5">
        <p className="text-xs text-muted-foreground/70">输入摘要（已脱敏）</p>
        <p className="text-xs text-foreground/80 break-words mt-0.5">
          {step.inputSummary}
        </p>
      </div>

      {/* 能力引用 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          capability：{truncateProposalId(step.capabilityKey, 10, 4)}
        </span>
        <span>
          pack：{truncateProposalId(step.industryPackId, 10, 4)}
        </span>
      </div>

      {/* 不可逆补偿提示 */}
      {step.isIrreversible && (
        <div className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          <span>不可逆动作，已要求人工审批</span>
        </div>
      )}
    </div>
  )
})
