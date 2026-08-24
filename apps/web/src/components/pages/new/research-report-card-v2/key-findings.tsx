/**
 * ResearchReportCardV2 / KeyFindings
 *
 * 段 4 —— Key Findings(每项 finding 渲染为语义卡片)
 *
 * 任务清单硬性规定:
 *  - 类型标签(fact / inference / recommendation / limitation)**绝不**仅靠颜色表达
 *  - 显示 claim / implication / confidence / evidence count / "查看证据"
 *  - 中文标签 + 英文名枚举
 *
 * 视觉规则:
 *  - fact:中性/信息色
 *  - inference:明确"基于证据推断"
 *  - recommendation:显示 P0/P1/P2(如适用 — 若 finding 提了)
 *  - limitation:警告色
 *
 * data-testid:
 *  - research-report-card-v2-findings
 *  - research-report-card-v2-finding-{idx}
 *  - 内部每 finding:kind / claim / implication / confidence / evidence-count
 */

"use client";

import {
  Lightbulb,
  Sparkles,
  Layers,
  AlertTriangle,
  Eye,
  ThumbsUp,
  ThumbsDown,
  Minus,
} from "lucide-react";

import {
  Card,
  CardHeader,
  CardContent,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import { Button as UIButton } from "@/components/ui/button";

const FINDING_KIND_LABEL: Record<
  ResearchReportBodyV2["keyFindings"][number]["kind"],
  { zh: string; en: string; icon: React.ReactNode; tone: string; note: string }
> = {
  fact: {
    zh: "事实",
    en: "fact",
    icon: <Lightbulb className="size-3.5" aria-hidden="true" />,
    tone: "bg-sky-100 text-sky-700 border-sky-300 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-700",
    note: "陈述客观事实",
  },
  inference: {
    zh: "推断",
    en: "inference",
    icon: <Sparkles className="size-3.5" aria-hidden="true" />,
    tone: "bg-violet-100 text-violet-700 border-violet-300 dark:bg-violet-900/30 dark:text-violet-300 dark:border-violet-700",
    note: "基于证据推断",
  },
  recommendation: {
    zh: "建议",
    en: "recommendation",
    icon: <Layers className="size-3.5" aria-hidden="true" />,
    tone: "bg-emerald-100 text-emerald-700 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700",
    note: "供后续执行参考",
  },
  limitation: {
    zh: "局限",
    en: "limitation",
    icon: <AlertTriangle className="size-3.5" aria-hidden="true" />,
    tone: "bg-amber-100 text-amber-700 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
    note: "结论范围限制",
  },
};

const CONFIDENCE_LABEL: Record<
  ResearchReportBodyV2["keyFindings"][number]["confidence"],
  string
> = {
  high: "高",
  medium: "中",
  low: "低",
};

function ConfidenceIcon({ level }: { level: "high" | "medium" | "low" }) {
  if (level === "high") return <ThumbsUp className="size-3" aria-hidden="true" />;
  if (level === "low") return <ThumbsDown className="size-3" aria-hidden="true" />;
  return <Minus className="size-3" aria-hidden="true" />;
}

export interface KeyFindingsProps {
  report: ResearchReportBodyV2;
  onOpenSources?: () => void;
}

export function KeyFindings({ report, onOpenSources }: KeyFindingsProps) {
  const findings = report.keyFindings;

  if (findings.length === 0) {
    return null;
  }

  return (
    <section
      className="border-b border-border/40 bg-card px-4 py-3"
      data-testid="research-report-card-v2-findings"
      aria-label="关键发现"
    >
      <header className="mb-2 flex items-center gap-2">
        <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
          key findings
        </span>
        <span className="text-[11px] text-muted-foreground">
          共 <span className="font-mono">{findings.length}</span> 项
        </span>
      </header>

      <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {findings.map((finding, idx) => {
          const meta = FINDING_KIND_LABEL[finding.kind];
          const confidenceMeta = CONFIDENCE_LABEL[finding.confidence];
          return (
            <li
              key={finding.id}
              className="list-none"
              data-testid={`research-report-card-v2-finding-${idx}`}
            >
              <Card size="sm">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium",
                        meta.tone,
                      )}
                      aria-label={`Finding 类型 ${meta.zh}`}
                      data-testid={`research-report-card-v2-finding-${idx}-kind`}
                    >
                      {meta.icon}
                      <span>{meta.zh}</span>
                      <span className="font-mono text-[10px] opacity-70">
                        {meta.en}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-border/50 bg-muted/30 px-2 py-0.5 text-[11px] font-mono text-muted-foreground">
                      <ConfidenceIcon level={finding.confidence} />
                      confidence · {confidenceMeta}
                    </span>
                  </div>
                </CardHeader>
                <CardContent>
                  <p
                    className="text-sm leading-6 text-foreground"
                    data-testid={`research-report-card-v2-finding-${idx}-claim`}
                  >
                    {finding.claim}
                  </p>
                  <p
                    className="mt-1 text-[12px] leading-5 text-muted-foreground"
                    data-testid={`research-report-card-v2-finding-${idx}-implication`}
                  >
                    <span className="font-mono uppercase text-[10px] tracking-wider">
                      implication
                    </span>{" "}
                    {finding.implication}
                  </p>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span
                      data-testid={`research-report-card-v2-finding-${idx}-evidence-count`}
                      aria-label={
                        finding.evidenceRefs.length === 0
                          ? "无证据引用"
                          : `有 ${finding.evidenceRefs.length} 项证据引用`
                      }
                    >
                      <Eye className="mr-1 inline size-3" aria-hidden="true" />
                      证据 <span className="font-mono">{finding.evidenceRefs.length}</span>
                    </span>
                    {onOpenSources ? (
                      <UIButton
                        size="xs"
                        variant="ghost"
                        onClick={onOpenSources}
                        data-testid={`research-report-card-v2-finding-${idx}-view-evidence`}
                      >
                        查看证据
                      </UIButton>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
