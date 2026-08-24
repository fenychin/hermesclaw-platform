/**
 * ResearchReportCardV2 / GovernanceStrip
 *
 * 段 3 —— Trust / Governance Strip
 *
 * 任务清单硬性规定:
 *  - "必须显示并区分报告内容和运行治理状态"
 *  - 数据来源:trace / message metadata / report metadata;不存在显示"未提供"
 *  - **绝不**发起任何写入或执行
 *
 * 字段(全部已映射到 ExistingExecutionTrace;缺失值 → safeTraceField):
 *  - automationLevel
 *  - riskLevel
 *  - approvalStatus
 *  - eventStreamStatus
 *  - receiptCompleteness
 *  - traceId(footer 也有;此处保留作为贯穿)
 *  - quality status(report 自身字段;不来自 trace)
 *
 * 颜色规则:每个字段用 Badge variant,文字 label 双轨,**不**依赖颜色单独传达。
 *
 * data-testid:
 *  - research-report-card-v2-governance-strip
 *  - ...automation / risk / approval / stream / receipt / quality
 */

"use client";

import {
  Shield,
  AlertTriangle,
  CheckCircle2,
  Pause,
  AlertCircle,
  Hourglass,
  CircleHelp,
  Layers,
  FlaskConical,
} from "lucide-react";

import { cn } from "@/lib/utils";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";
import type { ExistingExecutionTrace } from "@/types/research-report-v2-ui";
import { safeTraceField } from "@/types/research-report-v2-ui";

interface FieldRow {
  testId: string;
  label: string;
  value: string;
  icon: React.ReactNode;
  tone: "neutral" | "warn" | "info" | "danger";
}

const TONE_CLASSES: Record<FieldRow["tone"], string> = {
  neutral: "bg-muted/40 text-muted-foreground border-border/60",
  warn: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border-amber-300/50",
  info: "bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 border-sky-300/40",
  danger: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border-red-300/50",
};

export interface GovernanceStripProps {
  report: ResearchReportBodyV2;
  trace?: ExistingExecutionTrace;
}

function labelFromValue(label: string, value: string): string {
  return value === "未提供" ? `${label} · 未提供` : `${label} · ${value}`;
}

/** 高风险 L3+ 用红色系;中风险 amber;其它中性 */
function levelTone(value: string, levelKey: string): FieldRow["tone"] {
  if (value === "未提供") return "neutral";
  const lower = value.toLowerCase();
  if (levelKey === "risk") {
    if (lower.includes("critical") || lower.includes("l4")) return "danger";
    if (lower.includes("high") || lower.includes("l3")) return "warn";
    if (lower.includes("medium") || lower.includes("l2")) return "info";
  }
  if (levelKey === "automation") {
    if (lower.includes("l4")) return "danger";
    if (lower.includes("l3")) return "warn";
  }
  if (levelKey === "approval") {
    if (lower.includes("rejected") || lower.includes("expired")) return "danger";
    if (lower.includes("pending")) return "warn";
  }
  if (levelKey === "stream") {
    if (lower.includes("failed")) return "danger";
    if (lower.includes("degraded") || lower.includes("partial")) return "warn";
  }
  if (levelKey === "receipt") {
    if (lower.includes("missing")) return "danger";
    if (lower.includes("partial")) return "warn";
  }
  // PR-4:profile chip — explicit/industry-pack-match=info;fallback=warn
  if (levelKey === "profile") {
    if (lower.includes("explicit") || lower.includes("industry-pack-match")) return "info"
    if (lower.includes("fallback")) return "warn"
  }
  // PR-4:canary chip — rolled_back=danger;canary=warn
  if (levelKey === "canary") {
    if (lower.includes("rolled_back") || lower.includes("rolledback")) return "danger"
    if (lower.includes("canary")) return "warn"
  }
  return "neutral";
}

