/**
 * AnswerEmptyEvidenceState — 无证据空状态
 *
 * evidence 为空时显示"本回答未使用外部执行证据"。
 * 不得显示"无证据问题"或"已验证"。
 */
import { FileQuestion } from "lucide-react"
import { cn } from "@/lib/utils"

export interface AnswerEmptyEvidenceStateProps {
  className?: string
}

export function AnswerEmptyEvidenceState({
  className,
}: AnswerEmptyEvidenceStateProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <FileQuestion className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>本回答未使用外部执行证据</span>
    </div>
  )
}
