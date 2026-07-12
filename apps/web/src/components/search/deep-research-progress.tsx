/**
 * DeepResearchProgress — 深度研究进度面板组件
 *
 * Phase 2.4: 实时显示深度研究的迭代进度（当前轮次、已读页面数、关键发现）。
 * 用于深度研究模式下的进度展示。
 */

import { Search, CheckCircle, Loader2, AlertCircle } from "lucide-react"

export interface DeepResearchRoundInfo {
  round: number
  queries: string[]
  findings: string[]
  durationMs: number
}

export type DeepResearchStatus = "idle" | "searching" | "analyzing" | "synthesizing" | "completed" | "failed"

interface DeepResearchProgressProps {
  status: DeepResearchStatus
  currentRound: number
  totalRounds: number
  rounds: DeepResearchRoundInfo[]
  topic: string
  /** 错误信息（status === "failed" 时显示） */
  error?: string
}

export function DeepResearchProgress({
  status,
  currentRound,
  totalRounds,
  rounds,
  topic,
  error,
}: DeepResearchProgressProps) {
  const statusConfig = {
    idle: { icon: Search, label: "准备中", color: "text-muted-foreground", spin: false },
    searching: { icon: Loader2, label: "搜索中", color: "text-primary", spin: true },
    analyzing: { icon: Loader2, label: "分析中", color: "text-primary", spin: true },
    synthesizing: { icon: Loader2, label: "生成报告", color: "text-primary", spin: true },
    completed: { icon: CheckCircle, label: "已完成", color: "text-success", spin: false },
    failed: { icon: AlertCircle, label: "失败", color: "text-destructive", spin: false },
  }

  const config = statusConfig[status]
  const StatusIcon = config.icon

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      {/* 标题栏 */}
      <div className="mb-3 flex items-center gap-2">
        <StatusIcon className={`h-4 w-4 ${config.color} ${config.spin ? "animate-spin" : ""}`} />
        <span className="text-sm font-medium text-foreground">深度研究</span>
        <span className="text-xs text-muted-foreground">·</span>
        <span className="text-xs text-muted-foreground">{config.label}</span>
      </div>

      {/* 研究主题 */}
      <p className="mb-3 text-xs text-muted-foreground line-clamp-2">{topic}</p>

      {/* 进度指示 */}
      {status !== "idle" && status !== "completed" && status !== "failed" && (
        <div className="mb-3">
          <div className="mb-1 flex justify-between text-[10px] text-muted-foreground">
            <span>第 {currentRound} 轮</span>
            <span>共 {totalRounds} 轮</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all duration-300"
              style={{ width: `${(currentRound / totalRounds) * 100}%` }}
            />
          </div>
        </div>
      )}

      {/* 已完成轮次列表 */}
      {rounds.length > 0 && (
        <div className="space-y-2">
          {rounds.map((round) => (
            <div key={round.round} className="rounded border border-border/50 bg-muted/30 p-2">
              <div className="mb-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <CheckCircle className="h-3 w-3 text-success" />
                <span>第 {round.round} 轮 · {round.durationMs}ms</span>
              </div>
              {round.findings.length > 0 && (
                <ul className="ml-4 space-y-0.5 text-[10px] text-muted-foreground">
                  {round.findings.slice(0, 3).map((finding, i) => (
                    <li key={i} className="line-clamp-1">· {finding}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 错误信息 */}
      {status === "failed" && error && (
        <div className="rounded border border-destructive/20 bg-destructive/10 p-2 text-xs text-destructive">
          {error}
        </div>
      )}
    </div>
  )
}
