/**
 * AnswerUnverifiedClaims — 待确认项
 *
 * 当 answer.unverifiedClaims.length > 0 时显示。
 * 默认展开。显示 amber/warning，而非成功色。
 * 每条使用纯文本渲染，禁止 Markdown / HTML。
 */
import { AlertTriangle } from "lucide-react"
import { cn } from "@/lib/utils"

export interface AnswerUnverifiedClaimsProps {
  claims: string[]
  className?: string
}

export function AnswerUnverifiedClaims({
  claims,
  className,
}: AnswerUnverifiedClaimsProps) {
  if (!claims || claims.length === 0) {
    return null
  }

  return (
    <div
      className={cn(
        "rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-2",
        className,
      )}
      role="region"
      aria-label="待确认项"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-amber-400">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        待确认项
      </div>
      <p className="text-xs text-muted-foreground">
        以下内容未由当前可用证据验证，应视为推断、建议或待确认信息。
      </p>
      <ul className="space-y-1">
        {claims.map((claim, idx) => (
          <li
            key={idx}
            className="flex items-start gap-2 text-sm text-foreground/90"
          >
            <span
              className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-400"
              aria-hidden="true"
            />
            <span>{claim}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
