/**
 * AnswerSummary — 回答摘要
 *
 * 使用 answer.executiveSummary 渲染为 Markdown 列表。
 * 统一经过 MarkdownRenderer 管道（normalize / repair / block split / remark-gfm），
 * 确保摘要中的 Markdown 语法（加粗、链接、内联代码等）正确呈现。
 * 不允许把 summary 作为点击触发执行操作。
 */
import { cn } from "@/lib/utils"
import { MarkdownRenderer } from "@/components/common/markdown-renderer"

export interface AnswerSummaryProps {
  summary: string[]
  className?: string
}

export function AnswerSummary({ summary, className }: AnswerSummaryProps) {
  if (!summary || summary.length === 0) {
    return (
      <p className={cn("text-xs text-muted-foreground", className)}>
        未提供摘要。
      </p>
    )
  }

  const markdownContent = summary.map((item) => `- ${item}`).join("\n")

  return (
    <div className={cn("text-sm", className)}>
      <MarkdownRenderer content={markdownContent} />
    </div>
  )
}
