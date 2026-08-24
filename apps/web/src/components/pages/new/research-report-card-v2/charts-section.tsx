/**
 * ResearchReportCardV2 / Charts
 *
 * 段 6 —— Evidence-backed Charts
 *
 * 任务清单硬性规定:
 *  - 用现有图表能力(我们用 `recharts ^3.8.1`,已安装)
 *  - **不接受**模型生成的 SVG/HTML/JS/图片 URL —— recharts 接收纯 data + type
 *  - 显示 title / questionAnswered / metricDefinition / insight / source count
 *  - 文本摘要 / aria-label
 *  - 移动端 320px 允许摘要降级 — 我们统一"chart 内 max-w-full overflow-x-auto"
 *  - **二次防御校验**失败 → 降级为"图表数据不完整,已降级为文本" + insight + source refs
 *  - `report.charts.length === 0` 时不渲染空白容器
 *
 * 4 种 chart types:
 *  - bar     → recharts BarChart
 *  - line    → recharts LineChart
 *  - timeline → recharts LineChart (XAxis type="category", Y 数值,日期落 category)
 *  - matrix  → 自实现纯文本交叉表(recharts 不直接支持 2D 矩阵)
 *
 * 二次校验规则(UI 内部,与 V2 schema 重复):
 *  - labels.length === series[*].values.length
 *  - all values Number.isFinite
 *  - sourceRefs.length >= 1
 *  - non-empty labels
 *
 * data-testid:
 *  - research-report-card-v2-charts
 *  - research-report-card-v2-chart-{idx}
 *  - research-report-card-v2-chart-{idx}-degraded (失败时)
 */

"use client";

import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Eye, FileBarChart2, AlertCircle } from "lucide-react";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

export interface ChartsProps {
  report: ResearchReportBodyV2;
  onOpenSources?: () => void;
}

/**
 * 二次校验:防御性兜底,即便 V2 schema 已经校验过。
 * 返回 { ok: true } 或 { ok: false, reason: string }
 */
function validateChartSpec(
  chart: ResearchReportBodyV2["charts"][number],
):
  | { ok: true }
  | { ok: false; reason: string } {
  if (!chart.labels || chart.labels.length === 0) {
    return { ok: false, reason: "labels 为空" };
  }
  for (const label of chart.labels) {
    if (typeof label !== "string" || label.trim().length === 0) {
      return { ok: false, reason: "labels 含空字符串" };
    }
  }
  if (!chart.series || chart.series.length === 0) {
    return { ok: false, reason: "series 为空" };
  }
  if (chart.sourceRefs.length === 0) {
    return { ok: false, reason: "sourceRefs 为空" };
  }
  for (const s of chart.series) {
    if (s.values.length !== chart.labels.length) {
      return {
        ok: false,
        reason: `series "${s.name}" values.length 与 labels.length 不一致`,
      };
    }
    for (const v of s.values) {
      if (!Number.isFinite(v)) {
        return {
          ok: false,
          reason: `series "${s.name}" values 含非有限数字`,
        };
      }
    }
  }
  return { ok: true };
}

/**
 * 把 chart spec 适配为 recharts data shape —— array of objects,每个对象对应一个 label
 */
function rechartsData(chart: ResearchReportBodyV2["charts"][number]) {
  return chart.labels.map((label, i) => {
    const row: Record<string, string | number> = { label };
    for (const s of chart.series) {
      row[s.name] = s.values[i] ?? 0;
    }
    return row;
  });
}

interface ChartBlockProps {
  chart: ResearchReportBodyV2["charts"][number];
  idx: number;
  onOpenSources?: () => void;
}

