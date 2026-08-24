/**
 * ResearchReportCardV2 / Header
 *
 * 段 1 —— 报告头部信息。
 * 包含:
 *  - title
 *  - schemaVersion
 *  - generatedAt
 *  - quality.score + quality.status(色板仅辅助,**必须有文字**)
 *  - reportRevision(Report 自身 metadata,优先;trace 上不暴露)
 *  - traceId(来自 V2 body schemaVersion 内嵌 + trace 优先)
 *
 * 设计:
 *  - 顶部附加链接到 Sources / Governance drawer(由父组件控制打开状态)
 *  - 不引入写操作(只读)
 *
 * data-testid:
 *  - research-report-card-v2-header
 *  - research-report-card-v2-title
 *  - research-report-card-v2-schema-version
 *  - research-report-card-v2-generated-at
 *  - research-report-card-v2-quality-score
 *  - research-report-card-v2-report-revision
 */

"use client";

import {
  ShieldCheck,
  AlertTriangle,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  ResearchReportBodyV2,
  ResearchReportV2Metadata,
} from "@orrix/agent-os/event-contracts";
import type { ExistingExecutionTrace } from "@/types/research-report-v2-ui";
import { safeTraceField } from "@/types/research-report-v2-ui";

export interface HeaderProps {
  report: ResearchReportBodyV2;
  trace?: ExistingExecutionTrace;
  metadata?: ResearchReportV2Metadata;
  presentationStatus?: "ready" | "degraded";
  onOpenSources?: () => void;
  onOpenGovernance?: () => void;
}

const QUALITY_STATUS_VARIANT: Record<
  ResearchReportBodyV2["quality"]["status"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  passed: "default",
  pending: "secondary",
  "needs-rewrite": "outline",
  "needs-review": "outline",
  degraded: "destructive",
};

const QUALITY_STATUS_LABEL: Record<ResearchReportBodyV2["quality"]["status"], string> = {
  pending: "待评估",
  passed: "通过",
  "needs-rewrite": "需重写",
  "needs-review": "需复核",
  degraded: "降级",
};

/** 把 ISO 时间字符串格式化为 YYYY-MM-DD HH:mm 视图（不依赖 toLocaleString，CI 友好） */
function formatGeneratedAt(value: string): string {
  if (!value || value.length < 10) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export function Header({
  report,
  trace,
  metadata,
  presentationStatus,
  onOpenSources,
  onOpenGovernance,
}: HeaderProps) {
  const quality = report.quality;
  const traceId = safeTraceField(trace?.traceId ?? report.traceId ?? null);
  const isDegraded = presentationStatus === "degraded";
  // reportRevision 优先来自 metadata(PR-1 V2 schema 把报告 metadata 与 body 拆分)
  const reportRevisionLabel =
    metadata?.reportRevision ?? "未提供";

  return (
    <header
      className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
      data-testid="research-report-card-v2-header"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className="font-mono text-[10px] uppercase"
            data-testid="research-report-card-v2-schema-version"
            aria-label={`Schema version ${report.schemaVersion}`}
          >
            {report.schemaVersion}
          </Badge>
          <Badge
            variant={QUALITY_STATUS_VARIANT[quality.status]}
            className="font-mono text-[10px] uppercase"
            aria-label={`Quality status ${QUALITY_STATUS_LABEL[quality.status]}`}
            data-testid="research-report-card-v2-quality-status"
          >
            {quality.status === "passed" || quality.status === "degraded" ? (
              <ShieldCheck className="mr-1 size-3" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mr-1 size-3" aria-hidden="true" />
            )}
            {QUALITY_STATUS_LABEL[quality.status]}
          </Badge>
          {isDegraded ? (
            <Badge variant="destructive" data-testid="research-report-card-v2-degraded-banner">
              渲染降级
            </Badge>
          ) : null}
        </div>
        <h3
          className="mt-1 text-base font-semibold leading-snug text-foreground"
          data-testid="research-report-card-v2-title"
        >
          {report.title}
        </h3>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <span>
            <span className="uppercase tracking-wider">generated</span>{" "}
            <time
              dateTime={report.generatedAt}
              className="font-mono"
              data-testid="research-report-card-v2-generated-at"
            >
              {formatGeneratedAt(report.generatedAt)}
            </time>
          </span>
          <span>
            <span className="uppercase tracking-wider">quality</span>{" "}
            <span
              className="font-mono"
              data-testid="research-report-card-v2-quality-score"
            >
              {(quality.score * 100).toFixed(0)}%
            </span>
          </span>
          {reportRevisionLabel !== "未提供" ? (
            <span data-testid="research-report-card-v2-report-revision">
              <span className="uppercase tracking-wider">rev</span>{" "}
              <span className="font-mono">{reportRevisionLabel}</span>
            </span>
          ) : (
            <span data-testid="research-report-card-v2-report-revision" className="italic text-muted-foreground/70">
              <span className="uppercase tracking-wider">rev</span>{" "}
              <span className="font-mono">未提供</span>
            </span>
          )}
          <span>
            <span className="uppercase tracking-wider">trace</span>{" "}
            <span className="font-mono break-all" title={traceId}>
              {traceId}
            </span>
          </span>
        </div>
      </div>
      <div
        className={cn(
          "flex shrink-0 flex-wrap gap-2",
          isDegraded ? "sm:flex-col" : "sm:flex-row",
        )}
      >
        {onOpenSources ? (
          <Button
            size="sm"
            variant="outline"
            onClick={onOpenSources}
            data-testid="research-report-card-v2-open-sources"
          >
            查看证据
          </Button>
        ) : null}
        {onOpenGovernance ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={onOpenGovernance}
            data-testid="research-report-card-v2-open-governance"
          >
            查看治理
          </Button>
        ) : null}
      </div>
    </header>
  );
}
