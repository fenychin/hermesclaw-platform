"use client";

import { useState, useCallback, useEffect } from "react";
import { cn } from "@/lib/utils";
import { Loader2, Sparkles, AlertTriangle } from "lucide-react";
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
  onGenerate?: (item: HotReferenceListItem) => void;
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

  return (
    <div className={cn("w-full", className)}>
      {!hideHeader && (
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Sparkles className="size-5 text-warning" />
              {title}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}
            刷新
          </Button>
        </div>
      )}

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
              <HotReferenceVideoCard key={item.id} item={item} onClick={setSelected} />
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
