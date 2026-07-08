"use client";

import Link from "next/link";
import { Timer, Loader2, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { useScheduleSummary } from "@/hooks/use-schedule-summary";

interface ScheduleStatusGroupProps {
  href: string;
  label?: string;
  /** 是否在折叠态（仅显示图标） */
  collapsed?: boolean;
}

/** 简短格式化下次执行时间 */
function formatNextRun(iso: string | null): string {
  if (!iso) return "暂无待执行";
  try {
    const date = new Date(iso);
    const now = new Date();
    const diff = date.getTime() - now.getTime();
    const hours = Math.floor(diff / 3600000);

    if (hours < 1) return "即将执行";
    if (hours < 24) return `${hours} 小时后`;
    const days = Math.floor(hours / 24);
    return `${days} 天后`;
  } catch {
    return "—";
  }
}

/**
 * 定时任务状态展示组件（⏰ 分组）
 *
 * 用于侧边栏【最近】面板、/recent 页面等轻量入口，
 * 展示任务总数、启用数、最近待执行时间。
 */
export function ScheduleStatusGroup({
  href,
  label = "定时任务",
  collapsed = false,
}: ScheduleStatusGroupProps) {
  const { total, enabled, nextRunAt, isLoading, isError } =
    useScheduleSummary(!collapsed);

  if (collapsed) {
    return (
      <Link
        href={href}
        className="flex items-center justify-center rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        title={label}
      >
        <Timer className="size-[18px] shrink-0" />
      </Link>
    );
  }

  return (
    <Link
      href={href}
      className={cn(
        "group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors",
        "hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Timer className="size-4" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium text-foreground">{label}</span>
          {isLoading && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
          {isError && <AlertCircle className="size-3 text-danger" />}
          {!isLoading && !isError && total > 0 && (
            <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {enabled}/{total}
            </span>
          )}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {isError
            ? "状态获取失败"
            : isLoading
              ? "加载中…"
              : total === 0
                ? "暂无定时任务"
                : `下次：${formatNextRun(nextRunAt)}`}
        </p>
      </div>
    </Link>
  );
}
