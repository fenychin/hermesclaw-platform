"use client";

import { cn } from "@/lib/utils";
import type { HarnessStatusValue } from "@/types";

/**
 * Harness 治理状态色阶徽章
 *
 * 与 AutomationLevelBadge 保持一致的视觉风格。
 * 映射 HarnessProposal.status → 中文标签 + 颜色方案。
 */
export const HARNESS_STATUS_META: Record<
  HarnessStatusValue,
  { label: string; className: string }
> = {
  draft: {
    label: "草稿",
    className: "bg-muted/50 text-muted-foreground border-border/40",
  },
  pending: {
    label: "待审批",
    className: "bg-warning/10 text-warning border-warning/20",
  },
  approved: {
    label: "已批准",
    className: "bg-info/10 text-info border-info/20",
  },
  canary: {
    label: "灰度中",
    className: "bg-brand/10 text-brand border-brand/20",
  },
  active: {
    label: "生效中",
    className: "bg-success/10 text-success border-success/20",
  },
  deprecated: {
    label: "已弃用",
    className: "bg-muted/50 text-muted-foreground border-border/40",
  },
  rolled_back: {
    label: "已回滚",
    className: "bg-destructive/10 text-destructive border-destructive/20",
  },
  none: {
    label: "无治理",
    className: "bg-muted/50 text-muted-foreground border-border/40",
  },
};

interface HarnessStatusBadgeProps {
  status: HarnessStatusValue;
  size?: "sm" | "md";
  className?: string;
}

export function HarnessStatusBadge({
  status,
  size = "md",
  className,
}: HarnessStatusBadgeProps) {
  const meta = HARNESS_STATUS_META[status] ?? HARNESS_STATUS_META.none;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border font-semibold whitespace-nowrap",
        size === "sm" ? "px-1.5 py-px text-[10px]" : "px-2.5 py-0.5 text-[11px]",
        meta.className,
        className,
      )}
    >
      {meta.label}
    </span>
  );
}
