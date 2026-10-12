/**
 * AnswerErrorCard — 回答错误卡片
 *
 * AnswerViewModel 校验失败或回答生成失败时显示。
 * 不渲染不可信 HTML；展示安全错误卡，并保留 traceId。
 */
import { AlertTriangle, RotateCcw } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

export interface AnswerErrorCardProps {
  error: {
    code: string
    message: string
    retryable: boolean
  }
  traceId?: string | null
  answerId?: string | null
  onRetry?: () => void
  className?: string
}

export function AnswerErrorCard({
  error,
  traceId,
  answerId,
  onRetry,
  className,
}: AnswerErrorCardProps) {
  void answerId
  return (
    <div
      role="alert"
      className={cn(
        "rounded-lg border border-destructive/30 bg-destructive/5 p-4",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-destructive"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium text-destructive">
            回答生成失败
          </p>
          <p className="text-xs text-muted-foreground">
            {error.retryable ? "该错误可重试。" : "该错误不可自动恢复。"}
          </p>
          {traceId && (
            <p className="text-xs text-muted-foreground">
              追踪 ID：<code className="font-mono">{traceId}</code>
            </p>
          )}
          {error.retryable && onRetry && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="mt-2"
              onClick={onRetry}
            >
              <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />
              重试
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
