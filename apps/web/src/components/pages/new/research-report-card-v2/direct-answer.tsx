/**
 * ResearchReportCardV2 / DirectAnswer
 *
 * 段 2 —— 首屏答案卡片（页面第一个内容区域）。
 *
 * 包含:
 *  - directAnswer(必填)
 *  - scope(必填)
 *  - overall confidence(必填 high/medium/low)
 *  - limitations count(number)
 *  - "查看证据"按钮(打开 Sources drawer)
 *
 * 设计原则:
 *  - 文字 + 文案强提示,**绝不**仅靠颜色表达 confidence
 *  - 移动端保持正文最长行宽
 *  - 没有"巨幅 banner / 不可验证装饰"
 *
 * data-testid:
 *  - research-report-card-v2-direct-answer
 *  - research-report-card-v2-direct-answer-body
 *  - research-report-card-v2-scope
 *  - research-report-card-v2-confidence
 *  - research-report-card-v2-limitations-count
 */

"use client";

import { FileText, Eye, Sparkles, AlertTriangle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

export interface DirectAnswerProps {
  report: ResearchReportBodyV2;
  onOpenSources?: () => void;
}

const CONFIDENCE_LABEL: Record<ResearchReportBodyV2["confidence"], string> = {
  high: "高置信",
  medium: "中置信",
  low: "低置信",
};

/**
 * 三档 confidence 视觉处理 —— 文字标签 + icon 共表达,色彩仅辅助。
 * 不依赖颜色单独传达 confidence。
 */
function ConfidenceBadge({
  level,
}: {
  level: ResearchReportBodyV2["confidence"];
}) {
  const Icon =
    level === "high" ? Sparkles : level === "medium" ? Eye : AlertTriangle;
  const variant =
    level === "high"
      ? "default"
      : level === "medium"
        ? "secondary"
        : "outline";

  return (
    <Badge
      variant={variant}
      aria-label={`Overall confidence: ${CONFIDENCE_LABEL[level]}`}
      data-testid="research-report-card-v2-confidence"
      className="gap-1"
    >
      <Icon className="size-3" aria-hidden="true" />
      {CONFIDENCE_LABEL[level]}
    </Badge>
  );
}

export function DirectAnswer({ report, onOpenSources }: DirectAnswerProps) {
  const limitationsCount = report.limitations.length;

  return (
    <section
      className="border-b border-border/60 bg-card px-4 py-4"
      data-testid="research-report-card-v2-direct-answer"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground">
            <FileText className="size-3" aria-hidden="true" />
            直接结论
          </span>
          <ConfidenceBadge level={report.confidence} />
        </div>
        <span className="text-[11px] text-muted-foreground">
          共 {report.keyFindings.length} 项发现 · {report.sources.length} 个来源
        </span>
      </header>

      <p
        className="mt-2 whitespace-pre-wrap text-sm leading-7 text-foreground"
        data-testid="research-report-card-v2-direct-answer-body"
      >
        {report.directAnswer}
      </p>

      <div
        className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground"
        data-testid="research-report-card-v2-scope"
      >
        <span className="uppercase tracking-wider">scope</span>
        <span className="text-foreground/80">{report.scope}</span>
      </div>

      <footer className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span
          className="text-[11px] text-muted-foreground"
          data-testid="research-report-card-v2-limitations-count"
          aria-label={
            limitationsCount === 0
              ? "无显式限制"
              : `存在 ${limitationsCount} 项限制`
          }
        >
          <AlertTriangle className="mr-1 inline size-3 align-text-bottom" aria-hidden="true" />
          局限 <span className="font-mono">{limitationsCount}</span> 项
        </span>
        {onOpenSources ? (
          <Button
            size="sm"
            variant="ghost"
            className={cn(
              "text-xs",
              limitationsCount === 0 && "text-muted-foreground",
            )}
            onClick={onOpenSources}
            data-testid="research-report-card-v2-direct-answer-open-sources"
            aria-label="查看证据来源"
          >
            <Eye className="mr-1 size-3" aria-hidden="true" />
            查看证据
          </Button>
        ) : null}
      </footer>
    </section>
  );
}
