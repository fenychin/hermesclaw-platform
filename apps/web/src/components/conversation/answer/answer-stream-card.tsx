/**
 * AnswerStreamCard — 流式回答状态卡
 *
 * 在尚未收到 final AnswerViewModel 时使用。
 * 展示 Hermes 正在处理的阶段、时间、追踪 ID。
 * 不显示虚假百分比。
 * 超过 45 秒无 final event 时显示"连接可能已中断"+ 恢复入口。
 */
"use client"

import { useState, useEffect, useCallback } from "react"
import { Loader2, X, Clock } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type { AnswerStreamUiState } from "@/types/answer-ui"
import { getPhaseLabel } from "./answer-card-utils"
import { AnswerRecoveryBanner } from "./answer-recovery-banner"

export interface AnswerStreamCardProps {
  state: AnswerStreamUiState
  userQuerySummary?: string
  requestId?: string
  onCancel?: () => void
  onRecover?: (answer: import("@hermesclaw/event-contracts").AnswerViewModel) => void
  className?: string
}

/** 无 final event 的超时阈值 */
const STALE_THRESHOLD_MS = 45_000

export function AnswerStreamCard({
  state,
  userQuerySummary,
  requestId,
  onCancel,
  onRecover,
  className,
}: AnswerStreamCardProps) {
  const [elapsed, setElapsed] = useState(0)
  const [showStaleWarning, setShowStaleWarning] = useState(false)

  // 计算相对时长
  useEffect(() => {
    if (!state.startedAt) return

    const update = () => {
      const start = state.startedAt!.getTime()
      const now = Date.now()
      const diff = Math.floor((now - start) / 1000)
      setElapsed(diff)

      if (diff * 1000 >= STALE_THRESHOLD_MS && !state.recoverable) {
        setShowStaleWarning(true)
      }
    }

    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [state.startedAt, state.recoverable])

  const handleCancel = useCallback(() => {
    onCancel?.()
  }, [onCancel])

  const isTerminal = ["completed", "partial", "failed", "cancelled"].includes(state.phase)
  const showCancel = !isTerminal && onCancel
  const showRecovery = (state.recoverable || showStaleWarning) && requestId && onRecover

  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-card p-4 space-y-3",
        className,
      )}
      aria-live="polite"
      aria-label="Hermes 正在处理"
    >
      {/* Header */}
      <div className="flex items-center gap-2">
        {isTerminal ? (
          <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        ) : (
          <Loader2 className="h-4 w-4 animate-spin text-blue-400" aria-hidden="true" />
        )}
        <span className="text-sm font-medium text-foreground">
          Hermes 正在处理
        </span>
        {state.traceId && (
          <code className="ml-auto text-xs font-mono text-muted-foreground">
            {state.traceId.slice(0, 12)}…
          </code>
        )}
      </div>

      {/* 用户问题摘要 */}
      {userQuerySummary && (
        <p className="text-xs text-muted-foreground line-clamp-2">
          {userQuerySummary}
        </p>
      )}

      {/* 当前阶段 */}
      <div className="text-sm text-foreground">
        {state.label ?? getPhaseLabel(state.phase)}
      </div>

      {/* 相对时长 */}
      {state.startedAt && !isTerminal && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="h-3 w-3" aria-hidden="true" />
          已用时 {elapsed} 秒
        </div>
      )}

      {/* 临时 delta 预览 */}
      {Object.keys(state.deltaBySection).length > 0 && !isTerminal && (
        <div className="rounded-md border border-border bg-muted/20 p-2">
          <p className="text-xs text-muted-foreground mb-1">
            临时预览（最终内容以完成结果为准）
          </p>
          <p className="text-xs text-foreground/70 line-clamp-4 whitespace-pre-wrap">
            {Object.values(state.deltaBySection)
              .join("\n")
              .slice(0, 2000)}
          </p>
        </div>
      )}

      {/* 操作按钮 */}
      <div className="flex items-center gap-2">
        {showCancel && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={handleCancel}
          >
            <X className="mr-1 h-3 w-3" aria-hidden="true" />
            取消
          </Button>
        )}
      </div>

      {/* 超时/断开恢复 */}
      {showRecovery && (
        <AnswerRecoveryBanner
          requestId={requestId!}
          onRecovered={onRecover!}
        />
      )}

      {/* 不可恢复提示 */}
      {showStaleWarning && !showRecovery && (
        <p className="text-xs text-amber-400">
          连接可能已中断，但无法自动恢复（缺少 requestId）。
        </p>
      )}
    </div>
  )
}
