/**
 * ExecutionProposalEvidence — 执行证据面板
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 当前执行证据可视化。
 *
 * 展示执行证据：
 * - event count
 * - receipt completeness
 * - receipt summary
 * - EvidenceRef 引用列表
 * - ExecutionSummary 展示（存在时）
 *
 * 折叠式（默认收起）。
 *
 * 强制约束：
 * - completed proposal 必须存在真实 ExecutionSummary；无 summary 不得显示"执行完成"
 * - 不展示 raw receipt response / raw ExecutionEvent payload
 * - 仅展示脱敏摘要与可追踪引用
 */
"use client"

import { memo, useState, useCallback, useId } from "react"
import { ChevronDown, FileText, ClipboardList } from "lucide-react"
import { cn } from "@/lib/utils"
import type {
  EvidenceRef,
  ExecutionSummary,
  ExecutionProposalProjection,
} from "@orrix/agent-os/event-contracts"
import {
  getReceiptCompletenessLabel,
  getReceiptCompletenessTone,
  truncateProposalId,
  type ProposalStatusTone,
} from "./execution-proposal-utils"

export interface ExecutionProposalEvidenceProps {
  /** 事件数量（来自 Hermes 聚合） */
  eventCount: number
  /** 回执完整度 */
  receiptCompleteness: ExecutionProposalProjection["receiptCompleteness"]
  /** 回执数量（可选） */
  receiptCount?: number
  /** EvidenceRef 引用列表 */
  evidenceRefs?: EvidenceRef[]
  /** ExecutionSummary（存在时展示；completed 必须有） */
  executionSummary?: ExecutionSummary | null
  /** 默认展开 */
  defaultExpanded?: boolean
  className?: string
}

const TONE_TEXT: Record<ProposalStatusTone, string> = {
  success: "text-emerald-400",
  warning: "text-amber-400",
  danger: "text-red-400",
  neutral: "text-muted-foreground",
  info: "text-blue-400",
}

export const ExecutionProposalEvidence = memo(
  function ExecutionProposalEvidence({
    eventCount,
    receiptCompleteness,
    receiptCount,
    evidenceRefs,
    executionSummary,
    defaultExpanded = false,
    className,
  }: ExecutionProposalEvidenceProps) {
    const [expanded, setExpanded] = useState(defaultExpanded)
    const contentId = useId()
    const buttonId = useId()

    const handleToggle = useCallback(() => {
      setExpanded((v) => !v)
    }, [])

    const rcTone = getReceiptCompletenessTone(receiptCompleteness)
    const rcLabel = getReceiptCompletenessLabel(receiptCompleteness)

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
          <span className="flex items-center gap-1.5">
            <FileText className="h-4 w-4" aria-hidden="true" />
            执行证据
          </span>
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
            className="space-y-3 px-3 pb-3"
          >
            {/* 聚合统计 */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-md border border-border bg-muted/20 px-2.5 py-1.5">
                <span className="text-muted-foreground/70">事件数量</span>
                <p className="mt-0.5 font-medium text-foreground">
                  {eventCount}
                </p>
              </div>
              <div className="rounded-md border border-border bg-muted/20 px-2.5 py-1.5">
                <span className="text-muted-foreground/70">回执完整度</span>
                <p className={cn("mt-0.5 font-medium", TONE_TEXT[rcTone])}>
                  {rcLabel}
                </p>
              </div>
            </div>

            {typeof receiptCount === "number" && (
              <div className="text-xs text-muted-foreground">
                回执 {receiptCount} 条
              </div>
            )}

            {/* ExecutionSummary 展示 */}
            {executionSummary ? (
              <div className="rounded-md border border-border bg-card p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
                  执行摘要
                </div>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    最终状态：
                    <span className="text-foreground">
                      {executionSummary.finalStatus}
                    </span>
                  </p>
                  <p>
                    事件数量：
                    <span className="text-foreground">
                      {executionSummary.eventCount}
                    </span>
                  </p>
                  <p>
                    开始：
                    <span className="text-foreground">
                      {new Date(executionSummary.startedAt).toLocaleString("zh-CN")}
                    </span>
                  </p>
                  <p>
                    结束：
                    <span className="text-foreground">
                      {new Date(executionSummary.completedAt).toLocaleString("zh-CN")}
                    </span>
                  </p>
                  {executionSummary.error && (
                    <p className="text-red-400 break-words">
                      错误摘要：{executionSummary.error}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-1">
                    <span>
                      Summary：{truncateProposalId(executionSummary.summaryId)}
                    </span>
                    <span>Task：{truncateProposalId(executionSummary.taskId)}</span>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                暂无执行摘要（completed 状态必须附真实摘要）。
              </p>
            )}

            {/* EvidenceRef 引用列表 */}
            {evidenceRefs && evidenceRefs.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  证据引用（{evidenceRefs.length}）
                </p>
                <ul className="space-y-1">
                  {evidenceRefs.map((ref) => (
                    <li
                      key={ref.evidenceId}
                      className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-medium text-foreground">
                          {ref.label}
                        </span>
                        <span className="text-muted-foreground">{ref.kind}</span>
                        <span className="text-muted-foreground">
                          {ref.verification}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
                        <span>
                          ID：{truncateProposalId(ref.evidenceId)}
                        </span>
                        {ref.receiptId && (
                          <span>
                            Receipt：{truncateProposalId(ref.receiptId)}
                          </span>
                        )}
                        {ref.eventId && (
                          <span>Event：{truncateProposalId(ref.eventId)}</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                暂无证据引用。
              </p>
            )}
          </div>
        )}
      </div>
    )
  },
)
