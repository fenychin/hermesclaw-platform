/**
 * AnswerStatusBadge — 回答状态徽章
 *
 * 显示 completed / partial / blocked / failed / cancelled / streaming 状态。
 * 颜色不是唯一状态表达方式，必须有文本标签。
 */
import { cn } from "@/lib/utils"
import {
  getStatusDisplay,
  type StatusDisplay,
} from "./answer-card-utils"

export interface AnswerStatusBadgeProps {
  status: string
  fallbackApplied?: boolean
  className?: string
}

/** tone → Tailwind class 映射 */
const TONE_STYLES: Record<StatusDisplay["tone"], string> = {
  success: "bg-success/10 text-success border-success/20",
  warning: "bg-warning/10 text-warning border-warning/20",
  danger: "bg-destructive/10 text-destructive border-destructive/20",
  neutral: "bg-muted/50 text-muted-foreground border-border/40",
  info: "bg-info/10 text-info border-info/20",
}

export function AnswerStatusBadge({
  status,
  fallbackApplied = false,
  className,
}: AnswerStatusBadgeProps) {
  const display = getStatusDisplay(status as never)

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        TONE_STYLES[display.tone],
        className,
      )}
      role="status"
      aria-label={`回答状态：${display.label}`}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          display.tone === "success" && "bg-success",
          display.tone === "warning" && "bg-warning",
          display.tone === "danger" && "bg-destructive",
          display.tone === "neutral" && "bg-muted-foreground",
          display.tone === "info" && "bg-info",
        )}
        aria-hidden="true"
      />
      {display.label}
      {fallbackApplied && (
        <span className="ml-1 text-xs opacity-80">（降级输出）</span>
      )}
    </span>
  )
}
