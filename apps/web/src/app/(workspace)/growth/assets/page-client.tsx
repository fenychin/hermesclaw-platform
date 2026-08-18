"use client";

/**
 * 【素材库】浏览页（v2 三入口）
 *
 * 内容工厂产出素材归档（assets-service 真实聚合）：
 *   - 摘要行：成片数 / 封面数 / 分镜候选 / 累计渲染成本
 *   - 成片列表：双比例 variants · 时长 · 关联轮次 · 创建时间
 *   - 封面候选：已选标识 · 关联成片
 *   - 分镜候选统计：provider 分布 · 成功率 · 成本
 * 空态引导回工作台开始创作。
 */
import { useCallback, useEffect, useState } from "react";
import {
  Clapperboard, Film, ImageIcon, Library, Loader2,
  RotateCcw, Coins, CheckCircle2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import type { FactoryAssetsOverview } from "@/lib/server/growth/assets-service";

export default function AssetsClient() {
  const workspaceId = useUser((s) => s.workspaceId);
  const [data, setData] = useState<FactoryAssetsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/growth/factory/assets", {
        headers: { "x-workspace-id": workspaceId },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json.data as FactoryAssetsOverview);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      {/* 顶栏：标题 + 刷新（导航已下沉到侧边栏） */}
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">素材库</h1>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RotateCcw className="mr-1 size-4" />} 刷新
        </Button>
      </div>

      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> 加载素材库…
        </div>
      ) : error ? (
        <div className="mt-6 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">{error}</div>
      ) : !data || data.stats.masterCount === 0 && data.stats.shotCandidates === 0 && data.stats.generatedImages === 0 ? (
        <EmptyState />
      ) : (
        <div className="mt-5 space-y-5 overflow-y-auto pb-6">
          {/* 摘要行 */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <StatCard icon={Film} label="成片" value={String(data.stats.masterCount)} />
            <StatCard icon={ImageIcon} label="封面候选" value={`${data.stats.selectedCoverCount}/${data.stats.coverCount}`} hint="已选/总数" />
            <StatCard icon={Library} label="分镜候选" value={String(data.stats.shotCandidates)} />
            <StatCard icon={ImageIcon} label="生成图片" value={`${data.stats.selectedImages}/${data.stats.generatedImages}`} hint="已入库/累计生成" />
            <StatCard icon={Coins} label="累计渲染成本" value={`$${(data.shots.totalCost + (data.images.reduce((s, i) => s + i.cost, 0))).toFixed(2)}`} />
          </div>

          {/* 图像生成素材（image-gen Agent 产出；selected=已入素材库） */}
          {data.images.length > 0 && (
            <section className="rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                生成图片（已入库 {data.stats.selectedImages} / 生成 {data.stats.generatedImages}）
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
                      "group relative flex aspect-square flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-background px-1 text-center text-[10px] text-muted-foreground",
                      img.url ? "cursor-zoom-in" : "cursor-default",
                      img.selected ? "border-success/50" : "border-border border-dashed opacity-70",
                    )}
                  >
                    {img.url ? (
                      /* P2-1：CDN URL 存在时展示真实图片（缩略），悬停放大提示可点击查看原图 */
                      <img src={img.url} alt={img.prompt.slice(0, 40)} loading="lazy" className="absolute inset-0 size-full object-cover" />
                    ) : img.selected ? (
                      <CheckCircle2 className="size-5 text-success" />
                    ) : (
                      <ImageIcon className="size-5" />
                    )}
                    <span className={cn(
                      "relative z-10 w-full truncate rounded bg-background/70 px-0.5 backdrop-blur-[2px]",
                      img.url ? "mt-auto mb-0.5" : "",
                    )}>{img.model}</span>
                    <span className={cn("relative z-10 rounded bg-background/70 px-0.5 backdrop-blur-[2px]", img.url ? "mb-0.5" : "")}>
                      {img.aspectRatio} · {img.resolution}
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}

          {/* 成片列表 */}
          <section className="rounded-xl border border-border bg-card">
            <header className="border-b border-border px-4 py-3 text-sm font-medium">
              成片（{data.stats.masterCount}）
            </header>
            {data.masters.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-muted-foreground">暂无成片</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {data.masters.map((m) => {
                  const playable = m.variants.filter((v) => v.url);
                  return (
                    <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                        <Film className="size-4 text-muted-foreground" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-medium">{Math.round(m.durationSec)}s</span>
                          {m.variants.map((v) => (
                            <a
                              key={v.ratio}
                              href={v.url ?? undefined}
                              target={v.url ? "_blank" : undefined}
                              rel="noreferrer"
                              title={v.url ? `播放 ${v.ratio} 成片（CDN）` : "真实渲染集成后可播放"}
                              className={cn(
                                "rounded-full border px-1.5 py-0.5 text-[10px]",
                                v.url
                                  ? "border-foreground/60 bg-secondary font-medium text-foreground hover:bg-accent"
                                  : "cursor-default border-border bg-background text-muted-foreground",
                              )}
                            >
                              {v.ratio}{v.url ? " ↗" : ""}
                            </a>
                          ))}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                          {m.workflowRunId ? `${m.workflowRunId.slice(0, 18)}…` : "未关联轮次"}
                        </div>
                      </div>
                      {/* P2-1：CDN 成片内联预览（真实渲染集成后可播；多比例取首个） */}
                      {playable.length > 0 && (
                        <video
                          src={playable[0].url ?? undefined}
                          controls
                          preload="none"
                          className="hidden h-16 w-28 shrink-0 rounded-md border border-border bg-black sm:block"
                        />
                      )}
                      <span className="shrink-0 text-[11px] text-muted-foreground">{fmtDate(m.createdAt)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* 封面候选 */}
          {data.covers.length > 0 && (
            <section className="rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                封面候选（{data.stats.coverCount}）
              </header>
              <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4 lg:grid-cols-6">
                {data.covers.map((c) => (
                  <a
                    key={c.id}
                    href={c.url ?? undefined}
                    target={c.url ? "_blank" : undefined}
                    rel="noreferrer"
                    className={cn(
                      "relative flex aspect-[3/4] flex-col items-center justify-center gap-1.5 overflow-hidden rounded-lg border bg-background text-[10px] text-muted-foreground",
                      c.url ? "cursor-zoom-in" : "cursor-default",
                      c.selected ? "border-success/50" : "border-border",
                    )}
                  >
                    {c.url && (
                      /* P2-1：CDN 封面真实预览 */
                      <img src={c.url} alt="封面候选" loading="lazy" className="absolute inset-0 size-full object-cover" />
                    )}
                    {!c.url && (c.selected
                      ? <CheckCircle2 className="size-5 text-success" />
                      : <ImageIcon className="size-5" />)}
                    <span className={cn("relative z-10 rounded bg-background/70 px-1 backdrop-blur-[2px]", c.url && "mt-auto mb-1")}>
                      {c.selected ? "已选封面" : "候选"}
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}

          {/* 分镜候选统计 */}
          {data.shots.total > 0 && (
            <section className="rounded-xl border border-border bg-card">
              <header className="border-b border-border px-4 py-3 text-sm font-medium">
                分镜候选统计（{data.shots.total}）
              </header>
              <div className="grid grid-cols-2 gap-3 p-4 text-xs sm:grid-cols-4">
                <div>
                  <div className="text-muted-foreground">生成成功</div>
                  <div className="mt-0.5 text-base font-semibold tabular-nums text-success">{data.shots.generated}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">失败</div>
                  <div className={cn("mt-0.5 text-base font-semibold tabular-nums", data.shots.failed > 0 ? "text-danger" : "")}>{data.shots.failed}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">成功率</div>
                  <div className="mt-0.5 text-base font-semibold tabular-nums">
                    {data.shots.total > 0 ? `${Math.round((data.shots.generated / data.shots.total) * 100)}%` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">渲染成本</div>
                  <div className="mt-0.5 text-base font-semibold tabular-nums">${data.shots.totalCost.toFixed(2)}</div>
                </div>
              </div>
              {data.shots.byProvider.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-border px-4 py-3">
                  {data.shots.byProvider.map((p) => (
                    <span key={p.provider} className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                      {p.provider} · {p.count}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, label, value, hint }: { icon: typeof Film; label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Icon className="size-3.5" /> {label}
      </div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[10px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="mt-10 flex flex-col items-center text-center">
      <Library className="size-10 text-muted-foreground" />
      <p className="mt-3 text-sm font-medium">素材库还是空的</p>
      <p className="mt-1 text-xs text-muted-foreground">完成一轮生产后，成片、封面与分镜候选会自动归档到此处。</p>
      <a
        href="/growth"
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs transition-colors hover:bg-accent"
      >
        <Clapperboard className="size-3.5" /> 前往工作台 →
      </a>
    </div>
  );
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}
