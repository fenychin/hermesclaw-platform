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
import { X, Clock, Sparkles } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type { AnswerStreamUiState } from "@/types/answer-ui"
import { getPhaseLabel } from "./answer-card-utils"
import { AnswerRecoveryBanner } from "./answer-recovery-banner"
import { MarkdownRenderer } from "@/components/common/markdown-renderer"
import { ThinkingBlock } from "@/components/common/thinking-block"
import { truncateStreamingPreview } from "@/lib/streaming-markdown"

export interface AnswerStreamCardProps {
  state: AnswerStreamUiState
  userQuerySummary?: string
  requestId?: string
  onCancel?: () => void
  onRecover?: (answer: import("@orrix/agent-os/event-contracts").AnswerViewModel) => void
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
  const sectionEntries = Object.entries(state.deltaBySection)
  const activeSectionId = state.activeSectionId ?? sectionEntries.at(-1)?.[0]
  const activePreview = activeSectionId ? state.deltaBySection[activeSectionId] ?? "" : ""

  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-card p-4 space-y-3",
        className,
      )}
      aria-label={isTerminal ? "ORRIX 处理结果" : "ORRIX 正在思考"}
    >
      <span aria-live="polite" className="sr-only">
        {isTerminal ? "ORRIX 处理完成" : "ORRIX 正在思考"}
      </span>
      {/* Header：动态思考提示，减少用户等待焦虑 */}
      <div className="flex items-center gap-2">
        {isTerminal ? (
          <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        ) : (
          <span className="relative flex h-4 w-4">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-info opacity-75" aria-hidden="true" />
            <Sparkles className="relative h-4 w-4 text-info" aria-hidden="true" />
          </span>
        )}
        <span className="text-sm font-medium text-foreground">
          {isTerminal ? "ORRIX 处理结果" : "ORRIX 正在思考…"}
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

      {/* 当前阶段：高亮显示，让用户感知到持续进展 */}
      <div
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm",
          isTerminal
            ? "bg-muted text-muted-foreground"
            : "bg-info/10 text-info",
        )}
      >
        {!isTerminal && (
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-info opacity-75" aria-hidden="true" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-info" aria-hidden="true" />
          </span>
        )}
        {state.label ?? getPhaseLabel(state.phase)}
      </div>

      {/* 相对时长 */}
      {state.startedAt && !isTerminal && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="h-3 w-3" aria-hidden="true" />
          已用时 {elapsed} 秒
        </div>
      )}

      {/* P2⑧ 思考过程折叠卡：与 legacy 路径的 ThinkingBlock 视觉统一。
          reasoning 为空时 ThinkingBlock 内部返回 null，无需在此守卫 */}
      <ThinkingBlock thinking={state.reasoning} isStreaming={!isTerminal} />

      {/* Temporary preview follows the active section only; do not splice
          unrelated sections into one transient Markdown document. */}
      {activePreview.trim().length > 0 && !isTerminal && (
        <div className="rounded-md border border-border bg-muted/20 p-2">
          <p className="text-xs text-muted-foreground mb-1">
            临时预览（最终内容以完成结果为准）
          </p>
          {/*
           * R4 修复：流式 delta 预览改用 MarkdownRenderer（isStreaming=true），
           * 与最终渲染保持同一管线（Streamdown），消除「流式纯文本 → 完成后 Markdown」视觉断层。
           * —— 旧实现用 whitespace-pre-wrap + text-xs + text-foreground/70 + line-clamp-4，
           *    代码块/加粗/列表/标题等 Markdown 元素全部丢失，且字号/颜色与最终渲染不一致。
           * —— 现在用 MarkdownRenderer isStreaming=true，让 Streamdown 走 streaming 模式
           *    （parseIncompleteMarkdown + fadeIn 动画），与 conversation-blocks-renderer L1185 一致。
           */}
          <MarkdownRenderer
            content={truncateStreamingPreview(activePreview)}
            isStreaming={true}
          />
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
        <p className="text-xs text-warning">
          连接可能已中断，但无法自动恢复（缺少 requestId）。
        </p>
      )}
    </div>
  )
}
