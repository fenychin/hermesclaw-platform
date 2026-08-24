/**
 * AnswerQualityPanel — 回答质量面板
 *
 * 默认显示紧凑质量摘要，可展开查看详情。
 * 分数采用 0-100% 显示，前端只格式化，不能重算。
 * fallbackApplied=true 时常驻显示降级提示。
 * 没有 issue 时显示"未检测到结构化输出问题"。
 */
"use client"

import { useState, useCallback } from "react"
import { ChevronDown, AlertTriangle, Gauge } from "lucide-react"
import { cn } from "@/lib/utils"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import { formatScore } from "./answer-card-utils"

export interface AnswerQualityPanelProps {
  quality: AnswerViewModel["quality"]
  className?: string
}

export function AnswerQualityPanel({
  quality,
  className,
}: AnswerQualityPanelProps) {
  const [expanded, setExpanded] = useState(false)

  const handleToggle = useCallback(() => {
    setExpanded((v) => !v)
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        handleToggle()
      }
    },
    [handleToggle],
  )

  const contentId = "quality-detail-content"
  const buttonId = "quality-detail-button"

  return (
    <div
      className={cn(
        "rounded-md border border-border bg-muted/20 p-3 space-y-2",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Gauge className="h-4 w-4" aria-hidden="true" />
        回答质量
      </div>

      {/* 紧凑摘要 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>结构 {formatScore(quality.structureScore)}</span>
        <span>可读性 {formatScore(quality.readabilityScore)}</span>
        <span>证据覆盖 {formatScore(quality.evidenceCoverageScore)}</span>
        <span className={quality.formatValid ? "text-emerald-400" : "text-amber-400"}>
          格式：{quality.formatValid ? "通过" : "有问题"}
        </span>
        <span className={quality.fallbackApplied ? "text-amber-400" : "text-muted-foreground"}>
          降级：{quality.fallbackApplied ? "是" : "否"}
        </span>
      </div>

      {/* 降级提示 */}
      {quality.fallbackApplied && (
        <div className="flex items-center gap-2 text-xs text-amber-400">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>本回答为降级输出，质量可能受限。</span>
        </div>
      )}

      {/* 证据覆盖提示 */}
      {quality.evidenceCoverageScore < 0.3 && !quality.fallbackApplied && (
        <div className="text-xs text-muted-foreground">
          外部证据覆盖有限。
        </div>
      )}

      {/* 展开详情 */}
      <button
        type="button"
        id={buttonId}
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
        aria-expanded={expanded}
        aria-controls={contentId}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronDown
          className={cn("h-3 w-3 transition-transform", expanded ? "rotate-0" : "-rotate-90")}
          aria-hidden="true"
        />
        查看质量详情
      </button>

      {expanded && (
        <div
          id={contentId}
          role="region"
          aria-labelledby={buttonId}
          className="space-y-2 pt-1"
        >
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">结构评分</span>
              <span>{formatScore(quality.structureScore)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">可读性评分</span>
              <span>{formatScore(quality.readabilityScore)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">证据覆盖评分</span>
              <span>{formatScore(quality.evidenceCoverageScore)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">格式校验</span>
              <span className={quality.formatValid ? "text-emerald-400" : "text-amber-400"}>
                {quality.formatValid ? "通过" : "有问题"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">降级输出</span>
              <span className={quality.fallbackApplied ? "text-amber-400" : "text-emerald-400"}>
                {quality.fallbackApplied ? "是" : "否"}
              </span>
            </div>
          </div>

          <div className="pt-1 border-t border-border/50">
            <p className="text-xs font-medium text-muted-foreground mb-1">问题列表</p>
            {quality.issues.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                未检测到结构化输出问题
              </p>
            ) : (
              <ul className="space-y-1">
                {quality.issues.map((issue, idx) => (
                  <li key={idx} className="text-xs text-amber-400/90 flex items-start gap-1">
                    <span className="mt-0.5">•</span>
                    <span>{issue}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
