"use client";

/**
 * 【流量监测】浏览页（阶段 4.1）
 *
 * 聚合所有生产轮次的表现数据：
 *   - KPI 行：总浏览 / 平均完播 / 总转化 / 累计成本 / 轮次数
 *   - 平台分布：各平台浏览占比与转化
 *   - 运行列表：每轮（workflowRun）成片时长、CTA、发布回执、各平台最新快照、成本
 * 数据口径：每轮每平台仅取最新一条快照（避免多 interval 重复计数）。
 */
import { useCallback, useEffect, useState } from "react";
import {
  Activity, BarChart3, Clapperboard, Coins, Eye, ExternalLink,
  Loader2, RotateCcw, Sparkles, Target, TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import { cnyFromUsdBase, formatCny } from "@/lib/studio-billing";
import type { MonitorOverview, MonitorRunCard } from "@/lib/server/growth/monitor-service";

const PLATFORM_LABELS: Record<string, string> = {
  TIKTOK: "TikTok",
  YOUTUBE_SHORTS: "YouTube Shorts",
  LINKEDIN: "LinkedIn",
  X: "X",
};

const platformLabel = (p: string) => PLATFORM_LABELS[p] ?? p;

export default function MonitorClient() {
  const workspaceId = useUser((s) => s.workspaceId);
  const [data, setData] = useState<MonitorOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/growth/factory/monitor/overview", {
        headers: { "x-workspace-id": workspaceId },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json.data as MonitorOverview);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      {/* 顶栏 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="size-5 text-brand" />
          <h1 className="text-lg font-semibold">流量监测</h1>
          <span className="text-xs text-muted-foreground">每轮每平台取最新快照，避免重复计数</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RotateCcw className="mr-1 size-4" />} 刷新
          </Button>
        </div>
      </div>

      {/* 主体 */}
      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> 加载监控数据…
        </div>
      ) : error ? (
        <div className="mt-6 rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm text-danger">{error}</div>
      ) : !data || data.kpi.runCount === 0 ? (
        <EmptyState />
      ) : (
        <div className="mt-5 space-y-5 overflow-y-auto pb-6">
          {/* KPI 行 */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <KpiCard icon={Eye} label="总浏览" value={fmtNum(data.kpi.totalViews)} />
            <KpiCard icon={TrendingUp} label="平均完播" value={`${(data.kpi.avgCompletionRate * 100).toFixed(0)}%`} />
            <KpiCard icon={Target} label="总转化" value={fmtNum(data.kpi.totalConversions)} />
            <KpiCard icon={Coins} label="累计成本" value={formatCny(cnyFromUsdBase(data.kpi.totalCost))} />
            <KpiCard icon={Clapperboard} label="生产轮次" value={String(data.kpi.runCount)} />
          </div>

          {/* 平台分布 */}
          {data.platforms.length > 0 && (
            <section className="rounded-lg border border-border bg-card p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium">
                <BarChart3 className="size-4 text-brand" /> 平台分布
              </div>
              <div className="space-y-2">
                {data.platforms.map((p) => {
                  const share = data.kpi.totalViews > 0 ? (p.views / data.kpi.totalViews) * 100 : 0;
                  return (
                    <div key={p.platform} className="flex items-center gap-3 text-xs">
                      <span className="w-28 shrink-0 truncate">{platformLabel(p.platform)}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${share}%` }} />
                      </div>
                      <span className="w-36 shrink-0 text-right text-muted-foreground">
                        {fmtNum(p.views)} 浏览 · {fmtNum(p.conversions)} 转化
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 运行列表 */}
          <section className="space-y-3">
            <div className="text-sm font-medium">生产轮次（最新 {data.runs.length} 轮）</div>
            {data.runs.map((run) => (
              <RunCard key={run.workflowRunId} run={run} />
            ))}
          </section>
        </div>
      )}

      {/* 底部入口 */}
      <div className="mt-auto flex items-center justify-center gap-3 pt-4 text-xs text-muted-foreground">
        <a href="/growth" className="flex items-center gap-1 rounded-full border border-border px-3 py-1 transition-colors hover:bg-accent hover:text-foreground">
          <Clapperboard className="size-3" /> 去内容工厂生产
        </a>
        <a href="/growth/library" className="flex items-center gap-1 rounded-full border border-border px-3 py-1 transition-colors hover:bg-accent hover:text-foreground">
          <Sparkles className="size-3" /> 爆款参考库
        </a>
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center text-center">
      <Activity className="size-8 text-muted-foreground" />
      <p className="mt-3 text-sm text-muted-foreground">暂无监控数据</p>
      <p className="mt-1 text-xs text-muted-foreground">完成一轮内容工厂生产并分发后，这里会展示各平台表现。</p>
      <a
        href="/growth"
        className="mt-4 flex items-center gap-1 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Clapperboard className="size-3" /> 去生产第一条内容 →
      </a>
    </div>
  );
}

function KpiCard({ icon: Icon, label, value }: { icon: typeof Eye; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" /> {label}
      </div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function RunCard({ run }: { run: MonitorRunCard }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          {run.source === "studio" ? (
            <span className="rounded bg-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand">
              工作室{run.label ? ` · ${run.label}` : ""}
            </span>
          ) : null}
          {run.source === "studio" ? (
            <span className="text-xs">{run.receipts[0]?.url ? "已发布" : "发布失败"}</span>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">{run.workflowRunId.slice(0, 18)}…</span>
          )}
          {run.durationSec != null && <span className="text-xs text-muted-foreground">· {run.durationSec}s 成片</span>}
          <span className="text-xs text-muted-foreground">· 成本 {formatCny(cnyFromUsdBase(run.cost))}</span>
        </div>
        <span className="text-xs text-muted-foreground">{new Date(run.createdAt).toLocaleString("zh-CN")}</span>
      </div>
      {run.cta && <p className="mt-1.5 text-xs text-muted-foreground">CTA：{run.cta}</p>}

      {/* 各平台最新快照 */}
      {run.snapshots.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {run.snapshots.map((s) => (
            <div key={s.platform} className="rounded-lg border border-border/60 bg-background px-3 py-2 text-xs">
              <div className="text-muted-foreground">{platformLabel(s.platform)} · {s.interval}</div>
              <div className="mt-0.5 tabular-nums">
                浏览 {fmtNum(s.views)} · 完播 {(s.completionRate * 100).toFixed(0)}%
              </div>
              <div className="tabular-nums text-muted-foreground">转化 {fmtNum(s.conversions)} · 互动 {(s.engagement * 100).toFixed(0)}%</div>
            </div>
          ))}
        </div>
      )}

      {/* 发布回执 */}
      {run.receipts.length > 0 && (
        <div className="mt-3 space-y-1">
          {run.receipts.map((r, i) => (
            <div key={`${r.platform}-${i}`} className="flex items-center justify-between text-xs">
              <span className="font-mono text-muted-foreground">{platformLabel(r.platform)}</span>
              {r.outcome === "success" && r.url ? (
                <a href={r.url} target="_blank" rel="noreferrer" className="flex items-center gap-0.5 text-brand hover:underline">
                  草稿已上传 <ExternalLink className="size-3" />
                </a>
              ) : (
                <span className="text-danger">{r.failureReason ?? "发布失败"}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}
