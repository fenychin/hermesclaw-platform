/**
 * ExecutionProposalReceiptSummary — 回执摘要展示
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 回执完整度可视化。
 *
 * 展示 receiptCompleteness 状态。
 * 禁止显示 raw receipt response；只显示脱敏摘要。
 * receiptCompleteness=none/partial 不得显示"回执完整"。
 */
import { memo } from "react"
import { FileCheck2, FileWarning, FileX } from "lucide-react"
import { cn } from "@/lib/utils"
import type { ExecutionProposalProjection } from "@orrix/agent-os/event-contracts"
import {
  getReceiptCompletenessLabel,
  getReceiptCompletenessTone,
  type ProposalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalReceiptSummaryProps {
  receiptCompleteness: ExecutionProposalProjection["receiptCompleteness"]
  /** 回执数量（可选，来自 Hermes 聚合） */
  receiptCount?: number
  className?: string
}

/** tone → 图标与文本色 */
const TONE_META: Record<
  ProposalStatusTone,
  { icon: typeof FileCheck2; className: string }
> = {
  success: { icon: FileCheck2, className: "text-emerald-400" },
  warning: { icon: FileWarning, className: "text-amber-400" },
  danger: { icon: FileX, className: "text-red-400" },
  neutral: { icon: FileCheck2, className: "text-muted-foreground" },
  info: { icon: FileWarning, className: "text-blue-400" },
}

export const ExecutionProposalReceiptSummary = memo(
  function ExecutionProposalReceiptSummary({
    receiptCompleteness,
    receiptCount,
    className,
  }: ExecutionProposalReceiptSummaryProps) {
    const tone = getReceiptCompletenessTone(receiptCompleteness)
    const label = getReceiptCompletenessLabel(receiptCompleteness)
    const meta = TONE_META[tone]
    const Icon = meta.icon

    return (
      <div
        className={cn(
          "flex items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2",
          className,
        )}
        aria-label={`回执完整度：${label}`}
      >
        <Icon className={cn("h-4 w-4 shrink-0", meta.className)} aria-hidden="true" />
        <div className="min-w-0 flex-1 text-xs">
          <span className="text-muted-foreground/70">回执完整度：</span>
          <span className={meta.className}>{label}</span>
        </div>
        {typeof receiptCount === "number" && (
          <span className="text-xs text-muted-foreground">
            回执 {receiptCount} 条
          </span>
        )}
      </div>
    )
  },
)
