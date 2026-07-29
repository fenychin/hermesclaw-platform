"use client";

import { useEffect } from "react";
import { useUiStore } from "@/stores/ui-store";

/**
 * 全局待审批数量单点轮询
 *
 * 修复 P3 问题：TopBar.NotificationBell 和 Sidebar 原本各自独立轮询
 * `/api/approvals?status=pending&limit=1`，每 30s 触发 2 次重复请求。
 *
 * 现策略：在 AppShell 根组件调用此 hook 一次，将结果写入 ui-store，
 * TopBar / Sidebar 等订阅方读取 `pendingApprovalsCount`，避免重复请求。
 *
 * 轮询周期：30s（与原实现保持一致，平衡实时性与服务器负载）
 * 失败策略：网络错误时静默返回 0，不触发 UI 抖动
 */
export function usePendingApprovalsPolling(intervalMs: number = 30_000): void {
  const setPendingApprovalsCount = useUiStore((s) => s.setPendingApprovalsCount);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      try {
        const res = await fetch("/api/approvals?status=pending&limit=1");
        if (!res.ok) return;
        const json = (await res.json()) as Record<string, unknown>;
        if (json.success === false) return;
        const data = json.data as Record<string, unknown> | undefined;
        const count = (data?.total as number) ?? 0;
        if (!cancelled) setPendingApprovalsCount(count);
      } catch {
        // 网络错误：保持上次值，不重置为 0 避免 UI 抖动
      }
    }

    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [intervalMs, setPendingApprovalsCount]);
}