function iconFor(levelKey: string, value: string): React.ReactNode {
  if (value === "未提供") return <CircleHelp className="size-3" aria-hidden="true" />;
  const lower = value.toLowerCase();
  if (levelKey === "automation") {
    if (lower.includes("l4")) return <AlertTriangle className="size-3" aria-hidden="true" />;
    if (lower.includes("l3")) return <AlertCircle className="size-3" aria-hidden="true" />;
    return <Shield className="size-3" aria-hidden="true" />;
  }
  if (levelKey === "risk") {
    if (lower.includes("critical")) return <AlertTriangle className="size-3" aria-hidden="true" />;
    if (lower.includes("high") || lower.includes("l3")) return <AlertCircle className="size-3" aria-hidden="true" />;
    return <Shield className="size-3" aria-hidden="true" />;
  }
  if (levelKey === "approval") {
    if (lower.includes("approved") || lower.includes("not_required")) return <CheckCircle2 className="size-3" aria-hidden="true" />;
    if (lower.includes("pending")) return <Hourglass className="size-3" aria-hidden="true" />;
    if (lower.includes("rejected") || lower.includes("expired")) return <AlertCircle className="size-3" aria-hidden="true" />;
    return <Pause className="size-3" aria-hidden="true" />;
  }
  if (levelKey === "stream") {
    if (lower.includes("completed")) return <CheckCircle2 className="size-3" aria-hidden="true" />;
    if (lower.includes("failed")) return <AlertCircle className="size-3" aria-hidden="true" />;
    if (lower.includes("running")) return <Hourglass className="size-3" aria-hidden="true" />;
    return <Pause className="size-3" aria-hidden="true" />;
  }
  if (levelKey === "receipt") {
    if (lower.includes("complete")) return <CheckCircle2 className="size-3" aria-hidden="true" />;
    if (lower.includes("missing")) return <AlertCircle className="size-3" aria-hidden="true" />;
    return <Pause className="size-3" aria-hidden="true" />;
  }
  // PR-4:profile chip — 永远显示 Layers 图标(行业/profile 信息是事实陈述)
  if (levelKey === "profile") return <Layers className="size-3" aria-hidden="true" />;
  // PR-4:canary chip — 灰度/回滚状态用 FlaskConical + 颜色
  if (levelKey === "canary") {
    if (lower.includes("canary")) return <FlaskConical className="size-3" aria-hidden="true" />;
    if (lower.includes("rolled_back") || lower.includes("rolledback")) return <AlertCircle className="size-3" aria-hidden="true" />;
    if (lower.includes("active")) return <CheckCircle2 className="size-3" aria-hidden="true" />;
    return <FlaskConical className="size-3" aria-hidden="true" />;
  }
  return <CircleHelp className="size-3" aria-hidden="true" />;
}

function buildField(
  testId: string,
  label: string,
  value: string,
  levelKey: string,
): FieldRow {
  return {
    testId,
    label,
    value,
    icon: iconFor(levelKey, value),
    tone: levelTone(value, levelKey),
  };
}

export function GovernanceStrip({ report, trace }: GovernanceStripProps) {
  // PR-4:profile chip 文本 —— 把多个字段拼成"profile@version · pack@version · reason"
  // 缺失字段显示"未提供"(避免"undefined @ undefined"污染视觉)
  const profileParts: string[] = []
  if (trace?.profileId) {
    profileParts.push(`${trace.profileId}@${trace.profileVersion ?? "?"}`)
  } else {
    profileParts.push("未提供")
  }
  if (trace?.packId) {
    profileParts.push(`${trace.packId}@${trace.packVersion ?? "?"}`)
  } else if (trace?.packId === null) {
    profileParts.push("generic")
  }
  if (trace?.profileResolutionReason) {
    profileParts.push(trace.profileResolutionReason)
  }
  const profileChipValue = profileParts.join(" · ")
  const canaryChipValue = safeTraceField(trace?.canaryStatus ?? null)

  const fields: FieldRow[] = [
    buildField(
      "research-report-card-v2-governance-automation",
      "automation",
      safeTraceField(trace?.automationLevel ?? null),
      "automation",
    ),
    buildField(
      "research-report-card-v2-governance-risk",
      "risk",
      safeTraceField(trace?.riskLevel ?? null),
      "risk",
    ),
    buildField(
      "research-report-card-v2-governance-approval",
      "approval",
      safeTraceField(trace?.approvalStatus ?? null),
      "approval",
    ),
    buildField(
      "research-report-card-v2-governance-stream",
      "event-stream",
      safeTraceField(trace?.eventStreamStatus ?? null),
      "stream",
    ),
    buildField(
      "research-report-card-v2-governance-receipt",
      "receipt",
      safeTraceField(trace?.receiptCompleteness ?? null),
      "receipt",
    ),
    buildField(
      "research-report-card-v2-governance-quality",
      "quality",
      report.quality?.status ?? "未提供",
      "quality",
    ),
    // PR-4:profile chip —— 行业 pack / profile id / version / resolution reason
    buildField(
      "research-report-card-v2-governance-profile",
      "profile",
      profileChipValue,
      "profile",
    ),
    // PR-4:canary chip —— 灰度 / active / rolled_back
    buildField(
      "research-report-card-v2-governance-canary",
      "canary",
      canaryChipValue,
      "canary",
    ),
  ];

  return (
    <section
      className="border-b border-border/40 bg-muted/20 px-4 py-2"
      data-testid="research-report-card-v2-governance-strip"
      role="region"
      aria-label="报告治理状态"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground">
          governance
        </span>
        {fields.map((field) => (
          <span
            key={field.testId}
            data-testid={field.testId}
            aria-label={labelFromValue(field.label, field.value)}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]",
              TONE_CLASSES[field.tone],
            )}
          >
            {field.icon}
            <span className="font-medium">{field.label}</span>
            <span className="font-mono">{field.value}</span>
          </span>
        ))}
      </div>
    </section>
  );
}
