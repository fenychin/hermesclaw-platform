/**
 * ResearchReportCardV2 / Recommendations + Limitations
 *
 * 段 8 + 段 9 ——
 * - Recommendations:priority(P0/P1/P2)+ action / rationale / expectedImpact / prerequisite / confidence / evidence count
 * - Limitations:夹在 Recommendations 与 Sources 之间显式展示(**不**藏在折叠抽屉)
 *
 * 任务硬性规定:
 *  - 不实现"立即执行"/"发送"/"导出到连接器"按钮
 *  - 任何 actionable 按钮只打开只读 drawer,**绝不**直连 connector
 *  - 未来如果需要 actionable → Hermes Proposal → ApprovalCheckpoint → OpenClaw
 *
 * data-testid:
 *  - research-report-card-v2-recommendations
 *  - research-report-card-v2-recommendation-{idx}
 *  - -limitations (夹在本段内,显式锚点)
 *  - research-report-card-v2-limitation-{idx}
 */

"use client";

import {
  CircleAlert,
  Lightbulb,
  ThumbsUp,
  ThumbsDown,
  Minus,
  Target,
  ListChecks,
  ArrowRight,
  Lock,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardHeader,
  CardContent,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

const PRIORITY_VARIANT: Record<
  ResearchReportBodyV2["recommendations"][number]["priority"],
  "destructive" | "outline" | "secondary"
> = {
  P0: "destructive",
  P1: "outline",
  P2: "secondary",
};

const CONFIDENCE_LABEL: Record<
  ResearchReportBodyV2["recommendations"][number]["confidence"],
  string
> = {
  high: "高",
  medium: "中",
  low: "低",
};

const PRIORITY_LABEL: Record<
  ResearchReportBodyV2["recommendations"][number]["priority"],
  string
> = {
  P0: "立即处理",
  P1: "短期跟进",
  P2: "观察",
};

function ConfidenceIcon({ level }: { level: "high" | "medium" | "low" }) {
  if (level === "high") return <ThumbsUp className="size-3" aria-hidden="true" />;
  if (level === "low") return <ThumbsDown className="size-3" aria-hidden="true" />;
  return <Minus className="size-3" aria-hidden="true" />;
}

export interface RecommendationsProps {
  report: ResearchReportBodyV2;
}

export function Recommendations({ report }: RecommendationsProps) {
  const recommendations = report.recommendations;
  const limitations = report.limitations;

  // 一段都不能不渲染 — 即便 recommendations 与 limitations 都空,UI 仍保留本段外壳,
  // 让卡片 11 段结构清晰可见,并且 limitations 仍可作为唯一显式锚点
  return (
    <section
      className="border-b border-border/40 bg-card/50 px-4 py-3"
      data-testid="research-report-card-v2-recommendations"
      aria-label="建议与局限"
    >
      {recommendations.length > 0 ? (
        <>
          <header className="mb-2 flex items-center gap-2">
            <Target className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
              recommendations
            </span>
            <span className="text-[11px] text-muted-foreground">
              共 <span className="font-mono">{recommendations.length}</span> 项
            </span>
          </header>

          <ol className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {recommendations.map((rec, idx) => (
              <li key={rec.id} className="list-none" data-testid={`research-report-card-v2-recommendation-${idx}`}>
                <Card size="sm">
                  <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={PRIORITY_VARIANT[rec.priority]}
                        className="font-mono text-[10px] uppercase"
                        aria-label={`优先级 ${rec.priority} · ${PRIORITY_LABEL[rec.priority]}`}
                      >
                        {rec.priority}
                        <span className="ml-1 opacity-80">{PRIORITY_LABEL[rec.priority]}</span>
                      </Badge>
                      <Badge
                        variant="outline"
                        className="gap-1 font-mono text-[10px] uppercase"
                        aria-label={`建议置信度 ${CONFIDENCE_LABEL[rec.confidence]}`}
                      >
                        <ConfidenceIcon level={rec.confidence} />
                        {CONFIDENCE_LABEL[rec.confidence]}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <p
                      className="text-sm leading-6 text-foreground"
                      data-testid={`research-report-card-v2-recommendation-${idx}-action`}
                    >
                      <span className="mr-1 font-mono uppercase text-[10px] tracking-wider text-muted-foreground">
                        action
                      </span>
                      {rec.action}
                    </p>
                    <dl className="mt-2 grid grid-cols-1 gap-1.5 text-[12px]">
                      <RecommendationRow label="rationale" value={rec.rationale} />
                      <RecommendationRow
                        label="expected impact"
                        value={rec.expectedImpact}
                      />
                      <RecommendationRow
                        label="prerequisite"
                        value={rec.prerequisite}
                      />
                    </dl>
                    <footer className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>
                        <ListChecks className="mr-1 inline size-3" aria-hidden="true" />
                        证据 <span className="font-mono">{rec.evidenceRefs.length}</span>
                      </span>
                      <span
                        className="inline-flex items-center gap-1 text-muted-foreground"
                        title="执行需经 ORRIX Core Proposal → Approval → ORRIX Edge 流程"
                      >
                        <Lock className="size-3" aria-hidden="true" />
                        需审批
                      </span>
                    </footer>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ol>
        </>
      ) : null}

      {/* Limitations —— 显式,不藏 */}
      {limitations.length > 0 ? (
        <div
          className="mt-3"
          data-testid="research-report-card-v2-limitations"
          aria-label="报告局限"
        >
          <header className="mb-2 flex items-center gap-2">
            <CircleAlert className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
              limitations
            </span>
            <span className="text-[11px] text-muted-foreground">
              共 <span className="font-mono">{limitations.length}</span> 项
            </span>
          </header>
          <ul className="flex flex-col gap-1.5">
            {limitations.map((limit, idx) => (
              <li
                key={idx}
                className={cn(
                  "rounded-md border border-amber-300/40 bg-amber-50/60 dark:bg-amber-900/15 px-3 py-2 text-[12px] leading-5 text-foreground",
                )}
                data-testid={`research-report-card-v2-limitation-${idx}`}
              >
                <span className="mr-2 inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  <Lightbulb className="size-3" aria-hidden="true" />
                  limit · {idx + 1}
                </span>
                {limit}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {recommendations.length === 0 && limitations.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">
          <ArrowRight className="mr-1 inline size-3" aria-hidden="true" />
          本报告未包含建议与显式局限。
        </p>
      ) : null}
    </section>
  );
}

function RecommendationRow({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="flex flex-wrap items-baseline gap-2"
      data-testid={`research-report-card-v2-recommendation-field-${label}`}
    >
      <dt className="font-mono uppercase text-[10px] tracking-wider text-muted-foreground">
        {label}
      </dt>
      <dd className="text-foreground/90">{value}</dd>
    </div>
  );
}
