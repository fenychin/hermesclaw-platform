"use client";

import { useMemo } from "react";
import { Shield, ShieldAlert, ShieldCheck, Activity, Hash, Lock, Server } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSessionStore, type EventStreamStatus } from "@/stores/session-store";

/** 风险等级展示 */
export function RiskLevelBadge({
  riskLevel,
  className,
}: {
  riskLevel?: "low" | "medium" | "high" | null;
  className?: string;
}) {
  const meta = useMemo(() => {
    switch (riskLevel) {
      case "high":
        return {
          label: "高风险",
          icon: ShieldAlert,
          className: "bg-danger/10 text-danger border-danger/20",
        };
      case "medium":
        return {
          label: "中风险",
          icon: Shield,
          className: "bg-warning/10 text-warning border-warning/20",
        };
      case "low":
        return {
          label: "低风险",
          icon: ShieldCheck,
          className: "bg-success/10 text-success border-success/20",
        };
      default:
        return {
          label: "未标注",
          icon: Shield,
          className: "bg-muted/50 text-muted-foreground border-border",
        };
    }
  }, [riskLevel]);

  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        meta.className,
        className,
      )}
      title={`风险等级：${meta.label}`}
    >
      <Icon className="size-3" />
      {meta.label}
    </span>
  );
}

/** 运行时健康度展示 */
export function RuntimeHealthBadge({
  health,
  className,
}: {
  health?: "healthy" | "degraded" | "down" | "unknown" | null;
  className?: string;
}) {
  const meta = useMemo(() => {
    switch (health) {
      case "healthy":
        return {
          label: "健康",
          className: "bg-success/10 text-success border-success/20",
          dot: "bg-success",
        };
      case "degraded":
        return {
          label: "降级",
          className: "bg-warning/10 text-warning border-warning/20",
          dot: "bg-warning animate-pulse",
        };
      case "down":
        return {
          label: "宕机",
          className: "bg-danger/10 text-danger border-danger/20",
          dot: "bg-danger animate-pulse",
        };
      default:
        return {
          label: "未知",
          className: "bg-muted/50 text-muted-foreground border-border",
          dot: "bg-muted-foreground",
        };
    }
  }, [health]);

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
        meta.className,
        className,
      )}
      title={`Runtime 健康度：${meta.label}`}
    >
      <Server className="size-3" />
      <span className={cn("size-1.5 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

/** 租约状态展示 */
export function LeaseStatusBadge({
  status,
  className,
}: {
  status?: "active" | "expired" | "revoked" | "none" | null;
  className?: string;
}) {
  const meta = useMemo(() => {
    switch (status) {
      case "active":
        return {
          label: "已授权",
          className: "bg-success/10 text-success border-success/20",
        };
      case "expired":
        return {
          label: "已过期",
          className: "bg-warning/10 text-warning border-warning/20",
        };
      case "revoked":
        return {
          label: "已撤销",
          className: "bg-danger/10 text-danger border-danger/20",
        };
      default:
        return {
          label: "未租用",
          className: "bg-muted/50 text-muted-foreground border-border",
        };
    }
  }, [status]);

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        meta.className,
        className,
      )}
      title={`租约状态：${meta.label}`}
    >
      <Lock className="size-3" />
      {meta.label}
    </span>
  );
}

/** 审计追踪 ID 展示 */
export function AuditTraceId({
  traceId,
  className,
}: {
  traceId?: string | null;
  className?: string;
}) {
  if (!traceId) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 text-xs text-muted-foreground font-mono",
          className,
        )}
      >
        <Hash className="size-3" />
        无审计追踪
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono bg-muted/50 text-muted-foreground border border-border",
        className,
      )}
      title={traceId}
    >
      <Hash className="size-2.5" />
      {traceId.length > 14 ? `${traceId.slice(0, 14)}…` : traceId}
    </span>
  );
}

/** 策略快照版本展示 */
export function PolicySnapshotVersion({
  version,
  className,
}: {
  version?: string | null;
  className?: string;
}) {
  if (!version) {
    return (
      <span className={cn("text-xs text-muted-foreground", className)}>
        无策略快照
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono bg-brand/10 text-brand border border-brand/20",
        className,
      )}
      title={`策略快照版本：${version}`}
    >
      <Activity className="size-2.5" />
      {version.length > 24 ? `${version.slice(0, 24)}…` : version}
    </span>
  );
}

