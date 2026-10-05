"use client";

/**
 * 【消耗核算】面板（RMB 现金透明化，2026-09-30 拍板）
 *
 * 数据源：/api/growth/studio/billing/summary（SUCCEEDED 任务 → 快照优先 / USD 回补换算）
 * 展示：KPI（总消耗/本月/任务数）+ 计价参数披露 + 按模型/入口分布 + 月度趋势 + 最近流水。
 */
import { useCallback, useEffect, useState } from "react";
import { Coins, Loader2, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import { formatCny } from "@/lib/studio-billing";

interface BillingSummary {
  kpi: { totalCny: number; monthCny: number; jobCount: number };
  pricing: { fxRate: number; overheadRate: number; note: string };
  byModel: Array<{ model: string; count: number; cny: number }>;
  byMode: Array<{ mode: string; count: number; cny: number }>;
  byMonth: Array<{ month: string; cny: number }>;
  recent: Array<{
    id: string;
    createdAt: string;
    jobType: string;
    modeLabel: string;
    model: string;
    cny: number;
  }>;
}

const MODE_LABELS: Record<string, string> = {
  template: "复刻模板",
  script: "脚本链路",
  prompt: "直生成",
};

export function BillingPanel() {
  const workspaceId = useUser((s) => s.workspaceId);
  const [data, setData] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/growth/studio/billing/summary", {
        headers: { "x-workspace-id": workspaceId },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json.data as BillingSummary);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxModelCny = Math.max(1, ...(data?.byModel ?? []).map((row) => row.cny));

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">消耗核算</h1>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RotateCcw className="mr-1 size-4" />} 刷新
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        人民币结算口径：{data?.pricing.note ?? "官方指导价 × 汇率 × (1 + 项目损耗率)"}（当前汇率 {data?.pricing.fxRate ?? 7.2}，损耗率 {Math.round((data?.pricing.overheadRate ?? 0.2) * 100)}%）
      </p>

      {error ? (
        <div className="flex flex-1 items-center justify-center text-sm text-destructive">{error}</div>
      ) : !data ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {loading ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          {loading ? "加载中…" : "暂无消耗记录：去工作台生成第一条内容"}
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          {/* KPI */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">累计消耗</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-brand">{formatCny(data.kpi.totalCny)}</p>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">本月消耗</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{formatCny(data.kpi.monthCny)}</p>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-xs text-muted-foreground">已结算任务</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{data.kpi.jobCount}</p>
            </div>
          </div>

          {/* 按模型分布 */}
          <div className="space-y-1.5">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Coins className="size-3.5 text-brand" /> 按模型分布
            </p>
            {data.byModel.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">暂无数据</p>
            ) : (
              <div className="space-y-1.5">
                {data.byModel.map((row) => (
                  <div key={row.model} className="flex items-center gap-2 text-xs">
                    <span className="w-44 shrink-0 truncate font-mono text-muted-foreground" title={row.model}>
                      {row.model}
                    </span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-accent">
                      <div
                        className="h-full rounded-full bg-brand/70"
                        style={{ width: `${Math.round((row.cny / maxModelCny) * 100)}%` }}
                      />
                    </div>
                    <span className="w-20 shrink-0 text-right tabular-nums">{formatCny(row.cny)}</span>
                    <span className="w-12 shrink-0 text-right text-muted-foreground">{row.count} 次</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 按入口分布 */}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">按入口分布</p>
            <div className="flex flex-wrap gap-2">
              {data.byMode.map((row) => (
                <div key={row.mode} className="rounded-lg border border-border bg-card px-3 py-2">
                  <p className="text-xs text-muted-foreground">{MODE_LABELS[row.mode] ?? row.mode}</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums">
                    {formatCny(row.cny)} <span className="text-xs font-normal text-muted-foreground">· {row.count} 次</span>
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* 最近流水 */}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">最近流水</p>
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="bg-accent/50 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">时间</th>
                    <th className="px-3 py-2 text-left font-medium">入口</th>
                    <th className="px-3 py-2 text-left font-medium">模型</th>
                    <th className="px-3 py-2 text-left font-medium">类型</th>
                    <th className="px-3 py-2 text-right font-medium">金额</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.recent.map((row) => (
                    <tr key={row.id} className="bg-card">
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">
                        {new Date(row.createdAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="px-3 py-2">{row.modeLabel}</td>
                      <td className="max-w-40 truncate px-3 py-2 font-mono text-muted-foreground" title={row.model}>
                        {row.model}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">{row.jobType}</td>
                      <td className={cn("px-3 py-2 text-right font-medium tabular-nums")}>{formatCny(row.cny)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
