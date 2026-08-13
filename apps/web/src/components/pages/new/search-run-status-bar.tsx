"use client";

/**
 * Search Run Status Bar —— 6 状态条
 *
 * 6 状态：pending / dispatched / running / handoff_required / succeeded / failed(/ timeout)
 *
 * 收敛原则（CLAUDE.md §11）：
 * - 进度可视化只用 snapshot 中的真实字段
 * - 不展示 timer / spinner 等虚拟进度
 * - 来源 URL 长度截断到 3 条以内，避免长尾污染视觉
 */

import { cn } from "@/lib/utils"
import {
  CircleDashed,
  Circle,
  Loader2,
  Hand,
  CheckCircle2,
  XCircle,
  Timer,
  Globe,
} from "lucide-react"
import type { SearchRunPhase, SearchRunSnapshot } from "@/hooks/use-search-run"

interface StatusDisplay {
  label: string
  description: string
  icon: React.ComponentType<{ className?: string }>
  tone: "neutral" | "primary" | "warning" | "danger" | "success"
}

const STATUS_DISPLAY: Record<SearchRunPhase, StatusDisplay> = {
  idle: {
    label: "待发起",
    description: "未发起搜索任务",
    icon: Circle,
    tone: "neutral",
  },
  pending: {
    label: "正在派发",
    description: "正在写入审计记录与搜索任务",
    icon: Loader2,
    tone: "primary",
  },
  dispatched: {
    label: "已派发",
    description: "搜索任务已落库，等待执行引擎拉起",
    icon: CircleDashed,
    tone: "primary",
  },
  running: {
    label: "正在执行",
    description: "智能体正在调用搜索引擎/浏览器引擎",
    icon: Loader2,
    tone: "primary",
  },
  handoff_required: {
    label: "需要您接管",
    description: "本次搜索遇到验证码或人工接管，已记录到审批中心",
    icon: Hand,
    tone: "warning",
  },
  succeeded: {
    label: "已完成",
    description: "搜索结果已收集，正在整理证据",
    icon: CheckCircle2,
    tone: "success",
  },
  failed: {
    label: "已失败",
    description: "搜索执行失败，请查看证据抽屉中的失败原因",
    icon: XCircle,
    tone: "danger",
  },
  timeout: {
    label: "已超时",
    description: "等待搜索结果超过 60 秒上限",
    icon: Timer,
    tone: "danger",
  },
  polling: {
    label: "正在轮询",
    description: "正在拉取最新状态",
    icon: Loader2,
    tone: "primary",
  },
}

const TONE_CLASSES: Record<StatusDisplay["tone"], string> = {
  neutral: "text-muted-foreground bg-muted/40 border-border",
  primary: "text-primary bg-primary/10 border-primary/30",
  warning: "text-warning bg-warning/10 border-warning/30",
  danger: "text-danger bg-danger/10 border-danger/30",
  success: "text-success bg-success/10 border-success/30",
}

export interface SearchRunStatusBarProps {
  snapshot: SearchRunSnapshot
  onOpenEvidence?: () => void
  /** P2-3.1: inline 接管按钮 - 用户选择「继续尝试」 */
  onContinue?: () => void
  /** P2-3.1: inline 接管按钮 - 用户选择「取消搜索」 */
  onCancel?: () => void
  /** P2-3.1: inline 接管按钮 loading 态 */
  handoffSubmitting?: boolean
}

export function SearchRunStatusBar({
  snapshot,
  onOpenEvidence,
  onContinue,
  onCancel,
  handoffSubmitting,
}: SearchRunStatusBarProps) {
  const display = STATUS_DISPLAY[snapshot.phase]
  const isRunning = [
    "pending",
    "dispatched",
    "running",
    "polling",
  ].includes(snapshot.phase)

  if (snapshot.phase === "idle") {
    return null
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-center gap-3 rounded-xl border px-3 py-2 text-sm",
        TONE_CLASSES[display.tone],
      )}
    >
      <span className="flex h-6 w-6 items-center justify-center">
        <display.icon
          className={cn(
            "size-4",
            isRunning && "animate-spin",
          )}
        />
      </span>
      <div className="flex-1 min-w-0">
        <p className="font-medium leading-tight">{display.label}</p>
        <p className="text-[11px] text-muted-foreground leading-tight">
          {display.description}
        </p>
        {(snapshot.phase === "failed" || snapshot.phase === "timeout") &&
          snapshot.errorMessage && (
            <p
              className={cn(
                "mt-1 text-[11px] leading-tight break-words",
                snapshot.phase === "timeout"
                  ? "text-warning/90"
                  : "text-danger/90",
              )}
              title={snapshot.errorMessage}
            >
              原因:{snapshot.errorMessage}
            </p>
          )}
        {snapshot.phase === "handoff_required" &&
          snapshot.errorMessage && (
            <p className="mt-1 text-[11px] leading-tight break-words text-warning/90">
              原因:{snapshot.errorMessage}
            </p>
          )}
      </div>

      {snapshot.sourceUrls.length > 0 && (
        <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <Globe className="size-3" />
          {snapshot.sourceUrls.length} 源
        </span>
      )}

      {snapshot.phase === "handoff_required" && (onContinue || onCancel) && (
        <div className="flex items-center gap-2">
          {onContinue && (
            <button
              type="button"
              onClick={onContinue}
              disabled={handoffSubmitting}
              className={cn(
                "rounded-md px-2 py-1 text-xs",
                "bg-primary/20 text-primary hover:bg-primary/30",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                "disabled:opacity-60 disabled:cursor-not-allowed",
              )}
            >
              {handoffSubmitting ? "处理中…" : "继续尝试"}
            </button>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={handoffSubmitting}
              className={cn(
                "rounded-md px-2 py-1 text-xs",
                "bg-danger/20 text-danger hover:bg-danger/30",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-danger/50",
                "disabled:opacity-60 disabled:cursor-not-allowed",
              )}
            >
              {handoffSubmitting ? "处理中…" : "取消搜索"}
            </button>
          )}
        </div>
      )}

      {snapshot.phase === "failed" && onOpenEvidence && (
        <button
          type="button"
          onClick={onOpenEvidence}
          className={cn(
            "rounded-md px-2 py-1 text-xs",
            "bg-danger/20 text-danger hover:bg-danger/30",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-danger/50",
          )}
        >
          查看失败原因
        </button>
      )}

      {snapshot.phase === "succeeded" && onOpenEvidence && (
        <button
          type="button"
          onClick={onOpenEvidence}
          className={cn(
            "rounded-md px-2 py-1 text-xs",
            "bg-success/20 text-success hover:bg-success/30",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-success/50",
          )}
        >
          展开证据
        </button>
      )}
    </div>
  )
}
