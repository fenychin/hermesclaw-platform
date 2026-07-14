"use client";

/**
 * ResearchReportCardV2Placeholder —— V2 研究报告占位卡片（PR-1）
 *
 * 任务约束：
 * - 不实现 V2 完整 UI（findings / sections / charts / recommendations）
 * - 仅展示任务规定的 5 个字段：title / schemaVersion / directAnswer / quality.status / traceId
 * - 不将 V2 JSON 原样裸露给普通用户
 * - 开发模式下受控显示 schemaVersion / 摘要数据（供调试与单元测试断言）
 *
 * 渲染层职责清晰：
 * - 安全：通过 zod 验证的对象才能传入（parseResearchReportV2 → ok:true）
 * - 失败绝不在此组件内 catch —— 上层 conversation-area 走 V2DegradedNotice + 审计
 *
 * data-testid：
 * - research-report-card-v2-placeholder（基础）
 * - research-report-card-v2-title / -schemaVersion / -directAnswer / -quality / -trace-id
 *   （每个字段单独 testid，方便路由分发测试断言）
 */

import { type ResearchReportBodyV2 } from "@hermesclaw/event-contracts"

export interface ResearchReportCardV2PlaceholderProps {
  report: ResearchReportBodyV2
  traceId?: string | null
}

export function ResearchReportCardV2Placeholder({
  report,
  traceId,
}: ResearchReportCardV2PlaceholderProps) {
  const resolvedTraceId = traceId ?? report.traceId ?? ""
  const isDev = process.env.NODE_ENV !== "production"
  const qualityStatus = report.quality?.status ?? "pending"

  return (
    <div
      className="my-3 rounded-xl border border-border bg-card overflow-hidden"
      data-testid="research-report-card-v2-placeholder"
    >
      {/* 头部：标题 + schema version */}
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border bg-accent/30">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            <span
              className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground px-1.5 py-0.5 rounded border border-border/60"
              data-testid="research-report-card-v2-schemaVersion"
            >
              {report.schemaVersion}
            </span>
            <span
              className="text-[10px] font-mono uppercase tracking-wider text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded border border-amber-300/50 bg-amber-50 dark:bg-amber-900/20"
              data-testid="research-report-card-v2-quality"
            >
              quality: {qualityStatus}
            </span>
          </div>
          <h3
            className="text-sm font-semibold text-foreground leading-snug"
            data-testid="research-report-card-v2-title"
          >
            {report.title}
          </h3>
        </div>
      </div>

      {/* 直接答案 */}
      <div className="px-4 py-3 border-b border-border/50">
        <p
          className="text-sm leading-relaxed text-foreground whitespace-pre-wrap"
          data-testid="research-report-card-v2-directAnswer"
        >
          {report.directAnswer}
        </p>
      </div>

      {/* 调试区（仅 dev）—— 受控 inspect,不裸露全量 JSON */}
      {isDev && (
        <div className="px-4 py-2 border-b border-border/50 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-3">
            <span data-testid="research-report-card-v2-findingCount">
              findings: {report.keyFindings.length}
            </span>
            <span>sections: {report.sections.length}</span>
            <span>sources: {report.sources.length}</span>
            {report.charts.length > 0 && <span>charts: {report.charts.length}</span>}
            {report.comparisons.length > 0 && (
              <span>comparisons: {report.comparisons.length}</span>
            )}
          </div>
        </div>
      )}

      {/* traceId 区（hover 风格，纯文本明文不遮罩） */}
      <div className="px-4 py-2 text-[11px] text-muted-foreground/80 flex items-center gap-2">
        <span className="uppercase tracking-wider">trace</span>
        <span
          className="font-mono break-all"
          data-testid="research-report-card-v2-trace-id"
        >
          {resolvedTraceId || "(none)"}
        </span>
      </div>
    </div>
  )
}

export default ResearchReportCardV2Placeholder
