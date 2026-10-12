/**
 * ExecutionProposalActionBar — 操作按钮栏
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 人工控制点操作入口。
 *
 * 根据 status 显示可用操作：
 * - approved: 显示"确认并提交 Hermes"按钮（触发 confirm dialog）
 * - queued/dispatching/running: 显示"请求取消"按钮
 * - completed/partial/failed/rollback_required: 显示"请求回滚"按钮
 *
 * 禁止：
 * - 显示"立即执行"
 * - 显示"自动批准"
 * - 暗示提交即成功或取消即撤销
 *
 * 所有按钮均有 aria-label。
 */
"use client"

import { memo } from "react"
import { Send, XCircle, RotateCcw } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type { ExecutionProposalStatus } from "@orrix/agent-os/event-contracts"

export interface ExecutionProposalActionBarProps {
  status: ExecutionProposalStatus
  /** 确认并提交 Hermes（approved 状态可用） */
  onConfirmDispatch?: () => void
  /** 请求取消（queued/dispatching/running 状态可用） */
  onRequestCancel?: () => void
  /** 请求回滚（completed/partial/failed/rollback_required 状态可用） */
  onRequestRollback?: () => void
  className?: string
}

export const ExecutionProposalActionBar = memo(
  function ExecutionProposalActionBar({
    status,
    onConfirmDispatch,
    onRequestCancel,
    onRequestRollback,
    className,
  }: ExecutionProposalActionBarProps) {
    const showDispatch = status === "approved" && onConfirmDispatch
    const showCancel =
      (status === "queued" ||
        status === "dispatching" ||
        status === "running") &&
      onRequestCancel
    const showRollback =
      (status === "completed" ||
        status === "partial" ||
        status === "failed" ||
        status === "rollback_required") &&
      onRequestRollback

    if (!showDispatch && !showCancel && !showRollback) {
      return null
    }

    return (
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 pt-1 border-t border-border/50",
          className,
        )}
        role="toolbar"
        aria-label="执行提案操作"
      >
        {showDispatch && (
          <Button
            type="button"
            size="xs"
            onClick={onConfirmDispatch}
            aria-label="确认并提交 ORRIX Core 受控发起执行"
          >
            <Send className="mr-1 h-3 w-3" aria-hidden="true" />
            确认并提交 ORRIX Core
          </Button>
        )}

        {showCancel && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onRequestCancel}
            aria-label="请求取消执行"
          >
            <XCircle className="mr-1 h-3 w-3" aria-hidden="true" />
            请求取消
          </Button>
        )}

        {showRollback && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onRequestRollback}
            aria-label="请求受控回滚"
          >
            <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />
            请求回滚
          </Button>
        )}
      </div>
    )
  },
)
