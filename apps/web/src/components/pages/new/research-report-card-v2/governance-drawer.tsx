/**
 * ResearchReportCardV2 / GovernanceDrawer
 *
 * 段 11 —— Governance Drawer
 *
 * 任务硬性规定:
 *  - 仅展示
 *  - 字段缺失显示"未提供",**绝不**伪造
 *  - 显示 taskId / workflowRunId / traceId / automationLevel / riskLevel / approvalStatus /
 *    event stream status / receipt completeness / quality score/status / schema version / report revision
 *
 * data-testid:
 *  - research-report-card-v2-governance-drawer
 *  - -field-* (per field)
 */

"use client";

import { ShieldCheck, AlertTriangle, Cog, ClipboardList } from "lucide-react";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import type {
  ResearchReportBodyV2,
  ResearchReportV2Metadata,
} from "@orrix/agent-os/event-contracts";
import type { ExistingExecutionTrace } from "@/types/research-report-v2-ui";
import { safeTraceField } from "@/types/research-report-v2-ui";

export interface GovernanceDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: ResearchReportBodyV2;
  trace?: ExistingExecutionTrace;
  metadata?: ResearchReportV2Metadata;
}

interface FieldRow {
  testId: string;
  label: string;
  value: string;
  rawValue: string | null;
}

export function GovernanceDrawer({
  open,
  onOpenChange,
  report,
  trace,
  metadata,
}: GovernanceDrawerProps) {
  const taskId = safeTraceField(trace?.taskId ?? null);
  const workflowRunId = safeTraceField(trace?.workflowRunId ?? null);
  const traceId = safeTraceField(trace?.traceId ?? report.traceId ?? null);
  const auditTraceId = safeTraceField(trace?.auditTraceId ?? null);
  const automationLevel = safeTraceField(trace?.automationLevel ?? null);
  const riskLevel = safeTraceField(trace?.riskLevel ?? null);
  const approvalStatus = safeTraceField(trace?.approvalStatus ?? null);
  const eventStreamStatus = safeTraceField(trace?.eventStreamStatus ?? null);
  const receiptCompleteness = safeTraceField(trace?.receiptCompleteness ?? null);
  const qualityStatus =
    metadata?.quality?.status ?? report.quality?.status ?? "未提供";
  const qualityScore = metadata?.quality?.score ?? report.quality?.score;
  const schemaVersion = report.schemaVersion ?? "未提供";
  const reportRevision = metadata?.reportRevision ?? "未提供";
  const promptVersion = metadata?.promptVersion ?? "未提供";
  const generatedAt = report.generatedAt ?? "未提供";

  const rows: FieldRow[] = [
    { testId: "research-report-card-v2-governance-drawer-task-id", label: "taskId", value: taskId, rawValue: taskId },
    { testId: "research-report-card-v2-governance-drawer-workflow-run-id", label: "workflowRunId", value: workflowRunId, rawValue: workflowRunId },
    { testId: "research-report-card-v2-governance-drawer-trace-id", label: "traceId", value: traceId, rawValue: traceId },
    { testId: "research-report-card-v2-governance-drawer-audit-trace-id", label: "auditTraceId", value: auditTraceId, rawValue: auditTraceId },
    { testId: "research-report-card-v2-governance-drawer-automation-level", label: "automationLevel", value: automationLevel, rawValue: automationLevel },
    { testId: "research-report-card-v2-governance-drawer-risk-level", label: "riskLevel", value: riskLevel, rawValue: riskLevel },
    { testId: "research-report-card-v2-governance-drawer-approval-status", label: "approvalStatus", value: approvalStatus, rawValue: approvalStatus },
    { testId: "research-report-card-v2-governance-drawer-event-stream-status", label: "eventStreamStatus", value: eventStreamStatus, rawValue: eventStreamStatus },
    { testId: "research-report-card-v2-governance-drawer-receipt-completeness", label: "receiptCompleteness", value: receiptCompleteness, rawValue: receiptCompleteness },
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 sm:max-w-md"
        data-testid="research-report-card-v2-governance-drawer"
      >
        <SheetHeader>
          <SheetTitle>
            <ShieldCheck className="mr-2 inline size-4 text-muted-foreground" aria-hidden="true" />
            治理 · Governance
          </SheetTitle>
          <SheetDescription>
            本节只显示结构化治理字段;缺失值始终显示「未提供」,不伪造。
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-4">
          <section className="rounded-md border border-border/60 bg-card p-3">
            <header className="mb-2 flex items-center gap-2">
              <ClipboardList className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
                任务与流程
              </span>
            </header>
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-1 text-[12px]">
              {rows.map((r) => (
                <FragmentRow key={r.testId} row={r} />
              ))}
            </dl>
          </section>

          <section className="rounded-md border border-border/60 bg-card p-3">
            <header className="mb-2 flex items-center gap-2">
              <Cog className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
                报告元数据
              </span>
            </header>
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-1 text-[12px]">
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-schema-version",
                  label: "schemaVersion",
                  value: schemaVersion,
                  rawValue: schemaVersion,
                }}
              />
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-report-revision",
                  label: "reportRevision",
                  value: reportRevision,
                  rawValue: reportRevision,
                }}
              />
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-generated-at",
                  label: "generatedAt",
                  value: generatedAt,
                  rawValue: generatedAt,
                }}
              />
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-quality-status",
                  label: "quality.status",
                  value: qualityStatus,
                  rawValue: qualityStatus,
                }}
              />
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-quality-score",
                  label: "quality.score",
                  value:
                    typeof qualityScore === "number"
                      ? `${(qualityScore * 100).toFixed(0)}%`
                      : "未提供",
                  rawValue: typeof qualityScore === "number" ? String(qualityScore) : null,
                }}
              />
              <FragmentRow
                row={{
                  testId: "research-report-card-v2-governance-drawer-prompt-version",
                  label: "promptVersion",
                  value: promptVersion,
                  rawValue: promptVersion,
                }}
              />
            </dl>
          </section>

          <section className="rounded-md border border-border/60 bg-muted/20 p-3 text-[11px] text-muted-foreground">
            <span className="font-mono uppercase tracking-wider">note</span>{" "}
            缺失字段统一显示「未提供」。若需要回填审计信息,请前往{" "}
            <Badge variant="outline" className="font-mono text-[10px]">
              <AlertTriangle className="mr-1 size-3" aria-hidden="true" />
              Sources
            </Badge>{" "}
            与{" "}
            <Badge variant="outline" className="font-mono text-[10px]">
              治理
            </Badge>{" "}
            抽屉查阅历史记录。
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function FragmentRow({ row }: { row: FieldRow }) {
  const isMissing = row.value === "未提供";
  return (
    <>
      <dt
        className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
        data-testid={`${row.testId}-label`}
      >
        {row.label}
      </dt>
      <dd
        className={
          isMissing
            ? "italic text-muted-foreground/70"
            : "font-mono break-all text-foreground"
        }
        data-testid={row.testId}
      >
        {row.value}
      </dd>
    </>
  );
}
