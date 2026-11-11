"use client";

/**
 * ClawHub 插件仓库（外接仓库内页）
 * —— 与官方插件市场同源（clawhub.ai），打开即展示实时排名榜（动态更新）；
 *    支持仓库搜索（排名序结果）与一键直装，无需任何额外配置。
 * 2026-11-02 自 /plugins 公开分类内嵌区块迁出为独立内页，
 * 入口收敛为 /plugins 右上角「ClawHub 插件仓库」按钮。
 */
import { useState, useEffect, useCallback, useRef } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Search,
  BadgeCheck,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  clawhubCategoryLabel,
  mapUpstreamPluginCategory,
} from "@/data/clawhub-skill-meta";

/** ClawHub 外接仓库插件项（默认排名榜 / 搜索结果共用结构，仓库排名序） */
interface ClawhubRepoPlugin {
  slug: string;
  rank: number;
  ref: string;
  name: string | null;
  summary: string;
  descZh: string | null;
  nameZh: string | null;
  icon: string | null;
  categories: string[];
  downloads: string | null;
  installs: string | null;
  stars: string | null;
  score: number | null;
  featured: boolean;
  official: boolean;
  ownerHandle: string | null;
  ownerName: string | null;
  updatedAt: string | null;
  trust: Record<string, unknown> | null;
  isSuspicious: boolean;
  installability: string | null;
  canonicalUrl: string | null;
  installed: boolean;
  skillId: string | null;
  uninstallable: boolean;
}

