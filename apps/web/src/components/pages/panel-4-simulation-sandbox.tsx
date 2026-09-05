/**
 * Panel4SimulationSandbox — 决策推演沙盘面板 (P4)
 *
 * Phase 4 升级：路径高亮、胜率 Badge、sandboxPreFill 联动预填。
 * 自动化等级硬锁定 L1（仅执行用户提交的推演，不做自主决策）。
 *
 * 三域原则：不做任何领域判断，只做视图渲染。
 */
"use client"

import React, { useState, useEffect } from "react"
import { useSandboxSubmit } from "@/hooks/use-sandbox-submit"
import { useIndustryIntelStore } from "@/stores/industry-intel-store"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { AlertTriangle } from "lucide-react"
import type { SandboxSubmitInput, ScenarioResult, PredictionPath } from "@/types/industry-intel"

// ─── 子组件：胜率 Badge ────────────────────────────────────────────────

function WinRateBadge({ rate }: { rate: number }) {
  const pct = Math.round(rate * 100)
  let variant: "emerald" | "amber" | "red" = "red"
  if (pct >= 70) variant = "emerald"
  else if (pct >= 40) variant = "amber"

  const colorMap = {
    emerald: "border-success/30 bg-success/10 text-success",
    amber: "border-warning/30 bg-warning/10 text-warning",
    red: "border-destructive/30 bg-destructive/10 text-destructive",
  }

  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono border ${colorMap[variant]}`}
      aria-label={`胜率 ${pct}%`}
    >
      {pct}%
    </span>
  )
}

// ─── 子组件：路径卡片（带高亮） ─────────────────────────────────────────

function PathCard({
  path,
  index,
  highlighted,
}: {
  path: PredictionPath
  index: number
  highlighted: boolean
}) {
  const labels = ["PATH_A 乐观", "PATH_B 基准", "PATH_C 悲观"]
  const colorBorders = [
    "border-success/30",
    "border-warning/30",
    "border-destructive/30",
  ]
  const bgColors = ["bg-success/5", "bg-warning/5", "bg-destructive/5"]
  const highlightBorder = highlighted ? "ring-1 ring-ring" : ""

  return (
    <div
      className={`border rounded-lg px-3 py-2.5 ${colorBorders[index]} ${bgColors[index]} ${highlightBorder} transition-all`}
      role="article"
      aria-label={`${labels[index]}，胜率 ${Math.round(path.winRate * 100)}%`}
    >
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-medium text-foreground truncate">
            {labels[index]}
          </span>
          {path.isRecommended && (
            <span className="text-[10px] text-success shrink-0">★ 推荐</span>
          )}
        </div>
        <WinRateBadge rate={path.winRate} />
      </div>

      {/* 路径描述（P0 补全：之前完全未显示） */}
      {path.description && (
        <p className="text-[10px] text-muted-foreground mb-2 leading-relaxed line-clamp-2">
          {path.description}
        </p>
      )}

      {/* 胜率条 */}
      <div className="h-1.5 bg-muted rounded-full mb-2 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ${
            path.winRate >= 0.7
              ? "bg-success"
              : path.winRate >= 0.4
                ? "bg-warning"
                : "bg-destructive"
          }`}
          style={{ width: `${path.winRate * 100}%` }}
        />
      </div>

      {/* 数据点 */}
      {path.data && path.data.length > 0 && (
        <div className="space-y-0.5">
          {path.data.slice(0, 3).map((dp, i) => (
            <div key={i} className="flex justify-between text-[10px]">
              <span className="text-muted-foreground">{dp.t}</span>
              <span className="text-foreground font-mono">{dp.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── 子组件：行动建议卡片（P0 补全：之前完全未渲染） ────────────────────

function RecommendationCard({
  rec,
  index,
}: {
  rec: NonNullable<ScenarioResult["recommendations"]>[number]
  index: number
}) {
  const priorityLabels = ["紧急", "重要", "可选"]
  const priorityColors = [
    "border-destructive/30 bg-destructive/5 text-destructive",
    "border-warning/30 bg-warning/5 text-warning",
    "border-border/30 bg-border/5 text-muted-foreground",
  ]
  const priorityIdx = Math.min(Math.max(rec.priority - 1, 0), 2)

  return (
    <div
      className={`border rounded-lg px-3 py-2 ${priorityColors[priorityIdx]}`}
      role="article"
      aria-label={`建议 ${index + 1}：${rec.title}，优先级 ${priorityLabels[priorityIdx]}`}
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-[11px] font-medium text-foreground truncate">
          {rec.title}
        </span>
        <span className="text-[10px] font-mono shrink-0 ml-2">
          P{rec.priority} · {priorityLabels[priorityIdx]}
        </span>
      </div>
      {rec.description && (
        <p className="text-[10px] text-muted-foreground leading-relaxed mb-1">
          {rec.description}
        </p>
      )}
      <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
        {rec.linkedPath && (
          <span className="font-mono">→ {rec.linkedPath}</span>
        )}
        {rec.estimatedImpact && (
          <span>预计影响：{rec.estimatedImpact}</span>
        )}
      </div>
    </div>
  )
}

// ─── 主组件 ────────────────────────────────────────────────────────────

export function Panel4SimulationSandbox() {
  const [scenario, setScenario] = useState("")
  const [hypothesis, setHypothesis] = useState("")
  const [timeHorizon, setTimeHorizon] = useState("30d")
  const [submitted, setSubmitted] = useState(false)

  const { isRunning, result, error, progress, submit, reset } = useSandboxSubmit()
  const sandboxPreFill = useIndustryIntelStore((s) => s.sandboxPreFill)
  const clearSandboxPreFill = useIndustryIntelStore((s) => s.clearSandboxPreFill)

  // 从 store 的 sandboxPreFill 预填表单（Panel3 节点→沙盘联动）
  useEffect(() => {
    if (sandboxPreFill && !submitted) {
      if (sandboxPreFill.scenario) setScenario(sandboxPreFill.scenario)
      if (sandboxPreFill.hypothesis) setHypothesis(sandboxPreFill.hypothesis)
      if (sandboxPreFill.timeHorizon) setTimeHorizon(sandboxPreFill.timeHorizon)
    }
  }, [sandboxPreFill, submitted])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!scenario.trim() || !hypothesis.trim()) return

    const request: SandboxSubmitInput = {
      packId: "industry-intelligence-v2",
      scenario: scenario.trim(),
      hypothesis: hypothesis.trim(),
      timeHorizon: timeHorizon.trim(),
      automationLevel: "L1",
    }

    setSubmitted(true)
    clearSandboxPreFill()
    await submit(request)
  }

  const handleReset = () => {
    reset()
    setSubmitted(false)
    setScenario("")
    setHypothesis("")
    clearSandboxPreFill()
  }

  // 找推荐路径索引（用于高亮）
  const recommendedIndex = result?.paths?.findIndex((p) => p.isRecommended) ?? -1

  return (
    <Card
      className="h-full border-border bg-background flex flex-col"
      aria-label="决策推演沙盘面板"
    >
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-foreground flex items-center justify-between">
          <span>决策推演沙盘</span>
          <div className="flex items-center gap-2">
            {sandboxPreFill && !submitted && (
              <span className="text-[10px] text-success bg-success/10 border border-success/20 rounded px-1.5 py-0.5">
                联动预填
              </span>
            )}
            <span className="text-[10px] text-muted-foreground/70 font-mono">L1 ONLY</span>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 overflow-auto pt-0 space-y-3">
        {/* 输入表单 */}
        {!submitted || (!isRunning && !result) ? (
          <form onSubmit={handleSubmit} className="space-y-2.5" aria-label="沙盘推演输入表单">
            {/* 来源节点指示 */}
            {sandboxPreFill?.sourceNodeId && (
              <div className="text-[10px] text-info bg-info/10 border border-info/20 rounded px-2 py-1">
                ← 从星云节点联动：<span className="font-mono">{sandboxPreFill.sourceNodeId}</span>
              </div>
            )}

            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5" htmlFor="sandbox-scenario">
                场景描述
              </label>
              <Input
                id="sandbox-scenario"
                className="h-8 text-xs bg-background border-border"
                placeholder="如：欧盟对中国电动汽车加征关税"
                value={scenario}
                onChange={(e) => setScenario(e.target.value)}
                required
                aria-required="true"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5" htmlFor="sandbox-hypothesis">
                假设条件
              </label>
              <Input
                id="sandbox-hypothesis"
                className="h-8 text-xs bg-background border-border"
                placeholder="如：税率从10%提升至25%，为期90天"
                value={hypothesis}
                onChange={(e) => setHypothesis(e.target.value)}
                required
                aria-required="true"
              />
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5" htmlFor="sandbox-horizon">
                时间范围
              </label>
              <select
                id="sandbox-horizon"
                className="w-full h-8 text-xs bg-background border border-border rounded-md px-2 text-foreground"
                value={timeHorizon}
                onChange={(e) => setTimeHorizon(e.target.value)}
              >
                <option value="7d">7 天</option>
                <option value="30d">30 天</option>
                <option value="90d">90 天</option>
                <option value="180d">180 天</option>
              </select>
            </div>
            <Button
              type="submit"
              className="w-full h-8 text-xs"
              disabled={isRunning || !scenario.trim() || !hypothesis.trim()}
            >
              {isRunning ? "推演中…" : "开始推演"}
            </Button>
          </form>
        ) : null}

        {/* 推演进度（P0 优化：显示轮询进度） */}
        {isRunning && (
          <div
            className="flex flex-col items-center justify-center py-6 space-y-2"
            aria-label="推演进行中"
            role="status"
          >
            <div className="h-8 w-8 border-2 border-success border-t-transparent rounded-full animate-spin" />
            <p className="text-xs text-muted-foreground">推演中… 正在生成 3 条预测路径</p>
            {progress && (
              <p className="text-[10px] text-muted-foreground/70 font-mono">
                轮询 {progress.current}/{progress.total}
              </p>
            )}
          </div>
        )}

        {/* 错误 */}
        {error && (
          <div
            className="border border-destructive/30 bg-destructive/10 rounded px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {error}
            <Button variant="outline" size="sm" className="ml-2 h-6 text-[10px]" onClick={handleReset}>
              重试
            </Button>
          </div>
        )}

        {/* 结果：预测路径 + 行动建议（P0 补全） */}
        {result && (
          <section aria-label="推演结果" className="space-y-3">
            {/* 预测路径 */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-[11px] text-muted-foreground">
                  预测路径 ({result.paths.length})
                </h4>
                <Button variant="outline" size="sm" className="h-6 text-[10px]" onClick={handleReset}>
                  新推演
                </Button>
              </div>
              <div className="space-y-2">
                {result.paths.map((path, i) => (
                  <PathCard
                    key={path.label ?? i}
                    path={path}
                    index={i}
                    highlighted={recommendedIndex === i}
                  />
                ))}
              </div>
            </div>

            {/* 行动建议（P0 补全：之前完全未渲染） */}
            {result.recommendations && result.recommendations.length > 0 && (
              <div>
                <h4 className="text-[11px] text-muted-foreground mb-2">
                  行动建议 ({result.recommendations.length})
                </h4>
                <div className="space-y-1.5">
                  {result.recommendations.map((rec, i) => (
                    <RecommendationCard key={rec.recommendationId ?? i} rec={rec} index={i} />
                  ))}
                </div>
              </div>
            )}

            {/* 免责声明 */}
            {result.disclaimer && (
              <p className="text-[10px] text-muted-foreground/70 italic border-t border-border pt-2">
                <AlertTriangle className="inline-block w-3 h-3 mr-1 text-warning shrink-0" />
                {result.disclaimer}
              </p>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  )
}
