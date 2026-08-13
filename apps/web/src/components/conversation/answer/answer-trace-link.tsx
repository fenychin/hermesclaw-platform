/**
 * AnswerTraceLink — 审计追踪链接
 *
 * 显示截断的 auditTraceId + 复制按钮 + 可选的"查看追踪"链接。
 */
"use client"

import { Copy, Check, ExternalLink } from "lucide-react"
import { useClipboard } from "@/hooks/use-clipboard"
import { cn } from "@/lib/utils"
import { truncateId } from "./answer-card-utils"
import { toast } from "@/components/ui/sonner"

export interface AnswerTraceLinkProps {
  traceId: string
  onOpenTrace?: (traceId: string) => void
  className?: string
}

export function AnswerTraceLink({
  traceId,
  onOpenTrace,
  className,
}: AnswerTraceLinkProps) {
  const { copied, copy } = useClipboard(2000)

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await copy(traceId)
      toast.success("追踪 ID 已复制")
    } catch {
      toast.error("复制失败")
    }
  }

  return (
    <div className={cn("flex items-center gap-1 text-xs", className)}>
      <span className="text-muted-foreground">审计追踪：</span>
      <code className="font-mono text-muted-foreground">
        {truncateId(traceId)}
      </code>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center p-0.5 text-muted-foreground hover:text-foreground"
        aria-label="复制追踪 ID"
      >
        {copied ? (
          <Check className="h-3 w-3" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
      {onOpenTrace && (
        <button
          type="button"
          onClick={() => onOpenTrace(traceId)}
          className="inline-flex items-center gap-0.5 text-blue-400 hover:underline"
          aria-label="查看审计追踪详情"
        >
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
