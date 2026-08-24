/**
 * ExecutionProposalConfirmDialog — 确认并提交 Hermes 弹窗
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 受控发起人工控制点。
 *
 * 必须展示：执行内容、步骤数、风险等级、自动化等级、审批状态、
 * 外部动作数量、不可逆动作数量、"执行过程中将产生可追踪回执"。
 *
 * 确认按钮文案只能是"确认并提交 Hermes"。
 * 不得写"立即执行"或"保证完成"。
 * 支持 Escape 关闭、focus trap（由 Dialog 组件提供）。
 *
 * 禁止：暗示提交即完成、提交即成功。
 */
"use client"

import { memo, useMemo } from "react"
import { ShieldCheck, ExternalLink, Lock } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import type { ExecutionProposal } from "@orrix/agent-os/event-contracts"
import {
  getRiskLevelLabel,
  getRiskLevelTone,
  getAutomationLevelLabel,
  getApprovalStatusLabel,
  getApprovalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 完整提案详情（用于展示步骤与风险统计） */
  proposal: ExecutionProposal
  /** 确认并提交 Hermes 回调（触发 dispatch，非保证成功） */
  onConfirmDispatch: () => void
  className?: string
}

export const ExecutionProposalConfirmDialog = memo(
  function ExecutionProposalConfirmDialog({
    open,
    onOpenChange,
    proposal,
    onConfirmDispatch,
    className,
  }: ExecutionProposalConfirmDialogProps) {
    const stats = useMemo(() => {
      const externalCount = proposal.steps.filter((s) => s.isExternalAction).length
      const irreversibleCount = proposal.steps.filter((s) => s.isIrreversible).length
      return {
        stepCount: proposal.steps.length,
        externalCount,
        irreversibleCount,
      }
    }, [proposal.steps])

    const riskTone = getRiskLevelTone(proposal.riskLevel)
    const approvalTone = getApprovalStatusTone(proposal.approvalStatus)

    const riskToneClass = {
      success: "text-emerald-400",
      warning: "text-amber-400",
      danger: "text-red-400",
      neutral: "text-muted-foreground",
      info: "text-blue-400",
    }[riskTone]

    const approvalToneClass = {
      success: "text-emerald-400",
      warning: "text-amber-400",
      danger: "text-red-400",
      neutral: "text-muted-foreground",
      info: "text-blue-400",
    }[approvalTone]

    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={cn("sm:max-w-md", className)}>
          <DialogHeader>
            <DialogTitle>确认并提交 ORRIX Core</DialogTitle>
            <DialogDescription>
              提交后 ORRIX Core 将受控发起执行，执行过程中将产生可追踪回执。
            </DialogDescription>
          </DialogHeader>

          {/* 执行内容 */}
          <div className="space-y-2">
            <div className="rounded-md border border-border bg-muted/20 p-3 space-y-1">
              <p className="text-xs text-muted-foreground/70">执行内容</p>
              <p className="text-sm font-medium text-foreground">
                {proposal.title}
              </p>
              <p className="text-xs text-muted-foreground line-clamp-3">
                {proposal.userIntentSummary}
              </p>
            </div>

            {/* 治理统计网格 */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <StatItem label="步骤数" value={`${stats.stepCount}`} />
              <StatItem
                label="风险等级"
                value={getRiskLevelLabel(proposal.riskLevel)}
                valueClassName={riskToneClass}
              />
              <StatItem
                label="自动化等级"
                value={getAutomationLevelLabel(proposal.automationLevel)}
              />
              <StatItem
                label="审批状态"
                value={getApprovalStatusLabel(proposal.approvalStatus)}
                valueClassName={approvalToneClass}
              />
              <StatItem
                label="外部动作"
                value={`${stats.externalCount} 个`}
                valueClassName={
                  stats.externalCount > 0 ? "text-amber-400" : undefined
                }
              />
              <StatItem
                label="不可逆动作"
                value={`${stats.irreversibleCount} 个`}
                valueClassName={
                  stats.irreversibleCount > 0 ? "text-red-400" : undefined
                }
              />
            </div>

            {/* 外部/不可逆提示 */}
            {stats.externalCount > 0 && (
              <div className="flex items-center gap-1.5 text-xs text-amber-400">
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span>包含产生外部副作用的动作</span>
              </div>
            )}
            {stats.irreversibleCount > 0 && (
              <div className="flex items-center gap-1.5 text-xs text-red-400">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>包含不可逆动作，已要求人工审批</span>
              </div>
            )}

            {/* 回执提示 */}
            <div className="flex items-start gap-1.5 rounded-md border border-border bg-muted/20 p-2 text-xs text-muted-foreground">
              <ShieldCheck
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-400"
                aria-hidden="true"
              />
              <span>执行过程中将产生可追踪回执，可用于审计与对账。</span>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              再想想
            </Button>
            <Button
              type="button"
              onClick={() => {
                onConfirmDispatch()
                onOpenChange(false)
              }}
              aria-label="确认并提交 ORRIX Core 受控发起执行"
            >
              确认并提交 ORRIX Core
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  },
)

/** 统计项 */
function StatItem({
  label,
  value,
  valueClassName,
}: {
  label: string
  value: string
  valueClassName?: string
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5">
      <span className="text-muted-foreground/70">{label}</span>
      <span className={cn("font-medium text-foreground", valueClassName)}>
        {value}
      </span>
    </div>
  )
}
