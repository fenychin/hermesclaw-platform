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
  success: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  warning: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  danger: "bg-red-500/15 text-red-400 border-red-500/30",
  neutral: "bg-muted text-muted-foreground border-border",
  info: "bg-blue-500/15 text-blue-400 border-blue-500/30",
}

/** tone → 圆点背景色 */
const TONE_DOT: Record<ProposalStatusTone, string> = {
  success: "bg-emerald-400",
  warning: "bg-amber-400",
  danger: "bg-red-400",
  neutral: "bg-muted-foreground",
  info: "bg-blue-400",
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
