"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { Loader2, Sparkles, AlertTriangle, Archive, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HotReferenceVideoCard } from "./hot-reference-video-card";
import { HotReferenceDetailModal } from "./hot-reference-detail-modal";
import { useUser } from "@/hooks/use-user";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

export interface HotReferenceGridProps {
  /** 每页条数 */
  pageSize?: number;
  /** 是否隐藏头部标题区（工作台嵌入时通常只需要网格） */
  hideHeader?: boolean;
  /** 自定义标题 */
  title?: string;
  /** 自定义副标题 */
  subtitle?: string;
  /** 点击生成回调 */
  onGenerate?: (
    item: HotReferenceListItem,
    extra?: {
      images?: string[];
      prompt?: string;
      aspectRatio?: string;
      generationMode?: string;
      duration?: number;
      locale?: string;
      resolution?: string;
      count?: number;
    }
  ) => void;
  /** 额外类名 */
  className?: string;
}

async function libraryFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": useUser.getState().workspaceId,
      ...(init?.headers ?? {}),
    },
  });
  const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.success === false) {
    throw new Error(json.error ?? json.message ?? `HTTP ${res.status}`);
  }
  return json.data as T;
}

interface LibraryData {
  total: number;
  page: number;
  pageSize: number;
  items: HotReferenceListItem[];
}

interface ArchiveResult {
  id: string;
  status: "archived" | "failed";
  videoUrl?: string;
  coverUrl?: string;
  error?: string;
}

/**
 * 爆款参考库竖版视频网格（9:16 卡片 + 点击展开详情模态框）
 * —— 复用于 /growth/library 独立页与 /growth 工作台底部嵌入
 */
