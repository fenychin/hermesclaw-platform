"use client";

import { useQuery } from "@tanstack/react-query";

/** /api/schedules 返回的 UserSchedule 最小字段 */
export interface UserScheduleSummary {
  id: string;
  name: string;
  cronExpression: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

export interface ScheduleSummary {
  total: number;
  enabled: number;
  nextRunAt: string | null;
  isLoading: boolean;
  isError: boolean;
}

async function fetchSchedules(): Promise<UserScheduleSummary[]> {
  const res = await fetch("/api/schedules");
  if (!res.ok) {
    throw new Error("获取定时任务失败");
  }
  const json = await res.json();
  return json.data ?? [];
}

/**
 * 获取定时任务摘要（用于侧边栏最近面板等轻量展示）
 */
export function useScheduleSummary(enabled: boolean): ScheduleSummary {
  const { data, isLoading, isError } = useQuery<UserScheduleSummary[]>({
    queryKey: ["schedules", "summary"],
    queryFn: fetchSchedules,
    enabled,
    staleTime: 60_000,
    refetchInterval: enabled ? 60_000 : false,
  });

  const schedules = data ?? [];
  const active = schedules.filter((s) => s.enabled);

  // 取所有启用任务中最近的 nextRunAt
  const nextRunAt = active
    .filter((s) => s.nextRunAt)
    .sort(
      (a, b) =>
        new Date(a.nextRunAt!).getTime() - new Date(b.nextRunAt!).getTime(),
    )[0]?.nextRunAt ?? null;

  return {
    total: schedules.length,
    enabled: active.length,
    nextRunAt,
    isLoading,
    isError,
  };
}
