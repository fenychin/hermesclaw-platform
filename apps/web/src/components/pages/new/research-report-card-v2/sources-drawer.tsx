/**
 * ResearchReportCardV2 / SourcesDrawer
 *
 * 段 10 —— Sources / Evidence Drawer
 *
 * 任务硬性规定:
 *  - 仅展示
 *  - 显示 source.title / publisher / url / publishedAt / credibility / 关联 evidenceId/sourceId
 *  - 必须包含外链接(只读)且仅允许 http/https(POPUP 安全)
 *  - 关联到 finding/section/chart 的 evidence 出现频次
 *
 * data-testid:
 *  - research-report-card-v2-sources-drawer
 *  - -source-{idx}
 *  - -source-{idx}-ref-count
 */

"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Link2, BookOpen } from "lucide-react";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { SafeExternalLink } from "@/components/common/external-link-guard";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import { safeTraceField } from "@/types/research-report-v2-ui";

export interface SourcesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: ResearchReportBodyV2;
  /** 来源 url 必须为安全外链(直接 `<a target="_blank">` 即可,UI 仅展示) */
}

/**
 * 统计每个 sourceId 在 report 内 evidenceRefs 中被引用次数。
 */
function buildRefCount(
  report: ResearchReportBodyV2,
): Record<string, number> {
  const counts: Record<string, number> = {};

  // findings
  for (const f of report.keyFindings) {
    for (const ref of f.evidenceRefs) {
      counts[ref.sourceId] = (counts[ref.sourceId] ?? 0) + 1;
    }
  }
  // comparisons
  for (const c of report.comparisons) {
    for (const ref of c.evidenceRefs) {
      counts[ref.sourceId] = (counts[ref.sourceId] ?? 0) + 1;
    }
  }
  // charts
  for (const ch of report.charts) {
    for (const ref of ch.sourceRefs) {
      counts[ref.sourceId] = (counts[ref.sourceId] ?? 0) + 1;
    }
  }
  // recommendations
  for (const r of report.recommendations) {
    for (const ref of r.evidenceRefs) {
      counts[ref.sourceId] = (counts[ref.sourceId] ?? 0) + 1;
    }
  }
  // sections
  for (const s of report.sections) {
    for (const ref of s.evidenceRefs) {
      counts[ref.sourceId] = (counts[ref.sourceId] ?? 0) + 1;
    }
  }
  return counts;
}

function credibilityLabel(credibility: number): string {
  // 0-1 数字 → 文字标签,避免读条不可达
  if (credibility >= 0.8) return "高";
  if (credibility >= 0.5) return "中";
  return "低";
}

export function SourcesDrawer({
  open,
  onOpenChange,
  report,
}: SourcesDrawerProps) {
  const refCounts = useMemo(() => buildRefCount(report), [report]);
  const [filter, setFilter] = useState("");
  const loweredFilter = filter.trim().toLowerCase();

  // 防御性:即便 schema 已校验,UI 也过滤掉空 title / url 的 source
  const visibleSources = useMemo(
    () => {
      return report.sources.filter((s) => {
        if (!s.title || !s.url) return false;
        if (!loweredFilter) return true;
        return (
          s.title.toLowerCase().includes(loweredFilter) ||
          (s.publisher ?? "").toLowerCase().includes(loweredFilter) ||
          s.sourceId.toLowerCase().includes(loweredFilter)
        );
      });
    },
    [report.sources, loweredFilter],
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 sm:max-w-md"
        data-testid="research-report-card-v2-sources-drawer"
      >
        <SheetHeader>
          <SheetTitle>
            <BookOpen className="mr-2 inline size-4 text-muted-foreground" aria-hidden="true" />
            来源 · Evidence
          </SheetTitle>
          <SheetDescription>
            共 <span className="font-mono">{report.sources.length}</span> 个来源 ·{" "}
            {Object.keys(refCounts).length} 个被引用
          </SheetDescription>
        </SheetHeader>

        <div className="px-4 pb-2">
          <Input
            placeholder="按标题 / publisher / sourceId 过滤"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            data-testid="research-report-card-v2-sources-drawer-filter"
            aria-label="过滤来源"
          />
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-6">
          {visibleSources.length === 0 ? (
            <p
              className="text-[12px] text-muted-foreground"
              data-testid="research-report-card-v2-sources-drawer-empty"
            >
              {filter ? `没有匹配 "${filter}" 的来源` : "本报告未提供来源"}
            </p>
          ) : (
            visibleSources.map((source, idx) => {
              const refCount = refCounts[source.sourceId] ?? 0;
              return (
                <article
                  key={source.sourceId}
                  className="rounded-md border border-border/60 bg-card p-3"
                  data-testid={`research-report-card-v2-sources-drawer-source-${idx}`}
                >
                  <header className="mb-1 flex flex-wrap items-start justify-between gap-2">
                    <h4 className="text-sm font-medium leading-snug">{source.title}</h4>
                    <Badge
                      variant={
                        credibilityLabel(source.credibility) === "高"
                          ? "default"
                          : credibilityLabel(source.credibility) === "中"
                            ? "secondary"
                            : "outline"
                      }
                      className="font-mono text-[10px] uppercase"
                      aria-label={`可信度 ${credibilityLabel(source.credibility)} · ${(source.credibility * 100).toFixed(0)}%`}
                    >
                      信用 {credibilityLabel(source.credibility)} ·{" "}
                      {(source.credibility * 100).toFixed(0)}%
                    </Badge>
                  </header>
                  <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-1 text-[11px]">
                    <dt className="font-mono uppercase text-[10px] text-muted-foreground">
                      id
                    </dt>
                    <dd className="font-mono">{source.sourceId}</dd>
                    {source.publisher ? (
                      <>
                        <dt className="font-mono uppercase text-[10px] text-muted-foreground">
                          publisher
                        </dt>
                        <dd>{source.publisher}</dd>
                      </>
                    ) : null}
                    {source.publishedAt ? (
                      <>
                        <dt className="font-mono uppercase text-[10px] text-muted-foreground">
                          published at
                        </dt>
                        <dd className="font-mono">{source.publishedAt}</dd>
                      </>
                    ) : null}
                  </dl>
                  <SafeExternalLink
                    url={source.url}
                    className={cn(
                      "mt-2 inline-flex items-center gap-1 break-all text-[12px] text-primary underline-offset-4 hover:underline",
                    )}
                    data-testid={`research-report-card-v2-sources-drawer-source-${idx}-link`}
                  >
                    <Link2 className="size-3" aria-hidden="true" />
                    {source.url}
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </SafeExternalLink>
                  {refCount > 0 ? (
                    <footer
                      className="mt-2 text-[11px] text-muted-foreground"
                      data-testid={`research-report-card-v2-sources-drawer-source-${idx}-ref-count`}
                      aria-label={`当前来源被引用 ${refCount} 次`}
                    >
                      被引用 <span className="font-mono">{refCount}</span> 次(在 findings / charts / recommendations 等)
                    </footer>
                  ) : null}
                </article>
              );
            })
          )}
        </div>

        <footer className="border-t border-border/40 px-4 py-2 text-[11px] text-muted-foreground">
          <span aria-label="执行信息">
            taskId <span className="font-mono">{safeTraceField(null)}</span> · workflowRunId{" "}
            <span className="font-mono">{safeTraceField(null)}</span>
          </span>
        </footer>
      </SheetContent>
    </Sheet>
  );
}