export default function ClawhubRepoPage() {
  // 仓库榜单状态（默认排名榜 + 搜索 + 直装，与原 /plugins 内嵌区块同逻辑）
  const [repoQuery, setRepoQuery] = useState("");
  const [repoSearching, setRepoSearching] = useState(false);
  const [repoResults, setRepoResults] = useState<ClawhubRepoPlugin[] | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repoMode, setRepoMode] = useState<"rank" | "search">("rank");
  const [repoSort, setRepoSort] = useState("downloads");
  const repoSearchSeq = useRef(0);
  // 正在安装中的插件 slug
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const showToast = useCallback((type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  }, []);

  // ============================================================
  // ClawHub 外接仓库：默认排名榜 + 搜索（排名序）+ 仓库直装
  // ============================================================

  // 默认排名榜（clawhub.ai/plugins 同源数据，无需搜索）
  const loadRepoRankList = useCallback(async (sort: string) => {
    const seq = ++repoSearchSeq.current;
    setRepoSearching(true);
    setRepoError(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/clawhub/repo?sort=${encodeURIComponent(sort)}&limit=20`
      );
      const data = await res.json().catch(() => null);
      if (seq !== repoSearchSeq.current) return;
      if (!res.ok) throw new Error(data?.error || "仓库列表获取失败");
      setRepoResults((data?.data?.plugins ?? []) as ClawhubRepoPlugin[]);
      setRepoMode("rank");
    } catch (err: unknown) {
      if (seq !== repoSearchSeq.current) return;
      setRepoResults([]);
      setRepoError(err instanceof Error ? err.message : "仓库列表获取失败");
    } finally {
      if (seq === repoSearchSeq.current) setRepoSearching(false);
    }
  }, []);

  // 页面进入即加载仓库排名榜（动态更新：每次进入实时拉取）
  useEffect(() => {
    void loadRepoRankList(repoSort);
  }, [loadRepoRankList, repoSort]);

  const handleRepoSearch = useCallback(async (raw: string) => {
    const q = raw.trim();
    const seq = ++repoSearchSeq.current;
    if (!q) {
      // 清空搜索 → 回到默认排名榜
      void loadRepoRankList(repoSort);
      return;
    }
    setRepoSearching(true);
    setRepoError(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/plugins/clawhub/search?q=${encodeURIComponent(q)}&limit=20`
      );
      const data = await res.json().catch(() => null);
      if (seq !== repoSearchSeq.current) return; // 已有更新的搜索，丢弃过期结果
      if (!res.ok) throw new Error(data?.error || "仓库搜索失败");
      setRepoResults((data?.data?.plugins ?? []) as ClawhubRepoPlugin[]);
      setRepoMode("search");
    } catch (err: unknown) {
      if (seq !== repoSearchSeq.current) return;
      setRepoResults([]);
      setRepoError(err instanceof Error ? err.message : "仓库搜索失败");
    } finally {
      if (seq === repoSearchSeq.current) setRepoSearching(false);
    }
  }, [loadRepoRankList, repoSort]);

  const handleRepoInstall = async (plugin: ClawhubRepoPlugin) => {
    if (plugin.isSuspicious) return;
    setBusyKey(plugin.slug);
    try {
      const res = await fetchWithWorkspace("/api/plugins/clawhub/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: plugin.slug, confirm: true, fromRepo: { ref: plugin.ref } }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "安装失败");
      showToast("success", `插件「${plugin.nameZh || plugin.name || plugin.slug}」已从仓库安装，新对话即可使用`);
      // 就地更新仓库结果的安装状态
      setRepoResults(
        (prev) =>
          prev?.map((p) =>
            p.slug === plugin.slug ? { ...p, installed: true, uninstallable: true } : p
          ) ?? prev
      );
    } catch (err: unknown) {
      showToast(
        "error",
        `仓库安装失败：${err instanceof Error ? err.message : "未知错误"}`
      );
    } finally {
      setBusyKey(null);
    }
  };

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="ClawHub 插件仓库"
          description="外接仓库 clawhub.ai（与官方插件市场同源），打开即展示实时排名榜（动态更新）。插件均经 ClawHub 上游安全初审（第一道审查），排名最高的可直接一键安装加入个人插件库，无需任何额外配置。"
          breadcrumb={[
            { label: "插件", href: "/plugins" },
            { label: "ClawHub 插件仓库" },
          ]}
          backHref="/plugins"
        >
          <span className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-2 py-0.5 text-[10px] font-semibold text-info">
            外接仓库 · 实时同步
          </span>
        </PageHeader>

        {/* Toast 通知 */}
        {toast && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border px-4 py-3 text-sm animate-in fade-in slide-in-from-top-2 duration-200",
              toast.type === "success" &&
                "border-success/20 bg-success/10 text-success",
              toast.type === "error" &&
                "border-destructive/20 bg-destructive/5 text-destructive"
            )}
          >
            {toast.type === "success" ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <AlertTriangle className="size-4 shrink-0" />
            )}
            {toast.message}
          </div>
        )}

        {/* 仓库搜索 + 排名榜 / 搜索结果（排名序，直接安装） */}
        <div className="rounded-lg border border-border bg-card p-4 space-y-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRepoSearch(repoQuery);
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                value={repoQuery}
                onChange={(e) => setRepoQuery(e.target.value)}
                placeholder="搜索 ClawHub 仓库（如 notion、github、excel…），清空回车恢复排名榜"
                aria-label="搜索 ClawHub 插件仓库"
                className="w-full rounded-md border border-border bg-background pl-9 pr-3 py-2 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
              />
            </div>
            <select
              value={repoSort}
              onChange={(e) => {
                setRepoSort(e.target.value);
                setRepoQuery("");
                void loadRepoRankList(e.target.value);
              }}
              aria-label="仓库排名方式"
              className="rounded-md border border-border bg-background px-2 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand/40 shrink-0"
            >
              <option value="downloads">按下载量</option>
              <option value="installs">按安装量</option>
              <option value="stars">按收藏</option>
              <option value="updatedAt">按最近更新</option>
            </select>
            <button
              type="submit"
              disabled={repoSearching || !repoQuery.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={cn("size-3.5", repoSearching && "animate-spin")} />
              {repoSearching ? "搜索中…" : "搜索"}
            </button>
          </form>

          {repoError && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
              {repoError}
            </div>
          )}

          {repoSearching && !repoResults && (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="rounded-lg border border-border/60 p-3 h-16 bg-card animate-pulse" />
              ))}
            </div>
          )}

          {repoResults && !repoSearching && (
            <div className="space-y-2">
              <div className="text-[11px] text-muted-foreground">
                {repoMode === "rank"
                  ? `仓库排名榜（按${repoSort === "downloads" ? "下载量" : repoSort === "installs" ? "安装量" : repoSort === "stars" ? "收藏" : "最近更新"}，实时同步自 clawhub.ai，共 ${repoResults.length} 条）`
                  : `搜索「${repoQuery}」结果（按 ClawHub 排名排序，共 ${repoResults.length} 条）`}
              </div>
              {repoResults.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                  {repoMode === "rank"
                    ? "仓库列表暂为空，稍后刷新重试"
                    : `仓库中没有匹配「${repoQuery}」的插件，换个关键词试试`}
                </div>
              ) : (
                <div className="space-y-2 max-h-[calc(100vh-270px)] min-h-72 overflow-y-auto pr-1">
                  {repoResults.map((p) => {
                    const busy = busyKey === p.slug;
                    const blocked = p.isSuspicious || (p.installability && p.installability !== "installable");
                    const upstreamCat = mapUpstreamPluginCategory(p.categories);
                    return (
                      <div
                        key={p.slug}
                        className={cn(
                          "rounded-lg border p-3 flex items-start gap-3 transition-colors",
                          p.installed
                            ? "border-success/30 bg-success/5"
                            : "border-border/60 hover:border-border"
                        )}
                      >
                        {/* 排名徽章 */}
                        <span
                          className={cn(
                            "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[10px] font-bold",
                            p.rank <= 3
                              ? "bg-brand text-brand-foreground"
                              : "bg-muted/60 text-muted-foreground"
                          )}
                          title={`仓库排名 #${p.rank}`}
                        >
                          {p.rank}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-foreground truncate">
                              {p.icon || "🧩"} {p.nameZh || p.name || p.slug}
                            </span>
                            <span className="inline-flex items-center rounded-md bg-brand/5 border border-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-brand shrink-0">
                              {clawhubCategoryLabel(upstreamCat)}
                            </span>
                            {p.official && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-info/10 border border-info/20 px-1.5 py-0.5 text-[10px] font-semibold text-info shrink-0">
                                <BadgeCheck className="size-2.5" />
                                官方
                              </span>
                            )}
                            {p.isSuspicious && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 border border-destructive/20 px-1.5 py-0.5 text-[10px] font-semibold text-destructive shrink-0">
                                <AlertTriangle className="size-2.5" />
                                上游安全警示
                              </span>
                            )}
                            {p.installed && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-success/10 border border-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success shrink-0">
                                <CheckCircle2 className="size-2.5" />
                                已加入
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground leading-relaxed line-clamp-2">
                            {p.descZh || p.summary || "（暂无简介）"}
                          </p>
                          <div className="mt-1.5 flex items-center gap-2.5 flex-wrap text-[10px] text-hint">
                            <span className="font-mono">{p.ref}</span>
                            {p.downloads && <span>⬇ {p.downloads} 下载</span>}
                            {p.installs && <span>· {p.installs} 安装</span>}
                            {p.stars && <span>· ★ {p.stars}</span>}
                            {p.ownerName && <span>· 作者 {p.ownerName}</span>}
                            {p.updatedAt && (
                              <span>· 更新于 {new Date(p.updatedAt).toLocaleDateString("zh-CN")}</span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0">
                          {p.installed ? (
                            <span className="inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground">
                              已在插件库
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleRepoInstall(p)}
                              disabled={busy || Boolean(blocked)}
                              title={
                                p.isSuspicious
                                  ? "上游安全初审标记为可疑，已禁止安装"
                                  : blocked
                                    ? `上游初审状态：${p.installability}，暂不可安装`
                                    : `从仓库安装 ${p.ref}`
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-brand text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
                            >
                              {busy ? (
                                <RefreshCw className="size-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="size-3" />
                              )}
                              安装
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!repoError && !repoSearching && !repoResults && (
            <p className="text-xs text-hint">正在加载仓库排名榜…</p>
          )}
        </div>
      </div>
    </PageTransition>
  );
}
