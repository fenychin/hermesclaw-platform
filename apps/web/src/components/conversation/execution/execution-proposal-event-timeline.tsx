/**
 * ExecutionProposalEventTimeline — 执行事件时间线
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 当前执行证据可视化。
 *
 * 展示事件时间线，每个事件显示：eventType, createdAt（timestamp）, traceId（eventId）。
 * 禁止显示 raw ExecutionEvent payload。
 * running 状态时使用 aria-live=polite。
 *
 * 强制约束：
 * - 不打印完整 answer / SSE / receipt / 用户输入到 console
 * - 仅展示事件类型、时间与可追踪 ID，不展开 payload
 */
"use client"

import { memo, useId, useState, useCallback } from "react"
import { ChevronDown, Circle } from "lucide-react"
import { cn } from "@/lib/utils"
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts"
import { truncateProposalId } from "./execution-proposal-utils"

export interface ExecutionProposalEventTimelineProps {
  events: ExecutionEvent[]
  /** 审计追踪 ID（展示在时间线顶部） */
  auditTraceId?: string | null
  /** 当前提案状态（running 时启用 aria-live） */
  isLive?: boolean
  className?: string
}

export const ExecutionProposalEventTimeline = memo(
  function ExecutionProposalEventTimeline({
    events,
    auditTraceId,
    isLive = false,
    className,
  }: ExecutionProposalEventTimelineProps) {
    const [expanded, setExpanded] = useState(false)
    const contentId = useId()
    const buttonId = useId()

    const handleToggle = useCallback(() => {
      setExpanded((v) => !v)
    }, [])

    if (!events || events.length === 0) {
      return null
    }

    return (
      <div
        className={cn("rounded-md border border-border", className)}
        aria-live={isLive ? "polite" : undefined}
        aria-label="执行事件时间线"
      >
        <button
          type="button"
          id={buttonId}
          onClick={handleToggle}
          aria-expanded={expanded}
          aria-controls={contentId}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/30"
        >
          <span>事件时间线（{events.length}）</span>
          <ChevronDown
            className={cn(
              "h-4 w-4 transition-transform",
              expanded ? "rotate-0" : "-rotate-90",
            )}
            aria-hidden="true"
          />
        </button>

        {expanded && (
          <div
            id={contentId}
            role="region"
            aria-labelledby={buttonId}
            className="px-3 pb-3"
          >
            {/* 审计追踪引用 */}
            {auditTraceId && (
              <div className="mb-2 flex items-center gap-1 text-xs text-muted-foreground">
                <span>审计追踪：</span>
                <code className="font-mono">
                  {truncateProposalId(auditTraceId)}
                </code>
              </div>
            )}

            {/* 事件列表 */}
            <ol className="space-y-2">
              {events.map((evt, index) => (
                <li
                  key={evt.eventId}
                  className="flex items-start gap-2 text-xs"
                >
                  <Circle
                    className="mt-1 h-2 w-2 shrink-0 fill-current text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-foreground">
                        {evt.eventType}
                      </span>
                      <span className="text-muted-foreground">
                        {new Date(evt.timestamp).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
                      <span>
                        Event：{truncateProposalId(evt.eventId)}
                      </span>
                      {evt.taskId && (
                        <span>Task：{truncateProposalId(evt.taskId)}</span>
                      )}
                      {evt.workflowRunId && (
                        <span>
                          Workflow：{truncateProposalId(evt.workflowRunId)}
                        </span>
                      )}
                    </div>
                    {/* 不显示 raw payload —— 仅显示事件序号 */}
                    <span className="sr-only">
                      事件序号 {index + 1}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    )
  },
)
