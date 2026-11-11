"use client";

/**
 * 分析报告图表块（2026-10-16 产品化：报告富媒体化）
 *
 * 报告 LLM 按 ```chart {"type":"bar"|"pie"|"line","title":..,"unit":..,"data":[{name,value}]} ```
 * 指令块输出图表数据；本组件把指令渲染为 recharts 专业图表（柱状/饼图/折线）。
 * ChartRichContent：把消息 content 按 chart 块分段——文本段走 MarkdownRenderer，图表段走 ChartBlock。
 */
import { memo, useMemo } from "react";
import {
  ResponsiveContainer, BarChart, Bar, PieChart, Pie, Cell, LineChart, Line,
  XAxis, YAxis, Tooltip, CartesianGrid,
} from "recharts";
import { BarChart3 } from "lucide-react";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";

const CHART_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16"];
const AXIS_COLOR = "#94a3b8";

type ChartSpec = {
  type?: string;
  title?: string;
  unit?: string;
  data?: Array<{ name?: unknown; value?: unknown }>;
};

function normalizeData(raw: ChartSpec["data"]): Array<{ name: string; value: number }> {
  if (!Array.isArray(raw)) return []
  return raw
    .map((d) => ({
      name: String(d?.name ?? "").slice(0, 16) || "-",
      value: Number(d?.value),
    }))
    .filter((d) => Number.isFinite(d.value))
    .slice(0, 8)
}

export function ChartBlock({ spec }: { spec: ChartSpec }) {
  const data = useMemo(() => normalizeData(spec.data), [spec.data])
  const type = spec.type === "pie" || spec.type === "line" ? spec.type : "bar"
  if (data.length === 0) return null
  const unitSuffix = spec.unit ? `（${spec.unit}）` : ""

  return (
    <div className="my-3 rounded-lg border border-border/60 bg-card/70 p-3 select-none">
      {spec.title && (
        <div className="flex items-center gap-1.5 mb-2">
          <BarChart3 className="size-3 text-primary shrink-0" />
          <span className="text-xs font-medium text-foreground truncate">{spec.title}{unitSuffix}</span>
        </div>
      )}
      <div className="h-[220px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          {type === "pie" ? (
            <PieChart>
              <Pie data={data} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={78} label={(e: { name?: string; percent?: number }) => `${e.name ?? ""} ${Math.round((e.percent ?? 0) * 100)}%`} labelLine={false} fontSize={10}>
                {data.map((_, i) => (
                  <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} stroke="var(--color-card, #1e293b)" strokeWidth={1} />
                ))}
              </Pie>
              <Tooltip contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8, fontSize: 11 }} itemStyle={{ color: "#e2e8f0" }} />
            </PieChart>
          ) : type === "line" ? (
            <LineChart data={data} margin={{ top: 6, right: 12, bottom: 4, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="name" tick={{ fill: AXIS_COLOR, fontSize: 10 }} stroke="#475569" />
              <YAxis tick={{ fill: AXIS_COLOR, fontSize: 10 }} stroke="#475569" width={36} />
              <Tooltip contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8, fontSize: 11 }} itemStyle={{ color: "#e2e8f0" }} />
              <Line type="monotone" dataKey="value" stroke={CHART_COLORS[0]} strokeWidth={2} dot={{ r: 3, fill: CHART_COLORS[0] }} />
            </LineChart>
          ) : (
            <BarChart data={data} margin={{ top: 6, right: 12, bottom: 4, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="name" tick={{ fill: AXIS_COLOR, fontSize: 10 }} stroke="#475569" interval={0} angle={data.length > 5 ? -18 : 0} textAnchor={data.length > 5 ? "end" : "middle"} height={data.length > 5 ? 40 : 24} />
              <YAxis tick={{ fill: AXIS_COLOR, fontSize: 10 }} stroke="#475569" width={36} />
              <Tooltip contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8, fontSize: 11 }} itemStyle={{ color: "#e2e8f0" }} cursor={{ fill: "#33415533" }} />
              <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                {data.map((_, i) => (
                  <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  )
}

const CHART_BLOCK_RE = /```chart\s*(\{[\s\S]*?\})\s*```/g

/** 含图表的报告分段渲染：文本段 MarkdownRenderer，chart 块 ChartBlock */
export const ChartRichContent = memo(function ChartRichContent({ content }: { content: string }) {
  const parts = useMemo(() => {
    const segments: Array<{ kind: "text" | "chart"; body: string }> = []
    let last = 0
    for (const m of content.matchAll(CHART_BLOCK_RE)) {
      const idx = m.index ?? 0
      if (idx > last) segments.push({ kind: "text", body: content.slice(last, idx) })
      segments.push({ kind: "chart", body: m[1] })
      last = idx + m[0].length
    }
    if (last < content.length) segments.push({ kind: "text", body: content.slice(last) })
    return segments
  }, [content])

  return (
    <div className="w-full min-w-0">
      {parts.map((seg, i) => {
        if (seg.kind === "text") {
          if (!seg.body.trim()) return null
          return <MarkdownRenderer key={i} content={seg.body} />
        }
        let spec: ChartSpec | null = null
        try { spec = JSON.parse(seg.body) as ChartSpec } catch { spec = null }
        if (!spec) return null
        return <ChartBlock key={i} spec={spec} />
      })}
    </div>
  )
})

/** 判断消息是否含图表指令块（渲染分流用，导出供 memo 比较器外的分支判断） */
export function hasChartBlocks(content: string): boolean {
  return content.includes("```chart")
}
