/**
 * ExecutionProposalBlockedState — 阻断状态展示
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 阻断态可视化。
 *
 * 当 proposal.status === "blocked" 时展示 blockedReason。
 * 使用 role=alert，不显示任何执行 CTA（无"立即执行"/"自动批准"）。
 * blocked 必须有 blockedReason（契约层 superRefine 强制）。
 */
import { memo } from "react"
import { Ban } from "lucide-react"
import { cn } from "@/lib/utils"

export interface ExecutionProposalBlockedStateProps {
  /** 阻断原因（status=blocked 时必须存在） */
  blockedReason: string
  className?: string
}

export const ExecutionProposalBlockedState = memo(
  function ExecutionProposalBlockedState({
    blockedReason,
    className,
  }: ExecutionProposalBlockedStateProps) {
    return (
      <div
        role="alert"
        className={cn(
          "flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3",
          className,
        )}
        aria-label="执行提案已阻断"
      >
        <Ban
          className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium text-destructive">
            已阻断，未执行
          </p>
          <p className="text-xs text-muted-foreground">
            下一步应通过受控工作流进入审批或执行，不得直接发起。
          </p>
          {blockedReason && (
            <p className="text-xs text-foreground/80 break-words">
              阻断原因：{blockedReason}
            </p>
          )}
        </div>
      </div>
    )
  },
)
