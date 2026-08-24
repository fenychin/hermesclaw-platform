/**
 * AnswerRecoveryBanner — 回答恢复横幅
 *
 * SSE 中断后显示，提供"恢复回答状态"按钮。
 * 调用 GET /api/conversations/answers/[requestId] 获取真实快照。
 */
"use client"

import { useState } from "react"
import { WifiOff, RotateCcw, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { fetchAnswerSnapshot } from "@/lib/client/answer-stream-adapter"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface AnswerRecoveryBannerProps {
  requestId: string
  onRecovered: (answer: AnswerViewModel) => void
  onFailed?: (reason: string) => void
  className?: string
}

export function AnswerRecoveryBanner({
  requestId,
  onRecovered,
  onFailed,
  className,
}: AnswerRecoveryBannerProps) {
  const [recovering, setRecovering] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRecover = async () => {
    setRecovering(true)
    setError(null)
    try {
      const snapshot = await fetchAnswerSnapshot(requestId)
      if (snapshot?.answerViewModel) {
        onRecovered(snapshot.answerViewModel)
      } else {
        const msg = "未找到对应的回答快照"
        setError(msg)
        onFailed?.(msg)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "恢复失败"
      setError(msg)
      onFailed?.(msg)
    } finally {
      setRecovering(false)
    }
  }

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3",
        className,
      )}
      role="status"
      aria-live="polite"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-amber-400">连接可能已中断</p>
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
      >
        {recovering ? (
          <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
        ) : (
          <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />
        )}
        恢复回答状态
      </Button>
    </div>
  )
}
