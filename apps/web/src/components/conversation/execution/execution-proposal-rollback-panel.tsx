/**
 * ExecutionProposalRollbackPanel — 回滚面板
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 受控回滚人工控制点。
 *
 * 显示 rollback_reason 输入框。
 * 显示回滚提示："回滚本身需要受控审批和执行"。
 * 确认按钮文案"请求回滚"。
 *
 * 强制约束：
 * - 回滚本身是受控执行，不暗示回滚即成功或副作用已撤销
 * - rollback_required 状态必须有 rollbackReason（契约层 superRefine 强制）
 * - 不调用 connector / OpenClaw API
 */
"use client"

import { memo, useState, useCallback } from "react"
import { RotateCcw, ShieldAlert } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

export interface ExecutionProposalRollbackPanelProps {
  /** 已存在的回滚原因（rollback_required 状态时存在） */
  rollbackReason?: string | null
  /** 提交请求回滚回调（携带用户输入的回滚原因） */
  onRequestRollback: (reason: string) => void
  /** 提案标题（可选，用于上下文展示） */
  proposalTitle?: string
  className?: string
}

export const ExecutionProposalRollbackPanel = memo(
  function ExecutionProposalRollbackPanel({
    rollbackReason,
    onRequestRollback,
    proposalTitle,
    className,
  }: ExecutionProposalRollbackPanelProps) {
    const [reason, setReason] = useState(rollbackReason ?? "")
    const [submitted, setSubmitted] = useState(false)

    const handleSubmit = useCallback(() => {
      const trimmed = reason.trim()
      if (!trimmed) {
        return
      }
      onRequestRollback(trimmed)
      setSubmitted(true)
    }, [reason, onRequestRollback])

    return (
      <div
        className={cn(
          "rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-3",
          className,
        )}
        aria-label="受控回滚面板"
      >
        <div className="flex items-center gap-1.5 text-sm font-medium text-amber-400">
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          请求受控回滚
        </div>

        {proposalTitle && (
          <p className="text-xs text-muted-foreground">
            提案：{proposalTitle}
          </p>
        )}

        {/* 回滚提示 */}
        <div className="flex items-start gap-1.5 rounded-md border border-border bg-muted/20 p-2 text-xs text-muted-foreground">
          <ShieldAlert
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
            aria-hidden="true"
          />
          <span>回滚本身需要受控审批和执行，不保证完全撤销既有副作用。</span>
        </div>

        {/* 回滚原因输入 */}
        <div className="space-y-1">
          <label
            htmlFor="rollback-reason"
            className="text-xs text-muted-foreground"
          >
            回滚原因（必填）
          </label>
          <Textarea
            id="rollback-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="请说明回滚原因，用于审计与受控审批"
            rows={3}
            className="resize-none text-sm"
            aria-required="true"
            disabled={submitted}
          />
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            onClick={handleSubmit}
            disabled={!reason.trim() || submitted}
            aria-label="请求受控回滚"
          >
            <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />
            请求回滚
          </Button>
          {submitted && (
            <span className="text-xs text-muted-foreground">
              回滚请求已提交，等待受控审批。
            </span>
          )}
        </div>
      </div>
    )
  },
)
