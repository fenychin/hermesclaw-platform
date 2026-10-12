/**
 * ResearchReportCardV2 / CollapsibleSections
 *
 * 段 7 —— Collapsible Sections(列表)
 *
 * 任务清单硬性规定:
 *  - 默认展开 `defaultExpanded === true` 的章节;全部 false 时仅展开第一节
 *  - 折叠状态在组件内管理(local state,不解到父)
 *  - 展开后**只用现有 MarkdownRenderer**渲染 `bodyMarkdown`
 *  - MarkdownErrorBoundary 已内嵌在 markdown-renderer.tsx,单节 Markdown 异常不影响整卡
 *  - **不**新增第二套 parser
 *  - **不**修改 user message 的 plain text 渲染规则
 *
 * data-testid:
 *  - research-report-card-v2-sections
 *  - research-report-card-v2-section-{idx}
 *  - ... -header / -toggle / -body
 */

"use client";

import { useState, useCallback, useMemo } from "react";
import { ChevronDown, ChevronRight, BookOpen } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

export interface CollapsibleSectionsProps {
  report: ResearchReportBodyV2;
  /** debug / 当 defaultExpanded 全部 false 时使用 */
  onOpenSources?: () => void;
}

/**
 * 计算初始 default-open 集合 —— 不在 state 初始化里读 props(避免 SSR 不一致)
 */
function computeInitiallyOpen(sections: ResearchReportBodyV2["sections"]): Set<number> {
  const initiallyOpen = new Set<number>();
  let anyDefaultTrue = false;
  sections.forEach((sec, idx) => {
    if (sec.defaultExpanded) {
      initiallyOpen.add(idx);
      anyDefaultTrue = true;
    }
  });
  if (!anyDefaultTrue && sections.length > 0) {
    // 任务要求:全部 false 时仅展开第一节
    initiallyOpen.add(0);
  }
  return initiallyOpen;
}

export function CollapsibleSections({
  report,
  onOpenSources,
}: CollapsibleSectionsProps) {
  const sections = report.sections;
  const [openSet, setOpenSet] = useState<Set<number>>(() => computeInitiallyOpen(sections));

  const toggle = useCallback((idx: number) => {
    setOpenSet((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        next.delete(idx);
      } else {
        next.add(idx);
      }
      return next;
    });
  }, []);

  const list = useMemo(
    () => sections.map((sec, idx) => ({ sec, idx })),
    [sections],
  );

  if (sections.length === 0) return null;

  return (
    <section
      className="border-b border-border/40 bg-card px-4 py-3"
      data-testid="research-report-card-v2-sections"
      aria-label="正文章节"
    >
      <header className="mb-2 flex items-center gap-2">
        <BookOpen className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
          sections
        </span>
        <span className="text-[11px] text-muted-foreground">
          共 <span className="font-mono">{sections.length}</span> 节 ·{" "}
          展开 <span className="font-mono">{openSet.size}</span>
        </span>
      </header>

      <div className="flex flex-col gap-2">
        {list.map(({ sec, idx }) => {
          const isOpen = openSet.has(idx);
          const takeawaysCount = sec.takeaways.length;
          return (
            <article
              key={sec.id}
              className="rounded-md border border-border/60 bg-card"
              data-testid={`research-report-card-v2-section-${idx}`}
            >
              <header className="border-b border-border/40">
                <button
                  type="button"
                  onClick={() => toggle(idx)}
                  className="flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/30"
                  aria-expanded={isOpen}
                  aria-controls={`research-report-card-v2-section-${idx}-body`}
                  data-testid={`research-report-card-v2-section-${idx}-toggle`}
                >
                  <div className="min-w-0 flex-1">
                    <h4 className="text-sm font-medium leading-snug">{sec.heading}</h4>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{sec.purpose}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge
                      variant="outline"
                      className="font-mono text-[10px] uppercase"
                    >
                      takeaways · {takeawaysCount}
                    </Badge>
                    {isOpen ? (
                      <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                    )}
                  </div>
                </button>
              </header>

              {isOpen ? (
                <div
                  className={cn("px-4 py-3", "text-sm leading-6 text-foreground")}
                  id={`research-report-card-v2-section-${idx}-body`}
                  data-testid={`research-report-card-v2-section-${idx}-body`}
                >
                  {sec.takeaways.length > 0 ? (
                    <ul
                      className="mb-3 list-disc space-y-1 pl-5 text-[13px] text-foreground"
                      aria-label={`本节要点 ${takeawaysCount} 项`}
                      data-testid={`research-report-card-v2-section-${idx}-takeaways`}
                    >
                      {sec.takeaways.map((t, tIdx) => (
                        <li key={tIdx}>{t}</li>
                      ))}
                    </ul>
                  ) : null}

                  {/** MarkdownErrorBoundary 已经内嵌在 MarkdownRenderer 中,单节异常不影响整卡 */}
                  <MarkdownRenderer content={sec.bodyMarkdown} />

                  <footer className="mt-3 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>
                      证据 <span className="font-mono">{sec.evidenceRefs.length}</span>
                    </span>
                    {onOpenSources && sec.evidenceRefs.length > 0 ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={onOpenSources}
                        data-testid={`research-report-card-v2-section-${idx}-view-evidence`}
                      >
                        查看证据
                      </Button>
                    ) : null}
                  </footer>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
