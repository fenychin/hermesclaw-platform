"use client";

/**
 * CostMeter —— 成本计（ORRIX §3.5，含熔断阈值）
 * 可视化当前累计成本 vs maxCostPerRun，接近阈值变色告警。
 *
 * Vercel 风格对齐（v3.1）：
 *  —— 容器统一 rounded-lg border-border，去除多余 padding 层次
 *  —— 进度条默认用 primary（单色近白），阈值告警时才切语义色
 *  —— 去除 bg-brand，正常态用 monochrome 体系
 */
import { cn } from "@/lib/utils";

export function CostMeter({
  spent,
  limit,
  currency = "USD",
}: {
  spent: number;
  limit: number;
  currency?: string;
}) {
  const ratio = limit > 0 ? spent / limit : 0;
  const pct = Math.min(100, Math.round(ratio * 100));
  const danger = ratio >= 0.8;
  const warn = ratio >= 0.5 && ratio < 0.8;

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-muted-foreground">累计成本</span>
        <span className="font-mono">
          ${spent.toFixed(2)} / ${limit.toFixed(2)} {currency}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-all",
            danger ? "bg-danger" : warn ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className={cn("mt-1 text-[10px]", danger ? "text-danger" : warn ? "text-warning" : "text-muted-foreground")}>
        {danger ? "接近熔断阈值，即将暂停" : warn ? "成本过半" : `${pct}%`}
      </div>
    </div>
  );
}
