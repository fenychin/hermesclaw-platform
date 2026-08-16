"use client";

/**
 * GrowthRunStatusBar —— 运行状态条（六字段常驻，ORRIX §3.1）
 *
 * 六字段：automationLevel / riskLevel / approvalStatus / eventStreamStatus /
 *         receiptCompleteness / auditTraceId
 * 附加：审批 PENDING 红点徽章 + SIMULATED 水印（ADR-001 D6 投影层标记）
 *
 * 纯展示组件，数据来自 GrowthRunProjection（/api/growth/outbound/runs/:id）。
 */
import { Shield, AlertTriangle, Copy, Check, Activity, FileCheck } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export interface GrowthRunProjection {
  taskId: string;
  workflowRunId: string;
  industryId: string;
  scenario: string;
  stage: string;
  automationLevel: string;
  riskLevel: string;
  approvalStatus: string;
  eventStreamStatus: string;
  receiptCompleteness: string;
  auditTraceId: string;
  evidenceRefs: string[];
  humanControl?: { checkpointId?: string; actionRequired?: string };
}

function tone(risk: string) {
  switch (risk) {
    case "high":
    case "critical":
      return "border-danger/30 bg-danger/10 text-danger";
    case "medium":
      return "border-warning/30 bg-warning/10 text-warning";
    default:
      return "border-border bg-muted/40 text-muted-foreground";
  }
}

function AuditTrace({ traceId }: { traceId: string }) {
  const [copied, setCopied] = useState(false);
  const short = traceId.slice(0, 16);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(traceId).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground hover:text-foreground transition-colors"
      title={traceId}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {short}…
    </button>
  );
}

export function GrowthRunStatusBar({ projection, simulated = false }: {
  projection: GrowthRunProjection;
  simulated?: boolean;
}) {
  const approvalPending = projection.approvalStatus === "pending";

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
      <Badge variant="outline" className={cn("text-[11px]", tone(projection.riskLevel))}>
        <AlertTriangle className="size-3 mr-1" />
        风险 {projection.riskLevel}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        <Shield className="size-3 mr-1" />
        自动化 {projection.automationLevel}
      </Badge>

      {/* 审批状态 + PENDING 红点 */}
      <Badge
        variant="outline"
        className={cn(
          "text-[11px]",
          approvalPending ? "border-danger/40 bg-danger/10 text-danger" : "border-border text-muted-foreground",
        )}
      >
        {approvalPending && <span className="size-1.5 rounded-full bg-danger mr-1.5 animate-pulse" />}
        审批 {projection.approvalStatus}
      </Badge>

      <Badge variant="outline" className="text-[11px]">
        <Activity className="size-3 mr-1" />
        {projection.eventStreamStatus}
      </Badge>

      <Badge variant="outline" className="text-[11px]">
        <FileCheck className="size-3 mr-1" />
        回执 {projection.receiptCompleteness}
      </Badge>

      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        审计 <AuditTrace traceId={projection.auditTraceId} />
      </span>

      {/* SIMULATED 水印（显式标记，不与真实执行混排） */}
      {simulated && (
        <Badge variant="outline" className="text-[10px] border-amber-400/40 bg-amber-400/10 text-amber-600 font-mono">
          SIMULATED
        </Badge>
      )}

      {projection.humanControl?.actionRequired && (
        <Badge variant="outline" className="text-[11px] border-warning/40 bg-warning/10 text-warning">
          待办：{projection.humanControl.actionRequired}
        </Badge>
      )}
    </div>
  );
}
