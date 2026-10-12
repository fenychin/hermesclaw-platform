/**
 * Panel1StrategicAwareness — 战略态势感知面板 (P1)
 *
 * 展示 8 维雷达 + 政策热词矩阵 + 战术信号流。
 * 数据链闭环：API 无数据时显示等待态（不再使用 PLACEHOLDER_RADAR 假数据）。
 */
"use client"

import React, { useMemo, useState, useEffect } from "react"
import { useIntelSnapshot } from "@/hooks/use-intel-snapshot"
import { intelEventBus } from "@/contexts/intel-event-bus"
import { useIndustryIntelStore } from "@/stores/industry-intel-store"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import type { RadarDimension, IntelSignalDetected } from "@/types/industry-intel"

// ─── 极坐标雷达图 ────────────────────────────────────────────────────────

function PolarRadar({ dimensions }: { dimensions: RadarDimension[] }) {
  const cx = 80, cy = 80, r = 68
  const levels = 4 // 4 个同心环（0, 25, 50, 75, 100）

  // 每个维度的弧度（从上开始，顺时针）
  const step = (2 * Math.PI) / dimensions.length
  const startAngle = -Math.PI / 2 // 12 点钟方向

  // 网格线（环形 + 射线）
  const gridCircles = Array.from({ length: levels }, (_, i) => {
    const lr = (r / levels) * (i + 1)
    return (
      <circle
        key={`grid-${i}`}
        cx={cx} cy={cy} r={lr}
        fill="none"
        stroke="rgb(39 39 42 / 0.6)"
        strokeWidth="0.5"
      />
    )
  })

  const gridLines = dimensions.map((_, i) => {
    const angle = startAngle + i * step
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r
    return (
      <line
        key={`ray-${i}`}
        x1={cx} y1={cy} x2={x} y2={y}
        stroke="rgb(39 39 42 / 0.6)"
        strokeWidth="0.5"
      />
    )
  })

  // 标签
  const labels = dimensions.map((dim, i) => {
    const angle = startAngle + i * step
    const lr = r + 14
    const x = cx + Math.cos(angle) * lr
    const y = cy + Math.sin(angle) * lr
    return (
      <text
        key={dim.key}
        x={x} y={y}
        textAnchor="middle"
        dominantBaseline="middle"
        className="fill-muted-foreground text-[6px]"
        fontSize="6"
      >
        {dim.label.length > 4 ? dim.label.slice(0, 4) : dim.label}
      </text>
    )
  })

  // 数据多边形 + 填充
  const dataPoints = dimensions.map((dim, i) => {
    const angle = startAngle + i * step
    const vr = (dim.value / 100) * r
    return { x: cx + Math.cos(angle) * vr, y: cy + Math.sin(angle) * vr }
  })
  const polyPoints = dataPoints.map(p => `${p.x},${p.y}`).join(" ")

  // 数据点圆
  // 数据可视化配色：SVG presentation 属性不支持 CSS 变量，保留 hex（token: --chart-2）
  const dataDots = dataPoints.map((p, i) => (
    <circle key={`dot-${i}`} cx={p.x} cy={p.y} r="2" fill="var(--viz-1)" />
  ))

  // 数值标签
  const valueLabels = dimensions.map((dim, i) => {
    const angle = startAngle + i * step
    const vr = (dim.value / 100) * r
    const x = cx + Math.cos(angle) * vr
    const y = cy + Math.sin(angle) * vr
    const offsetX = Math.cos(angle) * 8
    const offsetY = Math.sin(angle) * 8
    return (
      <text
        key={`val-${i}`}
        x={x + offsetX} y={y + offsetY}
        textAnchor="middle"
        dominantBaseline="middle"
        className="fill-muted-foreground text-[5px]"
        fontSize="5"
      >
        {dim.value}
      </text>
    )
  })

  return (
    <svg viewBox="0 0 160 160" className="w-full h-40" aria-label="雷达图">
      {gridCircles}
      {gridLines}
      {/* 数据可视化配色：SVG 不支持 CSS 变量，保留 hex/rgba（token: --chart-2） */}
      <polygon
        points={polyPoints}
        fill="rgba(59,130,246,0.12)"
        stroke="var(--viz-1)"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {dataDots}
      {labels}
      {valueLabels}
    </svg>
  )
}

function SignalItem({ signal }: { signal: IntelSignalDetected }) {
  const levelColor =
    signal.threatLevel === "L3"
      ? "border-destructive/50 bg-destructive/10"
      : signal.threatLevel === "L2"
        ? "border-warning/50 bg-warning/10"
        : "border-border bg-muted/50"

  return (
    <div className={`border rounded px-2.5 py-1.5 text-xs ${levelColor}`} role="listitem">
      <div className="flex items-center justify-between">
        <span className="text-foreground truncate">{signal.title}</span>
        <span className="text-muted-foreground/70 font-mono text-[10px]">{signal.threatLevel}</span>
      </div>
      <div className="flex items-center gap-2 mt-0.5 text-muted-foreground">
        <span>{signal.source ?? "—"}</span>
        <span>{(signal.confidence * 100).toFixed(0)}%</span>
      </div>
    </div>
  )
}

// ─── 主组件 ────────────────────────────────────────────────────────────

