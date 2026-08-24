/**
 * ExecutionProposalRecoveryBanner — SSE 断开恢复横幅
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 连接恢复。
 *
 * SSE 中断后显示，提供"恢复"按钮，调用 GET snapshot 恢复执行提案状态。
 *
 * 强制约束：
 * - 恢复绝不重新 dispatch（不调用任何 connector / OpenClaw API）
 * - 仅通过 onRecover 回调拉取最新快照，由父层用快照替换本地 projection
 * - 不生成 TaskEnvelope / WorkflowRun / Lease / Event / Receipt / Summary
 */
"use client"

import { useState, useCallback } from "react"
import { WifiOff, RotateCcw, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/sonner"
import type { ExecutionProposalProjection } from "@orrix/agent-os/event-contracts"

export interface ExecutionProposalRecoveryBannerProps {
  /** 提案 ID（用于标识恢复目标） */
  proposalId: string
  /**
   * 恢复回调 —— 由父层实现，应调用 GET snapshot 获取最新 projection。
   * 必须返回更新后的 projection；返回 null/undefined 表示未找到快照。
   * 恢复绝不重新 dispatch。
   */
  onRecover: (proposalId: string) => Promise<ExecutionProposalProjection | null | undefined>
  /** 恢复成功后的通知 */
  onRecovered?: (projection: ExecutionProposalProjection) => void
  className?: string
}

export function ExecutionProposalRecoveryBanner({
  proposalId,
  onRecover,
  onRecovered,
  className,
}: ExecutionProposalRecoveryBannerProps) {
  const [recovering, setRecovering] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRecover = useCallback(async () => {
    setRecovering(true)
    setError(null)
    try {
      const snapshot = await onRecover(proposalId)
      if (snapshot) {
        onRecovered?.(snapshot)
        toast.success("执行提案状态已恢复")
      } else {
        const msg = "未找到对应的执行提案快照"
        setError(msg)
        toast.error(msg)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "恢复失败"
      setError(msg)
      toast.error(msg)
    } finally {
      setRecovering(false)
    }
  }, [proposalId, onRecover, onRecovered])

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3",
        className,
      )}
      role="status"
      aria-live="polite"
    >
      <WifiOff
        className="h-4 w-4 shrink-0 text-amber-400"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-amber-400">连接可能中断，可恢复状态</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          恢复仅拉取最新快照，不会重新发起执行。
        </p>
        {error && (
          <p className="text-xs text-red-400 mt-0.5">{error}</p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={handleRecover}
        disabled={recovering}
        aria-label="恢复执行提案状态"
      >
        {recovering ? (
          <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
        ) : (
          <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />
        )}
        恢复
      </Button>
    </div>
  )
}