/** 事件流连接状态展示（全局） */
export function EventStreamStatusBadge({
  status,
  className,
}: {
  status?: EventStreamStatus | null;
  className?: string;
}) {
  const meta = useMemo(() => {
    switch (status) {
      case "connected":
        return {
          label: "实时流已连接",
          className: "bg-success/10 text-success border-success/20",
          dot: "bg-success",
        };
      case "connecting":
        return {
          label: "连接中",
          className: "bg-primary/10 text-primary border-primary/20",
          dot: "bg-primary animate-pulse",
        };
      case "reconnecting":
        return {
          label: "重连中",
          className: "bg-warning/10 text-warning border-warning/20",
          dot: "bg-warning animate-pulse",
        };
      case "fallback-polling":
        return {
          label: "轮询降级",
          className: "bg-info/10 text-info border-info/20",
          dot: "bg-info",
        };
      case "disconnected":
        return {
          label: "未连接",
          className: "bg-muted/50 text-muted-foreground border-border",
          dot: "bg-muted-foreground",
        };
      default:
        return {
          label: "未知",
          className: "bg-muted/50 text-muted-foreground border-border",
          dot: "bg-muted-foreground",
        };
    }
  }, [status]);

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
        meta.className,
        className,
      )}
      title={meta.label}
    >
      <Activity className="size-3" />
      <span className={cn("size-1.5 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

/** 事件流状态 Hook（全局状态读取） */
export function useEventStreamStatus(): EventStreamStatus {
  return useSessionStore((s) => s.eventStreamStatus);
}

// ============================================================
// 统一证据字段展示组件（C.11.2: AGENTS.md §8.1 前端状态机要求）
// 在 6 个核心页面中统一展示 8 个关键状态字段
// ============================================================

export interface EvidenceFields {
  automationLevel?: string | null;
  riskLevel?: string | null;
  approvalStatus?: string | null;
  eventStreamStatus?: string | null;
  receiptCompleteness?: string | null;
  auditTraceId?: string | null;
  runtimeHealth?: string | null;
  leaseStatus?: string | null;
}

const LEVEL_COLORS: Record<string, string> = {
  L1: "bg-info/10 text-info border-info/20",
  L2: "bg-warning/10 text-warning border-warning/20",
  L3: "bg-warning/10 text-warning border-warning/20",
  L4: "bg-danger/10 text-danger border-danger/20",
  low: "bg-success/10 text-success border-success/20",
  medium: "bg-warning/10 text-warning border-warning/20",
  high: "bg-warning/10 text-warning border-warning/20",
  critical: "bg-danger/10 text-danger border-danger/20",
  approved: "bg-success/10 text-success border-success/20",
  pending: "bg-warning/10 text-warning border-warning/20",
  rejected: "bg-danger/10 text-danger border-danger/20",
  expired: "bg-muted/50 text-muted-foreground border-border",
  connected: "bg-success/10 text-success border-success/20",
  connecting: "bg-info/10 text-info border-info/20",
  reconnecting: "bg-warning/10 text-warning border-warning/20",
  disconnected: "bg-muted/50 text-muted-foreground border-border",
  "fallback-polling": "bg-warning/10 text-warning border-warning/20",
  healthy: "bg-success/10 text-success border-success/20",
  degraded: "bg-warning/10 text-warning border-warning/20",
  unhealthy: "bg-danger/10 text-danger border-danger/20",
  down: "bg-danger/10 text-danger border-danger/20",
  active: "bg-success/10 text-success border-success/20",
  expired_lease: "bg-danger/10 text-danger border-danger/20",
  revoked: "bg-danger/10 text-danger border-danger/20",
  none: "bg-muted/50 text-muted-foreground border-border",
  complete: "bg-success/10 text-success border-success/20",
  partial: "bg-warning/10 text-warning border-warning/20",
  missing: "bg-danger/10 text-danger border-danger/20",
};

function getBadgeClass(value: string): string {
  return LEVEL_COLORS[value] || "bg-muted/50 text-muted-foreground border-border";
}

function EvidenceBadge({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}:</span>
      <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${getBadgeClass(value)}`}>
        {value}
      </span>
    </div>
  );
}

export function EvidenceBadges({ fields }: { fields: EvidenceFields }) {
  const badges = [
    { label: "自动化等级", value: fields.automationLevel },
    { label: "风险等级", value: fields.riskLevel },
    { label: "审批状态", value: fields.approvalStatus },
    { label: "事件流", value: fields.eventStreamStatus },
    { label: "回执完整性", value: fields.receiptCompleteness },
    { label: "审计TraceId", value: fields.auditTraceId },
    { label: "运行时健康", value: fields.runtimeHealth },
    { label: "租约状态", value: fields.leaseStatus },
  ].filter((b) => b.value);

  if (badges.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {badges.map((b) => (
        <EvidenceBadge key={b.label} label={b.label} value={b.value} />
      ))}
    </div>
  );
}
