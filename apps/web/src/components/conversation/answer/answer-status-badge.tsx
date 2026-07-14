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
  success: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  warning: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  danger: "bg-red-500/15 text-red-400 border-red-500/30",
  neutral: "bg-muted text-muted-foreground border-border",
  info: "bg-blue-500/15 text-blue-400 border-blue-500/30",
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
          display.tone === "success" && "bg-emerald-400",
          display.tone === "warning" && "bg-amber-400",
          display.tone === "danger" && "bg-red-400",
          display.tone === "neutral" && "bg-muted-foreground",
          display.tone === "info" && "bg-blue-400",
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