export function HotReferenceGrid({
  pageSize = 24,
  hideHeader = false,
  title = "爆款参考库",
  subtitle = "找对标再复刻",
  onGenerate,
  className,
}: HotReferenceGridProps) {
  const [data, setData] = useState<LibraryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [selected, setSelected] = useState<HotReferenceListItem | null>(null);
  /** 正在归档的视频 id 集合（驱动卡片按钮转圈） */
  const [archivingIds, setArchivingIds] = useState<Set<string>>(new Set());
  const archivingRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("page", "1");
      params.set("pageSize", String(pageSize));
      params.set("sort", "trendScore");
      params.set("order", "desc");
      setData(await libraryFetch<LibraryData>(`/api/growth/factory/library?${params.toString()}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const seedSample = async () => {
    setSeeding(true);
    setError(null);
    try {
      await libraryFetch("/api/growth/factory/library/ingest", {
        method: "POST",
        body: JSON.stringify({ source: "SIMULATED", limit: 24 }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "注入示例数据失败");
    } finally {
      setSeeding(false);
    }
  };

  /** 抓 YouTube Shorts 热门榜单（TOP20，零成本无需 API） */
  const fetchTrending = async () => {
    setSeeding(true);
    setError(null);
    try {
      await libraryFetch("/api/growth/factory/library/ingest-youtube-trending", {
        method: "POST",
        body: JSON.stringify({ limit: 20 }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "抓取 YouTube 热门失败");
    } finally {
      setSeeding(false);
    }
  };

  /** 删除单个爆款记录 */
  const deleteOne = useCallback(async (id: string) => {
    try {
      await libraryFetch(`/api/growth/factory/library/${id}`, { method: "DELETE" });
      setData((prev) => (prev ? { ...prev, items: prev.items.filter((it) => it.id !== id) } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    }
  }, []);

  /** 批量删除无法归档（failed）的记录 */
  const deleteFailed = useCallback(async () => {
    const failed = (data?.items ?? []).filter((it) => it.videoArchiveStatus === "failed");
    if (failed.length === 0) return;
    for (const it of failed) {
      await deleteOne(it.id);
    }
  }, [data, deleteOne]);

  /** 归档单个视频：转存本地/OSS，成功后回填 videoUrl/coverUrl */
  const archiveOne = useCallback(async (id: string) => {
    if (archivingRef.current.has(id)) return;
    archivingRef.current.add(id);
    setArchivingIds(new Set(archivingRef.current));
    setError(null);
    try {
      const result = await libraryFetch<ArchiveResult>("/api/growth/factory/library/archive", {
        method: "POST",
        body: JSON.stringify({ id }),
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.id === id
                  ? {
                      ...it,
                      videoArchiveStatus: result.status === "archived" ? "archived" : "failed",
                      videoUrl: result.videoUrl ?? it.videoUrl,
                      coverUrl: result.coverUrl ?? it.coverUrl,
                      videoArchiveError: result.error ?? null,
                    }
                  : it,
              ),
            }
          : prev,
      );
      if (result.status === "failed") {
        setError(`归档失败：${result.error ?? "未知错误"}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "归档失败");
    } finally {
      archivingRef.current.delete(id);
      setArchivingIds(new Set(archivingRef.current));
    }
  }, []);

  /** 归档全部待归档（顺序逐个，避免并发打爆服务器；每卡独立转圈） */
  const archiveAll = useCallback(() => {
    const pending = (data?.items ?? []).filter(
      (it) => it.videoArchiveStatus === "none" || it.videoArchiveStatus === "failed",
    );
    if (pending.length === 0) return;
    void (async () => {
      for (const it of pending) {
        await archiveOne(it.id);
      }
    })();
  }, [data, archiveOne]);

  const pendingCount = (data?.items ?? []).filter(
    (it) => it.videoArchiveStatus === "none" || it.videoArchiveStatus === "failed",
  ).length;
  const failedCount = (data?.items ?? []).filter((it) => it.videoArchiveStatus === "failed").length;

  return (
    <div className={cn("w-full", className)}>
      {!hideHeader && (
        <div className="mb-4">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Sparkles className="size-5 text-warning" />
            {title}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
        </div>
      )}

      {/* 操作栏（始终显示，工作台嵌入 hideHeader 时不隐藏） */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void fetchTrending()}
          disabled={loading || seeding}
          title="抓 YouTube Shorts 热门榜单（TOP20，yt-dlp 抓 hashtag #shorts，无需 API）"
        >
          {seeding ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Sparkles className="mr-1 size-3.5" />}
          抓 YouTube 热门
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={archiveAll}
          disabled={loading || pendingCount === 0}
          title={pendingCount > 0 ? `归档当前页 ${pendingCount} 条待归档视频` : "暂无待归档视频"}
        >
          <Archive className="mr-1 size-3.5" />
          归档全部{pendingCount > 0 ? `（${pendingCount}）` : ""}
        </Button>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}
              刷新
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void deleteFailed()}
              disabled={loading || failedCount === 0}
              title={failedCount > 0 ? `删除 ${failedCount} 条无法归档的记录` : "暂无无法归档的记录"}
            >
              <Trash2 className="mr-1 size-3.5" />
              删除失败{failedCount > 0 ? `（${failedCount}）` : ""}
            </Button>
      </div>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertTriangle className="size-4" /> {error}
        </div>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center text-muted-foreground">
          <Loader2 className="mr-2 size-5 animate-spin" /> 加载中…
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center gap-3 text-muted-foreground">
          <Sparkles className="size-8 text-muted-foreground/50" />
          <p>当前暂无爆款记录</p>
          <Button size="sm" variant="outline" disabled={seeding} onClick={seedSample}>
            {seeding ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Sparkles className="mr-1 size-3.5" />}
            注入示例数据（24 条）
          </Button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {data.items.map((item) => (
              <HotReferenceVideoCard
                key={item.id}
                item={item}
                onClick={setSelected}
                onArchive={archiveOne}
                onDelete={deleteOne}
                archiving={archivingIds.has(item.id)}
              />
            ))}
          </div>
        </>
      )}

      <HotReferenceDetailModal
        item={selected}
        open={!!selected}
        onClose={() => setSelected(null)}
        onGenerate={onGenerate}
      />
    </div>
  );
}
