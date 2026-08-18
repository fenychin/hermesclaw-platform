"use client";

/**
 * 【项目详情】单轮运行视图（P2-2 点行钻入）
 *
 * 一轮生产运行的完整档案（getProjectDetail 真实聚合）：
 *   - 头部：runId · 状态 · 创建时间 · 失败原因 · 渲染成本 · 返回列表
 *   - 脚本分镜：镜序 / 时长 / 画面提示 / 口播 / 已选 provider
 *   - 成片：variants 比例（CDN 可播链接 + 内联预览）+ 封面候选
 *   - 生成图片（image-gen 轮次）：缩略图 / 入库标识
 *   - 执行回执：connector · 结果 · 时间 · traceId（证据链）
 *   - 表现快照：平台 · 浏览 · 互动 · 转化
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, ArrowLeft, CheckCircle2, Coins, Film, ImageIcon,
  Loader2, PlayCircle, Receipt, TrendingUp, Ban,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import type { FactoryProjectDetail } from "@/lib/server/growth/projects-service";

export default function ProjectDetailClient({ runId }: { runId: string }) {
  const router = useRouter();
  const workspaceId = useUser((s) => s.workspaceId);
  const [data, setData] = useState<FactoryProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/growth/factory/projects/${encodeURIComponent(runId)}`, {
        headers: { "x-workspace-id": workspaceId },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json.data as FactoryProjectDetail);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [workspaceId, runId]);

  useEffect(() => { void load(); }, [load]);

  const status = statusMeta(data?.run.status);

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      {/* 顶栏：标题 + 返回列表 */}
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">运行详情</h1>
        <Button variant="outline" size="sm" onClick={() => router.push("/growth/projects")}>
          <ArrowLeft className="mr-1 size-4" /> 返回列表
        </Button>
      </div>

      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> 加载运行详情…
        </div>
      ) : error ? (
        <div className="mt-6 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
          {error}
          <button onClick={() => router.push("/growth/projects")} className="ml-3 underline underline-offset-2">返回列表</button>
        </div>
      ) : data ? (
        <div className="mt-5 space-y-5 overflow-y-auto pb-6">
          {/* 头部：run 概览 */}
          <section className="rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]", status.cls)}>
                <status.icon className="size-3" /> {status.label}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{data.run.runId}</span>
              <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Coins className="size-3.5" /> 渲染成本 ${data.cost.toFixed(2)}
              </span>
              <span className="text-[11px] text-muted-foreground">{fmtDateTime(data.run.createdAt)}</span>
            </div>
            {data.run.errorMessage && (
              <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/5 px-2.5 py-1.5 text-xs text-danger">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {data.run.errorMessage}
              </div>
            )}
          </section>

          {/* 脚本分镜 */}
          {data.script && (
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <header className="flex items-center justify-between border-b border-border px-4 py-3 text-sm font-medium">
                <span>脚本分镜（{data.script.shots.length} 镜）</span>
                <span className="max-w-[45%] truncate text-xs font-normal text-muted-foreground" title={data.script.cta}>
                  CTA：{data.script.cta || "—"}
                </span>
              </header>
              {data.script.shots.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-muted-foreground">无分镜数据（图像生成类轮次）</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th className="px-3 py-2 font-medium">镜序</th>
                      <th className="px-3 py-2 font-medium">时长</th>
                      <th className="px-3 py-2 font-medium">画面提示</th>
                      <th className="hidden px-3 py-2 font-medium sm:table-cell">口播</th>
                      <th className="px-3 py-2 font-medium">已选</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.script.shots.map((s, i) => (
                      <tr key={s.shotId} className="border-b border-border/60 last:border-b-0">
                        <td className="px-3 py-2 font-mono text-[10px] text-muted-foreground">{i + 1}</td>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                          {s.durationSec != null ? `${s.durationSec}s` : "—"}
                        </td>
                        <td className="max-w-[220px] px-3 py-2">
                          <div className="truncate" title={s.visualPrompt}>{s.visualPrompt || "—"}</div>
                        </td>
                        <td className="hidden max-w-[220px] px-3 py-2 sm:table-cell">
                          <div className="truncate text-muted-foreground" title={s.voiceover}>{s.voiceover || "—"}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          {s.selectedProvider
                            ? <span className="text-success">{s.selectedProvider}</span>
                            : <span className="text-muted-foreground">未选</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {/* 成片 + 封面 */}
          {data.master && (
            <section className="rounded-xl border border-border bg-card">
              <header className="flex items-center justify-between border-b border-border px-4 py-3 text-sm font-medium">
                <span>成片</span>
                <span className="text-xs font-normal text-muted-foreground">{Math.round(data.master.durationSec)}s · {fmtDate(data.master.createdAt)}</span>
              </header>
              <div className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Film className="size-4 text-muted-foreground" />
                  {data.master.variants.map((v) => (
                    <a
                      key={v.ratio}
                      href={v.url ?? undefined}
                      target={v.url ? "_blank" : undefined}
                      rel="noreferrer"
                      title={v.url ? `播放 ${v.ratio}（CDN）` : "真实渲染集成后可播放"}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                        v.url
                          ? "border-foreground/60 bg-secondary font-medium text-foreground hover:bg-accent"
                          : "cursor-default border-border bg-background text-muted-foreground",
                      )}
                    >
                      {v.ratio}{v.url ? " ↗" : ""}
                    </a>
                  ))}
                  {data.master.variants.length === 0 && <span className="text-xs text-muted-foreground">无 variants</span>}
                </div>
                {/* P2-1：CDN 成片内联预览 */}
                {data.master.variants.some((v) => v.url) && (
                  <video
                    src={data.master.variants.find((v) => v.url)?.url ?? undefined}
                    controls
                    preload="none"
                    className="max-h-64 w-full max-w-sm rounded-lg border border-border bg-black"
                  />
                )}
                {data.covers.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {data.covers.map((c) => (
                      <div
                        key={c.id}
                        className={cn(
                          "relative flex aspect-[3/4] items-end justify-center overflow-hidden rounded-lg border bg-background text-[10px]",
                          c.selected ? "border-success/50" : "border-border",
                        )}
                      >
                        {c.url && <img src={c.url} alt="封面候选" loading="lazy" className="absolute inset-0 size-full object-cover" />}
                        <span className="relative z-10 rounded bg-background/70 px-1 backdrop-blur-[2px]">
                          {c.selected ? "已选" : "候选"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 生成图片（image-gen 轮次） */}
          {data.images.length > 0 && (
            <section className="rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                生成图片（{data.images.length} 张 · 已入库 {data.images.filter((i) => i.selected).length}）
              </header>
              <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4 lg:grid-cols-6">
                {data.images.map((img) => (
                  <a
                    key={img.id}
                    href={img.url ?? undefined}
                    target={img.url ? "_blank" : undefined}
                    rel="noreferrer"
                    title={img.prompt}
                    className={cn(
                      "relative flex aspect-square items-end justify-center overflow-hidden rounded-lg border bg-background text-[10px]",
                      img.url ? "cursor-zoom-in" : "cursor-default",
                      img.selected ? "border-success/50" : "border-border border-dashed opacity-70",
                    )}
                  >
                    {img.url
                      ? <img src={img.url} alt={img.prompt.slice(0, 40)} loading="lazy" className="absolute inset-0 size-full object-cover" />
                      : <ImageIcon className="absolute top-1/2 size-5 -translate-y-1/2" />}
                    <span className="relative z-10 mb-0.5 w-full truncate rounded bg-background/70 px-0.5 text-center backdrop-blur-[2px]">
                      {img.selected ? "已入库" : "候选"}
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}

          {/* 执行回执（证据链） */}
          {data.receipts.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                <span className="inline-flex items-center gap-1.5"><Receipt className="size-4" /> 执行回执（{data.receipts.length}）</span>
              </header>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-3 py-2 font-medium">连接器</th>
                    <th className="px-3 py-2 font-medium">结果</th>
                    <th className="hidden px-3 py-2 font-medium sm:table-cell">执行时间</th>
                    <th className="hidden px-3 py-2 font-medium md:table-cell">traceId</th>
                  </tr>
                </thead>
                <tbody>
                  {data.receipts.map((r) => (
                    <tr key={r.receiptId} className="border-b border-border/60 last:border-b-0">
                      <td className="px-3 py-2 font-mono text-[10px]">{r.connectorId}</td>
                      <td className="px-3 py-2">
                        {r.outcome === "success"
                          ? <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="size-3" /> 成功</span>
                          : <span className="inline-flex items-center gap-1 text-danger"><AlertTriangle className="size-3" /> {r.failureReason ?? "失败"}</span>}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground sm:table-cell">{fmtDateTime(r.executedAt)}</td>
                      <td className="hidden px-3 py-2 font-mono text-[10px] text-muted-foreground md:table-cell">
                        {r.traceId ? `${r.traceId.slice(0, 14)}…` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {/* 表现快照 */}
          {data.snapshots.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                <span className="inline-flex items-center gap-1.5"><TrendingUp className="size-4" /> 表现快照（{data.snapshots.length}）</span>
              </header>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-3 py-2 font-medium">平台</th>
                    <th className="px-3 py-2 font-medium">窗口</th>
                    <th className="px-3 py-2 font-medium">浏览</th>
                    <th className="px-3 py-2 font-medium">互动率</th>
                    <th className="px-3 py-2 font-medium">转化</th>
                    <th className="hidden px-3 py-2 font-medium sm:table-cell">快照时间</th>
                  </tr>
                </thead>
                <tbody>
                  {data.snapshots.map((s, i) => (
                    <tr key={`${s.platform}-${s.snapshotAt}-${i}`} className="border-b border-border/60 last:border-b-0">
                      <td className="px-3 py-2">{s.platform}</td>
                      <td className="px-3 py-2 text-muted-foreground">{s.interval}</td>
                      <td className="px-3 py-2 tabular-nums">{fmtNum(s.views)}</td>
                      <td className="px-3 py-2 tabular-nums">{(s.engagement * 100).toFixed(1)}%</td>
                      <td className="px-3 py-2 tabular-nums">{s.conversions}</td>
                      <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground sm:table-cell">{fmtDateTime(s.snapshotAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}

function statusMeta(status?: string): { label: string; cls: string; icon: typeof PlayCircle } {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return { label: status === "waiting" ? "待审批" : "进行中", cls: "border-warning/40 text-warning", icon: PlayCircle };
    case "completed":
      return { label: "已完成", cls: "border-success/40 text-success", icon: CheckCircle2 };
    case "failed":
      return { label: "失败", cls: "border-danger/40 text-danger", icon: AlertTriangle };
    case "cancelled":
      return { label: "已取消", cls: "border-border text-muted-foreground", icon: Ban };
    default:
      return { label: status ?? "未知", cls: "border-border text-muted-foreground", icon: PlayCircle };
  }
}

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${fmtDate(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
