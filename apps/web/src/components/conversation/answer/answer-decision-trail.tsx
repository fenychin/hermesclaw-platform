/**
 * AnswerDecisionTrail — 回答决策链路
 *
 * 可折叠的"回答如何产生"区块。显示 6 个阶段的状态投影。
 * 不展示 chain-of-thought、token、内部 prompt。
 * blocked 必须在"策略与范围检查"阶段明确显示已阻断。
 */
"use client"

import { useState, useCallback } from "react"
import { ChevronDown, Check, Loader2, X, AlertTriangle, Ban } from "lucide-react"
import { cn } from "@/lib/utils"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import type { AnswerStreamUiState } from "@/types/answer-ui"

export interface AnswerDecisionTrailProps {
  status: AnswerViewModel["status"]
  governance: AnswerViewModel["governance"]
  quality: AnswerViewModel["quality"]
  streamState?: AnswerStreamUiState
  traceId: string
  evidenceCount: number
  onOpenTrace?: (traceId: string) => void
  className?: string
}

type PhaseStatus = "done" | "active" | "blocked" | "pending" | "failed"

interface Phase {
  label: string
  status: PhaseStatus
  detail?: string
}

const PHASE_TONE: Record<PhaseStatus, { icon: typeof Check; className: string }> = {
  done: { icon: Check, className: "text-emerald-400" },
  active: { icon: Loader2, className: "text-blue-400 animate-spin" },
  blocked: { icon: Ban, className: "text-red-400" },
  pending: { icon: AlertTriangle, className: "text-amber-400" },
  failed: { icon: X, className: "text-red-400" },
}

export function AnswerDecisionTrail({
  status,
  governance,
  quality,
  streamState,
  traceId,
  evidenceCount,
  onOpenTrace,
  className,
}: AnswerDecisionTrailProps) {
  const [expanded, setExpanded] = useState(false)

  const handleToggle = useCallback(() => {
    setExpanded((v) => !v)
  }, [])

  // 计算各阶段状态
  const isFinal = ["completed", "partial", "blocked", "failed", "cancelled"].includes(status)
  const isBlocked = governance.approvalStatus === "blocked" || status === "blocked"
  const isFailed = status === "failed"

  const phases: Phase[] = [
    {
      label: "1. ORRIX Core 接收输入",
      status: "done",
      detail: isFinal ? "已接收" : streamState?.startedAt ? "已接收" : "等待中",
    },
    {
      label: "2. 策略与范围检查",
      status: isBlocked
        ? "blocked"
        : governance.approvalStatus === "pending"
          ? "pending"
          : "done",
      detail: isBlocked
        ? "已阻断"
        : governance.approvalStatus === "pending"
          ? "需审批"
          : "通过",
    },
    {
      label: "3. 回答生成",
      status: isFailed
        ? "failed"
        : status === "completed" || status === "partial"
          ? "done"
          : streamState?.phase === "composing" || status === "streaming"
            ? "active"
            : quality.fallbackApplied
              ? "done"
              : "pending",
      detail: quality.fallbackApplied ? "降级" : undefined,
    },
    {
      label: "4. 格式校验",
      status: isFailed
        ? "failed"
        : quality.formatValid
          ? "done"
          : isFinal
            ? "pending"
            : "pending",
      detail: quality.formatValid ? "通过" : "需修复",
    },
    {
      label: "5. 质量评估",
      status: isFinal ? "done" : "pending",
      detail: quality.issues.length > 0 ? `存在 ${quality.issues.length} 个问题` : "已评估",
    },
    {
      label: "6. 最终裁决",
      status: isFinal ? "done" : "active",
      detail: status,
    },
  ]

  const contentId = "decision-trail-content"
  const buttonId = "decision-trail-button"

  return (
    <div className={cn("rounded-md border border-border", className)}>
      <button
        type="button"
        id={buttonId}
        onClick={handleToggle}
        aria-expanded={expanded}
        aria-controls={contentId}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/30"
      >
        <span>回答如何产生</span>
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
          className="space-y-2 px-3 pb-3"
        >
          {phases.map((phase) => {
            const tone = PHASE_TONE[phase.status]
            const Icon = tone.icon
            return (
              <div key={phase.label} className="flex items-center gap-2 text-xs">
                <Icon className={cn("h-3.5 w-3.5 shrink-0", tone.className)} aria-hidden="true" />
                <span className="text-muted-foreground">{phase.label}</span>
                {phase.detail && (
                  <span className={cn("ml-auto", tone.className)}>{phase.detail}</span>
                )}
              </div>
            )
          })}

          {/* 证据计数 */}
          <div className="pt-1 text-xs text-muted-foreground">
            证据引用：{evidenceCount} 条
          </div>

          {/* 追踪链接 */}
          {onOpenTrace && (
            <button
              type="button"
              onClick={() => onOpenTrace(traceId)}
              className="text-xs text-blue-400 hover:underline"
            >
              查看审计追踪
            </button>
          )}
        </div>
      )}
    </div>
  )
}