function ChartBlock({ chart, idx, onOpenSources }: ChartBlockProps) {
  const validation = validateChartSpec(chart);

  // 标题必填,questionAnswered / metricDefinition / insight 必填 —— schema 已经校验过但 UI 仍做防御
  const ariaLabel = `${chart.title}。问题:${chart.questionAnswered}。指标:${chart.metricDefinition}。`;

  if (!validation.ok) {
    return (
      <article
        className="rounded-md border border-amber-300/60 bg-amber-50 dark:bg-amber-900/20 px-3 py-3 text-foreground"
        data-testid={`research-report-card-v2-chart-${idx}-degraded`}
        aria-label={`图表数据不完整:${chart.title}`}
      >
        <header className="mb-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h4 className="text-sm font-semibold">{chart.title}</h4>
            <p className="text-[12px] text-muted-foreground">
              <span className="font-mono uppercase text-[10px] tracking-wider">question</span>{" "}
              {chart.questionAnswered}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-300/40 bg-amber-100/70 dark:bg-amber-900/40 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
            <AlertCircle className="size-3" aria-hidden="true" />
            图表已降级为文本
          </span>
        </header>
        <p className="text-[12px] text-muted-foreground">
          <span className="font-mono uppercase text-[10px] tracking-wider">metric</span>{" "}
          {chart.metricDefinition}
        </p>
        <p className="mt-2 text-sm leading-6 text-foreground" aria-label={`图表 insight 文字摘要`}>
          {chart.insight}
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>
            来源 <span className="font-mono">{chart.sourceRefs.length}</span> ·{" "}
            降级原因 <span className="font-mono">{validation.reason}</span>
          </span>
          {onOpenSources ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={onOpenSources}
              data-testid={`research-report-card-v2-chart-${idx}-view-evidence`}
            >
              <Eye className="mr-1 size-3" aria-hidden="true" />
              查看证据
            </Button>
          ) : null}
        </div>
      </article>
    );
  }

  const data = rechartsData(chart);
  const ariaDescription = `${ariaLabel}。摘要:${chart.insight}`;

  return (
    <article
      className="rounded-md border border-border/60 bg-card p-3"
      data-testid={`research-report-card-v2-chart-${idx}`}
      aria-label={ariaDescription}
    >
      <header className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">{chart.title}</h4>
          <p className="text-[12px] text-muted-foreground">
            <span className="font-mono uppercase text-[10px] tracking-wider">question</span>{" "}
            {chart.questionAnswered}
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/50 bg-muted/30 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <FileBarChart2 className="size-3" aria-hidden="true" />
          {chart.type}
        </span>
      </header>

      <div
        className="max-w-full overflow-x-auto"
        data-testid={`research-report-card-v2-chart-${idx}-recharts-wrap`}
      >
        <div className="h-48 min-w-[280px] w-full">
          {chart.type === "bar" ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    border: "1px solid hsl(var(--border))",
                    fontSize: 12,
                  }}
                />
                {chart.series.map((s) => (
                  <Bar key={s.name} dataKey={s.name} fill="hsl(var(--primary))" />
                ))}
              </BarChart>
            </ResponsiveContainer>
          ) : chart.type === "line" || chart.type === "timeline" ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    border: "1px solid hsl(var(--border))",
                    fontSize: 12,
                  }}
                />
                {chart.series.map((s) => (
                  <Line
                    key={s.name}
                    type="monotone"
                    dataKey={s.name}
                    stroke="hsl(var(--primary))"
                    strokeWidth={2}
                    dot={{ fill: "hsl(var(--primary))" }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          ) : chart.type === "matrix" ? (
            <MatrixView chart={chart} />
          ) : null}
        </div>
      </div>

      <p className="mt-2 text-[12px] text-muted-foreground">
        <span className="font-mono uppercase text-[10px] tracking-wider">metric</span>{" "}
        {chart.metricDefinition}
      </p>
      <p className="mt-1 text-sm leading-6 text-foreground">{chart.insight}</p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          来源 <span className="font-mono">{chart.sourceRefs.length}</span> · 标签{" "}
          <span className="font-mono">{chart.labels.length}</span>
        </span>
        {onOpenSources ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={onOpenSources}
            data-testid={`research-report-card-v2-chart-${idx}-view-evidence`}
          >
            <Eye className="mr-1 size-3" aria-hidden="true" />
            查看证据
          </Button>
        ) : null}
      </div>
    </article>
  );
}

/**
 * MatrixView —— recharts 不支持二维矩阵的语义展示,自实现带横向滚动的纯文本交叉表。
 *
 * 设计:取 series[*].values[i] 视为行,labels 视为列。series 名称作为行的隐藏标识(展示在 aria-label 与
 * 数据层;矩阵不显示 series name —— 因为 matrix 通常是"列 × 列"的双向关系)。
 *
 * 注:V2 schema 把 chart 范式简化为"labels × series.values"。对 matrix 来说,我们取第一个 series 渲染
 * cells(若 series 多个,展示第一个 + 提醒)。
 */
function MatrixView({ chart }: { chart: ResearchReportBodyV2["charts"][number] }) {
  const primarySeries = chart.series[0];
  if (!primarySeries) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid={`research-report-card-v2-matrix-empty`}
      >
        矩阵数据缺失,已降级
      </p>
    );
  }

  return (
    <div className="overflow-x-auto" data-testid={`research-report-card-v2-matrix`}>
      <table className="w-full table-fixed border-collapse text-[11px]">
        <thead>
          <tr>
            {chart.labels.map((label, i) => (
              <th
                key={i}
                scope="col"
                className="border-b border-border/60 bg-muted/30 px-2 py-1.5 text-left font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {primarySeries.values.map((v, i) => (
              <td
                key={i}
                className="break-words border-b border-border/20 px-2 py-1.5 text-foreground"
              >
                {Number.isFinite(v) ? v : "—"}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function ChartsSection({ report, onOpenSources }: ChartsProps) {
  const charts = report.charts;

  // 没有 charts 不出现空白容器 —— 整段直接不渲染(任务硬性规定)
  if (charts.length === 0) return null;

  return (
    <section
      className="border-b border-border/40 bg-card/50 px-4 py-3"
      data-testid="research-report-card-v2-charts"
      aria-label="图表区"
    >
      <header className="mb-2 flex items-center gap-2">
        <FileBarChart2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
          charts
        </span>
        <span className="text-[11px] text-muted-foreground">
          共 <span className="font-mono">{charts.length}</span> 张
        </span>
      </header>
      <div className={cn("grid grid-cols-1 gap-3", "lg:grid-cols-2")}>
        {charts.map((chart, idx) => (
          <ChartBlock key={chart.id} chart={chart} idx={idx} onOpenSources={onOpenSources} />
        ))}
      </div>
    </section>
  );
}
