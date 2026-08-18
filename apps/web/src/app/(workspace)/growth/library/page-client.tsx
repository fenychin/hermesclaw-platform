"use client";

/**
 * 【爆款参考库】浏览页（阶段 2.3）
 *
 * 对标 oumomo 爆款库：6 维筛选（platform / region / category / hookType /
 * capturedAt 时间窗 / views 热度门槛）+ 排序（热度分/播放量/互动率/发布/采集）+ 分页。
 * 空库时可一键注入示例数据（source=SIMULATED，阶段 2.2 摄入 API）。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Flame, RotateCcw, ChevronLeft, ChevronRight,
  Sparkles, Loader2, AlertTriangle, Copy,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from "@/components/ui/select";
import { useUser } from "@/hooks/use-user";
import { REPLICA_PREFILL_KEY, type ReplicaPrefillPayload } from "@/lib/growth-constants";
import { HotReferenceVideoCard } from "@/components/growth/hot-reference-video-card";
import { HotReferenceDetailModal } from "@/components/growth/hot-reference-detail-modal";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

// ══════════════════════════════════════════════════════════════
// 类型与常量
// ══════════════════════════════════════════════════════════════

interface LibraryData {
  total: number;
  page: number;
  pageSize: number;
  items: HotReferenceListItem[];
}

const PLATFORM_OPTIONS = [
  { value: "TIKTOK", label: "TikTok" },
  { value: "YOUTUBE_SHORTS", label: "YouTube Shorts" },
  { value: "REELS", label: "Reels" },
];
const REGION_OPTIONS = ["US", "UK", "DE", "SEA", "JP", "KR"].map((r) => ({ value: r, label: r }));
const CATEGORY_OPTIONS = ["cleaning", "kitchen", "tools", "general"].map((c) => ({ value: c, label: c }));
const HOOK_OPTIONS = ["反常识开场", "数据冲击", "痛点直击", "悬念反转", "对比测评"].map((h) => ({ value: h, label: h }));
const WINDOW_OPTIONS = [
  { value: "7", label: "近 7 天" },
  { value: "14", label: "近 14 天" },
  { value: "30", label: "近 30 天" },
  { value: "0", label: "全部" },
];
const SORT_OPTIONS = [
  { value: "trendScore", label: "热度分" },
  { value: "views", label: "播放量" },
  { value: "engagementRate", label: "互动率" },
  { value: "publishedAt", label: "发布时间" },
  { value: "capturedAt", label: "采集时间" },
];

const PAGE_SIZE = 24;

// ══════════════════════════════════════════════════════════════
// 工具
// ══════════════════════════════════════════════════════════════

/** 卡片 → 复刻：记一次发起（keepalive，导航后仍送达）→ 写预填 → 跳转内容工厂 */
function replicaToFactory(item: HotReferenceListItem) {
  const payload: ReplicaPrefillPayload = {
    platform: item.platform,
    videoId: item.videoId,
    sourceUrl: item.sourceUrl,
    title: item.title,
    hookType: item.hookType,
    category: item.category,
    region: item.region,
    trendScore: item.trendScore,
  };
  sessionStorage.setItem(REPLICA_PREFILL_KEY, JSON.stringify(payload));
  // 复刻热度回填（2.5）：replicaCount+1；失败不阻断跳转
  fetch("/api/growth/factory/library/replica", {
    method: "POST",
    keepalive: true,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": useUser.getState().workspaceId,
    },
    body: JSON.stringify({ platform: item.platform, videoId: item.videoId, outcome: "initiated" }),
  }).catch(() => undefined);
  window.location.href = "/growth";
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

// ══════════════════════════════════════════════════════════════
// 页面
// ══════════════════════════════════════════════════════════════

