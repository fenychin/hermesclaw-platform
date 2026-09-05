/**
 * ExecutionProposalStatusBadge — 执行提案状态徽章
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 状态可视化。
 *
 * tone 映射：
 * - success: completed / rolled_back
 * - warning: partial / approval_required / queued / dispatching / running / status_pending_confirmation
 * - danger:  failed / blocked / rollback_required / cancelled
 * - neutral: draft / approved
 *
 * 颜色不是唯一状态表达方式，必须同时渲染严格文本标签。
 * blocked / failed / rollback_required 使用 role=alert；其余使用 role=status。
 */
import { memo } from "react"
import { cn } from "@/lib/utils"
import type { ExecutionProposalStatus } from "@orrix/agent-os/event-contracts"
import {
  getProposalStatusLabel,
  getProposalStatusTone,
  isAlertStatus,
  type ProposalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalStatusBadgeProps {
  status: ExecutionProposalStatus
  className?: string
}

/** tone → Tailwind class 映射 */
const TONE_STYLES: Record<ProposalStatusTone, string> = {
  success: "bg-success/10 text-success border-success/20",
  warning: "bg-warning/10 text-warning border-warning/20",
  danger: "bg-destructive/10 text-destructive border-destructive/20",
  neutral: "bg-muted/50 text-muted-foreground border-border/40",
  info: "bg-info/10 text-info border-info/20",
}

/** tone → 圆点背景色 */
const TONE_DOT: Record<ProposalStatusTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  neutral: "bg-muted-foreground",
  info: "bg-info",
}

export const ExecutionProposalStatusBadge = memo(
  function ExecutionProposalStatusBadge({
    status,
    className,
  }: ExecutionProposalStatusBadgeProps) {
    const tone = getProposalStatusTone(status)
    const label = getProposalStatusLabel(status)
    const isAlert = isAlertStatus(status)

    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
          TONE_STYLES[tone],
          className,
        )}
        role={isAlert ? "alert" : "status"}
        aria-label={`执行提案状态：${label}`}
      >
        <span
          className={cn("h-1.5 w-1.5 rounded-full", TONE_DOT[tone])}
          aria-hidden="true"
        />
        {label}
      </span>
    )
  },
)