export function Panel1StrategicAwareness() {
  const activeIndustryId = useIndustryIntelStore((s) => s.activeIndustryId)
  const { snapshot, isLoading } = useIntelSnapshot({ packId: activeIndustryId })
  // PERF(v3.42.05): 独立订阅事件总线——只监听 signal 事件，不与 Panel2/P3 耦合
  const [signals, setSignals] = useState<IntelSignalDetected[]>([])
  useEffect(() => intelEventBus.on("signal", (e) => {
    // PERF(L3): startTransition 标记为低优先级，避免 signal 批量到达时阻塞 hotWords useMemo 重算
    React.startTransition(() => setSignals((prev) => [e as IntelSignalDetected, ...prev].slice(0, 50)))
  }), [])

  // 数据链闭环：API 无数据时 radar 为空数组，显示等待态（不再 fallback 到 PLACEHOLDER_RADAR）
  const radar = snapshot?.radarSection?.dimensions ?? []
  const hasRadarData = radar.length > 0
  // P1-14: 雷达计算模式（AGENTS.md §9.4 降级路径强制约定）
  // mode === "db-fallback" → Tavily/LLM 不可用，走 DB 统计降级路径
  // mode === "no-data" → 无 A1 产出且无 AgentLog，雷达无数据
  const radarMode = snapshot?.radarSection?.mode
  const isDbFallback = radarMode === "db-fallback"
  const isNoData = radarMode === "no-data" || !hasRadarData

  // 热词：从 SSE signals 中提取 title 做词频统计
  // 数据链闭环：无信号时返回空数组，UI 显示空态（不再使用硬编码默认热词）
  const hotWords = useMemo(() => {
    if (signals.length === 0) return []
    // 从信号 title 中提取关键词
    const wordCount = new Map<string, number>()
    for (const s of signals.slice(0, 20)) {
      const words = s.title.split(/[\s,，、()（）\-—]+/).filter((w) => w.length >= 2)
      for (const w of words) {
        wordCount.set(w, (wordCount.get(w) ?? 0) + 1)
      }
    }
    return [...wordCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([word, count]) => ({ word, heat: Math.min(99, 50 + count * 15) }))
  }, [signals])
  const displaySignals = signals.length > 0 ? signals.slice(0, 8) : []
  const snapshotTime = snapshot?.generatedAt
    ? new Date(snapshot.generatedAt).toLocaleTimeString("zh-CN")
    : null

  return (
    <Card className="h-full border-border bg-background flex flex-col" aria-label="战略态势感知面板">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-foreground flex items-center justify-between">
          <span>战略态势感知</span>
          {snapshotTime && (
            <span className="text-[10px] text-muted-foreground/70 font-normal">
              更新于 {snapshotTime}
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 space-y-3 overflow-auto pt-0">
        {/* 8 维极坐标雷达 */}
        <section aria-label="8维雷达得分">
          <div className="flex items-center justify-between mb-1.5">
            <h4 className="text-[11px] text-muted-foreground">雷达得分</h4>
            {/* P1-14: 展示 skill 输出的 db-fallback 降级状态徽章（AGENTS.md §9.4） */}
            {isDbFallback && (
              <Badge
                variant="destructive"
                className="h-4 px-1.5 text-[9px] font-medium"
                title="Tavily/LLM 不可用，雷达评分基于 DB 统计降级路径生成，数据可信度较低"
              >
                DB 降级模式
              </Badge>
            )}
            {radarMode === "llm+tavily" && (
              <Badge
                variant="outline"
                className="h-4 px-1.5 text-[9px] font-medium border-success/40 text-success bg-success/5"
                title="雷达评分由 Tavily + LLM 实时生成，数据可信度高"
              >
                LLM·实时
              </Badge>
            )}
            {isNoData && !isLoading && (
              <Badge
                variant="outline"
                className="h-4 px-1.5 text-[9px] font-medium border-border text-muted-foreground"
                title="等待 A1 Agent 产出雷达评分"
              >
                等待数据
              </Badge>
            )}
          </div>
          {isLoading ? (
            <div className="space-y-1.5">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-4 w-full bg-muted" />
              ))}
            </div>
          ) : hasRadarData ? (
            <PolarRadar dimensions={radar} />
          ) : (
            <div className="h-40 flex items-center justify-center text-[10px] text-muted-foreground/70 italic">
              等待 A1 Agent 产出
            </div>
          )}
        </section>

        {/* 政策热词矩阵 */}
        <section aria-label="政策热词矩阵">
          <h4 className="text-[11px] text-muted-foreground mb-1.5">政策热词</h4>
          <div className="flex flex-wrap gap-1.5" role="list">
            {hotWords.length === 0 ? (
              <p className="text-[10px] text-muted-foreground/70 italic">等待信号事件…</p>
            ) : (
              hotWords.map((hw) => (
                <span
                  key={hw.word}
                  className="inline-flex items-center px-2 py-0.5 rounded text-[11px] bg-muted text-muted-foreground"
                  role="listitem"
                  aria-label={`${hw.word} 热度${hw.heat}`}
                >
                  {hw.word}
                  <span className="ml-1 text-muted-foreground/70">{hw.heat}</span>
                </span>
              ))
            )}
          </div>
        </section>

        {/* 战术信号流 */}
        <section aria-label="战术信号流">
          <h4 className="text-[11px] text-muted-foreground mb-1.5">
            战术信号 {displaySignals.length > 0 && `(${displaySignals.length})`}
          </h4>
          {displaySignals.length === 0 ? (
            <p className="text-xs text-muted-foreground/70 italic">等待信号事件…</p>
          ) : (
            <div className="space-y-1 max-h-48 overflow-auto" role="list">
              {displaySignals.map((s, i) => (
                <SignalItem key={`${s.title}-${i}`} signal={s} />
              ))}
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  )
}