export default function LibraryClient() {
  // 6 维筛选
  const [platform, setPlatform] = useState("all");
  const [region, setRegion] = useState("all");
  const [category, setCategory] = useState("all");
  const [hookType, setHookType] = useState("all");
  const [windowDays, setWindowDays] = useState("0");
  const [minViews, setMinViews] = useState("");
  // 排序 + 分页
  const [sort, setSort] = useState("trendScore");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<LibraryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [selected, setSelected] = useState<HotReferenceListItem | null>(null);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (platform !== "all") params.set("platform", platform);
    if (region !== "all") params.set("region", region);
    if (category !== "all") params.set("category", category);
    if (hookType !== "all") params.set("hookType", hookType);
    if (windowDays !== "0") params.set("windowDays", windowDays);
    if (minViews.trim() && Number(minViews) > 0) params.set("minViews", minViews.trim());
    params.set("sort", sort);
    params.set("order", order);
    params.set("page", String(page));
    params.set("pageSize", String(PAGE_SIZE));
    return params.toString();
  }, [platform, region, category, hookType, windowDays, minViews, sort, order, page]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await libraryFetch<LibraryData>(`/api/growth/factory/library?${query}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  // 筛选变化重置到第 1 页
  const resetPage = () => setPage(1);
  const resetAll = () => {
    setPlatform("all"); setRegion("all"); setCategory("all");
    setHookType("all"); setWindowDays("0"); setMinViews("");
    setSort("trendScore"); setOrder("desc"); setPage(1);
  };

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

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex h-full flex-col">
      {/* 头部 */}
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <Flame className="size-5 text-warning" />
              爆款参考库
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              按平台 / 地区 / 类目 / 钩子 / 时间窗 / 热度筛选，找对标再复刻
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => (window.location.href = "/growth")}>
            返回内容工厂
          </Button>
        </div>
      </div>

      {/* 6 维筛选 + 排序 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-6 py-3">
        <Select value={platform} onValueChange={(v) => { setPlatform(v ?? "all"); resetPage(); }}>
          <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部平台</SelectItem>
            {PLATFORM_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>

        <Select value={region} onValueChange={(v) => { setRegion(v ?? "all"); resetPage(); }}>
          <SelectTrigger className="w-[110px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部地区</SelectItem>
            {REGION_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>

        <Select value={category} onValueChange={(v) => { setCategory(v ?? "all"); resetPage(); }}>
          <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部类目</SelectItem>
            {CATEGORY_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>

        <Select value={hookType} onValueChange={(v) => { setHookType(v ?? "all"); resetPage(); }}>
          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部钩子</SelectItem>
            {HOOK_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>

        <Select value={windowDays} onValueChange={(v) => { setWindowDays(v ?? "0"); resetPage(); }}>
          <SelectTrigger className="w-[110px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {WINDOW_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>

        <Input
          className="w-[130px]"
          placeholder="最低播放量"
          inputMode="numeric"
          value={minViews}
          onChange={(e) => { setMinViews(e.target.value.replace(/\D/g, "")); resetPage(); }}
        />

        <div className="ml-auto flex items-center gap-2">
          <Select value={sort} onValueChange={(v) => { setSort(v ?? "trendScore"); resetPage(); }}>
            <SelectTrigger className="w-[120px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button
            variant="outline" size="sm"
            onClick={() => setOrder((o) => (o === "desc" ? "asc" : "desc"))}
            title={order === "desc" ? "降序（点击切换升序）" : "升序（点击切换降序）"}
          >
            {order === "desc" ? "↓" : "↑"}
          </Button>
          <Button variant="ghost" size="sm" onClick={resetAll}>
            <RotateCcw className="mr-1 size-3.5" /> 重置
          </Button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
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
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-muted-foreground">
            <Sparkles className="size-8 text-muted-foreground/50" />
            <p>当前筛选条件下暂无爆款记录</p>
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

            {/* 分页 */}
            <div className="mt-5 flex items-center justify-between text-sm text-muted-foreground">
              <span>共 {data.total} 条 · 第 {data.page}/{totalPages} 页</span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  <ChevronLeft className="size-4" /> 上一页
                </Button>
                <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  下一页 <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </>
        )}

        <HotReferenceDetailModal
          item={selected}
          open={!!selected}
          onClose={() => setSelected(null)}
          onGenerate={(item) => replicaToFactory(item)}
        />
      </div>
    </div>
  );
}
