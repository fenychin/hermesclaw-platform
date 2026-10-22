"use client";

/**
 * /growth 营销工作室新首页（图1 布局）
 *
 * 自上而下四段：
 *   1. Hero —— 居中大标题「将任何产品转化为可直接发布的内容」
 *   2. 灵感区 —— 【已冻结隐藏】爆款参考视频横滑（能力暂未实现，由 SHOW_INSPIRATION 开关保留）
 *   3. 灵感输入栏（StudioComposer）—— 图像/视频竖向切换 + 描述 + 比例/产品/头像 + 「开始」
 *      点「开始」滚动到模板画廊；已选 brief（描述/产品/头像/比例）预填进复刻弹窗；
 *      下方「或从这里开始」两张快捷卡片 → 病毒广告改编（图3）/ 产品链接一键视频（图4）
 *   4. 浏览模板 —— 分类 chips + 模板大图网格 → 点卡片打开复刻弹窗（图5）
 *
 * 交互减法原则：用户只做两个关键决策（选入口、按生成/导出），其余交给 Agent
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronRight, FlameIcon, HeartIcon, Image as ImageIcon, Layers, LinkIcon, SparklesIcon, VideoIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { createStudioRun } from "@/components/studio/client";
import { contentFactoryFetch, toJsonArray } from "@/components/content-factory/client";
import {
  refUrl,
  useMarketingReference,
  type ReferenceItem,
} from "@/hooks/use-marketing-reference";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";
import { HotReferenceVideoCard } from "@/components/growth/hot-reference-video-card";
import {
  TemplateRunDialog,
  type StudioTemplateLite,
} from "@/components/studio/template-run-dialog";
import { ViralAdDialog } from "@/components/studio/viral-ad-dialog";
import { ProductLinkDialog } from "@/components/studio/product-link-dialog";
import { ResultDialog } from "@/components/studio/result-dialog";
import {
  categoryLabel,
  categoryTab,
  templateTab,
  TEMPLATE_CATEGORY_META,
  type StudioRunResult,
  type StudioTemplateRunContext,
} from "@/components/studio/client";
import {
  EMPTY_BRIEF,
  StudioComposer,
  type GalleryTab,
  type StudioBrief,
  type UploadScope,
  type MediaInitialTab,
} from "@/components/studio/studio-composer";

const ASSET_FILE_URL = (assetId: string) =>
  `/api/content-factory/assets/${encodeURIComponent(assetId)}/file`;

/**
 * 视口门控自动播放视频卡（2026-10-06 第二轮卡顿修复）
 *
 * 首轮 hover-to-play 方案因「用户视觉感知不足」被否决，恢复自动播放；
 * 但旧版卡顿的根源是整页 25 个视频卡不分屏内外全部 autoPlay（并发全量
 * 下载 + 解码）。本组件用 IntersectionObserver 做视口门控：
 *   - 滚入视口（≥25% 可见）→ 挂载 src 自动播放（muted 经 ref 强制，绕过
 *     Chrome 对 React muted attribute 的 autoplay 策略误判）；
 *   - 滚出视口 → 暂停、归零并卸载 src（释放解码器与网络，poster 保帧）；
 *   - 并发播放数天然被视口大小限制（一屏 4~10 张），不再随画廊总量增长。
 */
function InViewAutoplayVideo({
  src,
  poster,
  className,
}: {
  src: string;
  poster?: string;
  className?: string;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setInView(entry.isIntersecting);
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (inView) {
      el.muted = true;
      el.defaultMuted = true;
      void el.play()?.catch(() => {});
    } else {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // metadata 未加载时 currentTime 不可写，忽略
      }
    }
  }, [inView]);

  return (
    <video
      ref={videoRef}
      src={inView ? src : undefined}
      poster={poster}
      muted
      loop
      playsInline
      preload="metadata"
      className={className}
    />
  );
}

interface TemplateRow extends StudioTemplateLite {
  code: string;
  status: string;
  channels: unknown;
  requiredSlots: unknown;
  outputContract: unknown;
}

interface LibraryResponse {
  items: HotReferenceListItem[];
  total: number;
}

const CATEGORY_CHIPS = [
  { key: "all", label: "全部" },
  ...Object.entries(TEMPLATE_CATEGORY_META).map(([key, meta]) => ({
    key,
    label: meta.label,
  })),
];

// 「从爆款中获取灵感」灵感区：现阶段相关能力暂未实现，先冻结隐藏（保留代码与样式以便恢复）。
// 后续实现后置为 true，即可恢复灵感区渲染与其爆款库数据拉取。
const SHOW_INSPIRATION = false;

export default function FactoryHomeClient() {
  const [templates, setTemplates] = useState<TemplateRow[] | null>(null);
  const [hotRefs, setHotRefs] = useState<HotReferenceListItem[] | null>(null);
  const [tab, setTab] = useState<GalleryTab>("image");
  const [category, setCategory] = useState("all");
  const [brief, setBrief] = useState<StudioBrief>(EMPTY_BRIEF);

  // 参考素材库：coverAssetId 缺失时的参考封面回填（待逐一替换为自产素材）
  const { manifest: refManifest, byCode: refByCode } = useMarketingReference();

  const [runTemplate, setRunTemplate] = useState<StudioTemplateLite | null>(null);
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  /** 「调整重现」上下文：结果面板一键带产品/头像/描述重开复刻弹窗（优先于 Command Bar 预填） */
  const [refineContext, setRefineContext] = useState<StudioTemplateRunContext | null>(null);
  const [viralOpen, setViralOpen] = useState(false);
  const [productLinkOpen, setProductLinkOpen] = useState(false);
  const [run, setRun] = useState<StudioRunResult | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  /** 统一结果对话框 · 无脚本链路上下文（{+}直生成 / 素材中心生成 tab 启动） */
  const [promptJobs, setPromptJobs] = useState<Array<{ id: string; jobType: string }> | undefined>(undefined);
  const [promptLabel, setPromptLabel] = useState<string | undefined>(undefined);

  const galleryRef = useRef<HTMLDivElement>(null);
  /** {+} 素材中心面板（直生成完成后自动打开「生成」tab） */
  const [mediaPanelOpen, setMediaPanelOpen] = useState(false);
  const [panelScope, setPanelScope] = useState<UploadScope>("recent");
  /** 素材中心初始 tab：直生成完成后定位「生成」tab（面板关闭即卸载，重开时重置为「上传」） */
  const [mediaInitialTab, setMediaInitialTab] = useState<MediaInitialTab>("upload");

  /** 画廊排序因子：复刻次数（生成任务数）与卡片点击量 */
  const [replicaCounts, setReplicaCounts] = useState<Record<string, number>>({});
  const [clickCounts, setClickCounts] = useState<Record<string, number>>({});
  /** 营销指引回流（闭环批次 C）：按归因聚合的模板表现分（转化/线索/曝光），排序最高因子 */
  const [performanceScores, setPerformanceScores] = useState<Record<string, { views: number; conversions: number; score: number }>>({});
  /** 收藏（落库 studio_template_favorites） */
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());

  // 画廊排序/收藏数据：复刻次数（生成任务聚合）+ 点击量 + 收藏 ID
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [statsRes, favRes] = await Promise.all([
          contentFactoryFetch<{
            replicaCounts: Record<string, number>;
            clickCounts: Record<string, number>;
            performanceScores: Record<string, { views: number; conversions: number; score: number }>;
          }>("/api/growth/studio/gallery-stats"),
          contentFactoryFetch<{ templateIds: string[] }>("/api/growth/studio/favorites"),
        ]);
        if (cancelled) return;
        setReplicaCounts(statsRes.replicaCounts ?? {});
        setClickCounts(statsRes.clickCounts ?? {});
        setPerformanceScores(statsRes.performanceScores ?? {});
        setFavoriteIds(new Set(favRes.templateIds ?? []));
      } catch {
        // 统计/收藏加载失败不阻塞画廊
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 卡片点击量上报（fire-and-forget，不阻塞交互） */
  const trackClick = useCallback((templateId: string) => {
    setClickCounts((prev) => ({ ...prev, [templateId]: (prev[templateId] ?? 0) + 1 }));
    void contentFactoryFetch("/api/growth/studio/gallery-stats", {
      method: "POST",
      body: JSON.stringify({ templateId }),
    }).catch(() => undefined);
  }, []);

  /** 切换收藏（POST 落库/取消） */
  const toggleFavorite = useCallback((templateId: string) => {
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      if (next.has(templateId)) next.delete(templateId);
      else next.add(templateId);
      void contentFactoryFetch("/api/growth/studio/favorites", {
        method: "POST",
        body: JSON.stringify({ templateId }),
      })
        .then((res: unknown) => {
          const data = (res as { favorited?: boolean })?.favorited;
          if (data === false) next.delete(templateId);
        })
        .catch(() => undefined);
      return next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      contentFactoryFetch<TemplateRow[]>("/api/content-factory/templates?status=published"),
      SHOW_INSPIRATION
        ? contentFactoryFetch<LibraryResponse>(
            "/api/growth/factory/library?sort=trendScore&pageSize=8",
          ).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([templateRows, library]) => {
        if (cancelled) return;
        setTemplates(templateRows);
        setHotRefs(library?.items ?? []);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setTemplates([]);
          setHotRefs([]);
          toast.error(err instanceof Error ? err.message : "加载失败，请刷新重试");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visibleTemplates = useMemo(() => {
    const rows = templates ?? [];
    return rows.filter((row) => {
      // 精准配对：按 outputContract.deliverables 判定媒介形态（图像/视频）
      const tabMatch = templateTab(row) === tab;
      const categoryMatch = category === "all" || row.category === category;
      return tabMatch && categoryMatch;
    });
  }, [templates, tab, category]);

  /** 参考素材类目 → 模板类目归口（224 条全部归纳进画廊 chips） */
  const REF_CATEGORY_TO_TEMPLATE: Record<string, string> = {
    "Product shot": "product_shot",
    Marketplace: "product_shot",
    Ad: "ad_image",
    Poster: "ad_image",
    "Product motion": "ugc_video",
    "UGC video": "founder_ip",
    未分类: "product_shot",
  };

  type GalleryItem =
    | { kind: "template"; row: TemplateRow; reference: ReferenceItem | null }
    | { kind: "style"; item: ReferenceItem; category: string };

  /** 画廊合并数据源：模板合同 + 参考素材库 styles 全量（presets 经模板卡展示，不重复） */
  const galleryItems = useMemo<GalleryItem[]>(() => {
    const items: GalleryItem[] = (templates ?? []).map((row) => ({
      kind: "template" as const,
      row,
      reference: refByCode.get(row.code) ?? null,
    }));
    for (const item of refManifest?.items ?? []) {
      if (item.group !== "styles" || !item.file) continue;
      // 已转为复刻模板的参考素材由模板卡承载（避免同一素材双卡重复）
      if (item.templateCodes?.length || item.templateCode) continue;
      items.push({
        kind: "style" as const,
        item,
        category: REF_CATEGORY_TO_TEMPLATE[item.category ?? "未分类"] ?? "product_shot",
      });
    }
    return items;
  }, [templates, refManifest, refByCode]);

  /** 每日轮换种子（按天变化，同一天内排序稳定） */
  const daySeed = Math.floor(Date.now() / 86_400_000);
  const dailyHash = useCallback(
    (id: string) => {
      let hash = daySeed;
      for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
      return Math.abs(hash);
    },
    [daySeed],
  );

  /**
   * 画廊排序（全部类目下视频/图像混合显示）：
   * 复刻次数（生成任务数）优先 → 点击量 → 每日轮换（daySeed 哈希，每天自动换一批前排）
   */
  const visibleGalleryItems = useMemo(() => {
    return galleryItems
      .filter((item) => {
        const templateId =
          item.kind === "template" ? item.row.id : (item.item.templateCode ?? item.item.file ?? "");
        if (category === "favorites") return templateId ? favoriteIds.has(templateId) : false;
        if (category === "all") return true;
        const cat = item.kind === "template" ? item.row.category : item.category;
        return cat === category;
      })
      .sort((a, b) => {
        const idA = a.kind === "template" ? a.row.id : (a.item.templateCode ?? a.item.file ?? "");
        const idB = b.kind === "template" ? b.row.id : (b.item.templateCode ?? b.item.file ?? "");
        // 营销指引回流因子（闭环批次 C）：真实表现分最高优先
        const perfDiff =
          (performanceScores[idB]?.score ?? 0) - (performanceScores[idA]?.score ?? 0);
        if (perfDiff !== 0) return perfDiff;
        const replicaDiff = (replicaCounts[idB] ?? 0) - (replicaCounts[idA] ?? 0);
        if (replicaDiff !== 0) return replicaDiff;
        const clickDiff = (clickCounts[idB] ?? 0) - (clickCounts[idA] ?? 0);
        if (clickDiff !== 0) return clickDiff;
        return dailyHash(idA) - dailyHash(idB);
      });
  }, [galleryItems, category, favoriteIds, replicaCounts, clickCounts, performanceScores, dailyHash]);

  // 2026-10-06 管理员反馈修订：上一轮「按素材文件去重」会让共用参考素材的
  // 模板卡退化为空占位卡（12 个素材被多模板共用），视觉感知更差 —— 撤销
  // 渲染层去重，共用素材的模板卡与其他卡一致正常显示参考（自动播放由
  // InViewAutoplayVideo 的视口门控保证资源可控）。

  const handleBriefChange = useCallback((patch: Partial<StudioBrief>) => {
    setBrief((prev) => ({ ...prev, ...patch }));
  }, []);
  /** 「开始」= 直生成输出结果按钮：prompt + 所选模型/风格/分辨率/数量直接出图/视频 */
  const [startBusy, setStartBusy] = useState(false);
  const handleStart = useCallback(async () => {
    const desc = brief.description.trim();
    if (!desc) {
      toast.info("请先描述你想创作的内容，再点「开始」生成");
      return;
    }
    setStartBusy(true);
    try {
      const isVideo = tab === "video";
      const run = await createStudioRun({
        mode: "prompt",
        description: desc,
        jobType: isVideo ? "video" : "image",
        modelId: isVideo ? brief.videoModelId : brief.modelId,
        imageCount: brief.imageCount,
        resolution: brief.resolution,
        styleName: brief.styleName ?? undefined,
        durationSec: isVideo ? brief.durationSec : undefined,
        aspectRatio: brief.aspectRatio,
      });
      toast.success(`已提交生成 ${run.shotCount} 个作品 · 结果将在对话框内交付`);
      setPromptJobs(undefined);
      setPromptLabel(undefined);
      setRun(run);
      setResultOpen(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "生成提交失败，请稍后再试");
    } finally {
      setStartBusy(false);
    }
  }, [brief, tab]);

  const openTemplate = useCallback((row: StudioTemplateLite) => {
    setRunTemplate(row);
    setRunDialogOpen(true);
  }, []);

  const handleRunCreated = useCallback((result: StudioRunResult) => {
    setRun(result);
    setResultOpen(true);
  }, []);

  const handleNewRun = useCallback(() => {
    setResultOpen(false);
    setRun(null);
    galleryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  /** {+} 素材中心生成 tab → 在统一结果对话框中集中查看（判优/抽卡/保存发布） */
  const handleOpenResults = useCallback(
    (jobs: Array<{ id: string; jobType: string }>, label: string) => {
      setMediaPanelOpen(false);
      setPromptJobs(jobs);
      setPromptLabel(label);
      setRun({
        campaignId: "",
        campaignStatus: "",
        briefId: "",
        briefAngle: label,
        scriptId: "",
        scriptStatus: "approved",
        shotCount: jobs.length,
        generatable: true,
        blockers: [],
        alternativeBriefs: [],
      });
      setResultOpen(true);
    },
    [],
  );

  /** 「调整重现」：关闭结果面板，带复刻上下文重开复刻弹窗（图生图闭环回路） */
  const handleRefine = useCallback(
    (current: StudioRunResult) => {
      setResultOpen(false);
      setRun(null);
      const ctx = current.runContext;
      if (ctx?.mode === "template") {
        const row = templates?.find((template) => template.id === ctx.templateId);
        if (row) {
          setRunTemplate(row);
          setRefineContext(ctx);
          setRunDialogOpen(true);
          return;
        }
      }
      // 上下文缺失（病毒改编/产品链接 run 或模板已下架）→ 回画廊重新选择
      galleryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [templates],
  );

  /**
   * 品牌系统素材（{+} 知识库品牌系统）真实注入通道：
   * 后端 studio-run-service 将 description「作为意图说明注入策略与参考解析」，
   * 选中品牌资产时把品牌上下文组合进 description 预填，随 Run 进入生成链路。
   */
  const composedDescription = useMemo(() => {
    const desc = brief.description.trim();
    if (!brief.brandAssetTitle) return desc || undefined;
    const brandLine = `[品牌系统] ${brief.brandAssetTitle}`;
    return desc ? `${brandLine}\n${desc}` : brandLine;
  }, [brief.description, brief.brandAssetTitle]);

  return (
    <div className="mx-auto flex w-full flex-col gap-32 px-4 py-10">
      {/* ── 1. Hero ─────────────────────────────────────────────── */}
      <section className="flex flex-col items-center gap-3 text-center">
        <Badge variant="outline" className="gap-1.5 px-3 py-1">
          <SparklesIcon className="size-3.5 text-brand" />
          营销工作室
        </Badge>
        <h1 className="font-heading max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          将任何产品转化为
          <br />
          可直接发布的内容
        </h1>
        <p className="max-w-xl text-sm text-muted-foreground sm:text-base">
          选一个模板 → 换上你的产品 → Agent 自动完成脚本、分镜与成片。
          你只需要在「生成」与「导出」两处确认。
        </p>
      </section>

      {/* ── 2. 灵感区（爆款参考横滑）—— 已冻结隐藏 ─────────────── */}
      {SHOW_INSPIRATION && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-medium">从爆款中获取灵感</h2>
            <span className="text-xs text-muted-foreground">悬浮预览 · 点击了解该风格对应的模板</span>
          </div>
          {hotRefs === null ? (
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="aspect-[9/16] w-36 shrink-0 rounded-lg" />
              ))}
            </div>
          ) : hotRefs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              爆款库暂无参考内容，可前往「爆款库」采集
            </p>
          ) : (
            <div className="scrollbar-none flex gap-3 overflow-x-auto pb-1">
              {hotRefs.map((item) => (
                <div key={item.id} className="w-36 shrink-0 sm:w-40">
                  <HotReferenceVideoCard item={item} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── 3. 灵感输入栏（StudioComposer） ─────────────────────── */}
      <section className="mx-auto w-full max-w-4xl space-y-3">
        <StudioComposer
          tab={tab}
          onTabChange={setTab}
          brief={brief}
          onBriefChange={handleBriefChange}
          templateCount={visibleTemplates.length}
          onStart={handleStart}
          startBusy={startBusy}
          mediaPanelOpen={mediaPanelOpen}
          onMediaPanelOpenChange={setMediaPanelOpen}
          panelScope={panelScope}
          onPanelScopeChange={setPanelScope}
          mediaInitialTab={mediaInitialTab}
          onOpenResults={handleOpenResults}
        />

        {/* 或从这里开始：病毒广告改编（图3）/ 产品链接一键视频（图4） */}
        <div className="flex items-center gap-3 pt-1">
          <div className="h-px flex-1 bg-border" />
          <span className="text-xs text-muted-foreground">或从这里开始</span>
          <div className="h-px flex-1 bg-border" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setViralOpen(true)}
            className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-4 text-left transition-all hover:-translate-y-0.5 hover:border-brand/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <FlameIcon className="size-4 text-brand" />
              病毒广告改编
            </span>
            <span className="text-xs text-muted-foreground">
              粘贴一条爆款广告，Agent 用同样的噱头与节奏推销你的产品
            </span>
          </button>
          <button
            type="button"
            onClick={() => setProductLinkOpen(true)}
            className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-4 text-left transition-all hover:-translate-y-0.5 hover:border-brand/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <LinkIcon className="size-4 text-brand" />
              一键视频广告
            </span>
            <span className="text-xs text-muted-foreground">
              只需产品链接，直接产出 TikTok / Reels / Shorts 素材
            </span>
          </button>
        </div>
      </section>

      {/* ── 4. 浏览模板 ─────────────────────────────────────────── */}
      <section ref={galleryRef} className="scroll-mt-6 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCategory("favorites")}
            className={cn(
              "flex items-center gap-1 rounded-full border px-3.5 py-1 text-sm transition-colors",
              category === "favorites"
                ? "border-brand bg-brand/10 font-medium text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <HeartIcon className={cn("size-3.5", category === "favorites" && "fill-current text-brand")} />
            收藏
            {favoriteIds.size > 0 ? (
              <span className="text-[10px] tabular-nums text-muted-foreground">{favoriteIds.size}</span>
            ) : null}
          </button>
          {CATEGORY_CHIPS.map((chip) => {
            const active = category === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setCategory(chip.key)}
                className={cn(
                  "rounded-full border px-3.5 py-1 text-sm transition-colors",
                  active
                    ? "border-brand bg-brand/10 font-medium text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {chip.label}
              </button>
            );
          })}
          {/* 模板库入口：查看全部模板合同 / 参考素材库 */}
          <a
            href="/growth/templates"
            className="ml-auto flex items-center gap-1 rounded-full border border-border px-3.5 py-1 text-sm text-muted-foreground transition-colors hover:border-brand/50 hover:text-foreground"
          >
            <Layers className="size-3.5" />
            模板库
            <ChevronRight className="size-3.5" />
          </a>
        </div>

        {templates === null ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7">
            {Array.from({ length: 14 }).map((_, index) => (
              <Skeleton key={index} className="aspect-[3/4] rounded-lg" />
            ))}
          </div>
        ) : visibleGalleryItems.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
            {category === "favorites"
              ? "暂无收藏模板：点击卡片左上角 ♡ 收藏，即可在这里快速调用"
              : `「${category === "all" ? "全部" : categoryLabel(category)}」暂无内容`}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7">
            {visibleGalleryItems.map((item) => {
              if (item.kind === "style") {
                const styleItem = item.item;
                const mappedTemplate = styleItem.templateCode
                  ? (templates ?? []).find((row) => row.code === styleItem.templateCode)
                  : undefined;
                return (
                  <button
                    key={`style/${styleItem.file}`}
                    type="button"
                    title={`${styleItem.name} · ${styleItem.category ?? ""}${mappedTemplate ? " · 点击复刻" : " · 点击选为风格"}`}
                    onClick={() => {
                      if (mappedTemplate) {
                        trackClick(mappedTemplate.id);
                        openTemplate(mappedTemplate);
                        return;
                      }
                      handleBriefChange({
                        styleName: styleItem.name,
                        styleFile: styleItem.file,
                        styleCategory: styleItem.category,
                      });
                      toast.success(`已选风格：${styleItem.name}`);
                    }}
                    className="group flex flex-col overflow-hidden rounded-lg border border-border bg-card text-left transition-all hover:-translate-y-0.5 hover:border-brand/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="relative aspect-[3/4] w-full overflow-hidden bg-muted">
                      {styleItem.videoFile ? (
                        <InViewAutoplayVideo
                          src={refUrl(styleItem.videoFile)}
                          poster={styleItem.file ? refUrl(styleItem.file) : undefined}
                          className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={refUrl(styleItem.file ?? "")}
                          alt={styleItem.name}
                          loading="lazy"
                          className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      )}
                      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent p-2 pt-6">
                        <Badge variant="outline" className="border-white/30 bg-black/30 text-[10px] text-white/90">
                          参考
                        </Badge>
                        <span className="text-[10px] text-white/80">{styleItem.category}</span>
                      </div>
                    </div>
                    <div className="p-2">
                      <p className="line-clamp-1 text-xs font-medium">{styleItem.name}</p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        {mappedTemplate ? "点击复刻" : "点击选为风格"}
                      </p>
                    </div>
                  </button>
                );
              }
              const row = item.row;
              const coverId = row.coverAssetId;
              const reference = item.reference;
              // 次级参考映射只渲染静态封面帧（2026-10-06 重复显示治理）：
              // manifest 中仍共享素材的模板（templateCodes[0] 之外的次级 code，
              // 素材池 224 < 模板 230 的硬缺口），相邻主模板播视频、本卡定格，
              // 动静可区分；素材池补齐后随 manifest 重映射自然消失
              const isPrimaryReference =
                !reference?.templateCodes?.length ||
                reference.templateCodes[0] === row.code;
              const videoFile = isPrimaryReference
                ? reference?.videoFile
                : undefined;
              return (
                <div
                  key={row.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    trackClick(row.id);
                    openTemplate(row);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      trackClick(row.id);
                      openTemplate(row);
                    }
                  }}
                  className="group flex cursor-pointer flex-col overflow-hidden rounded-lg border border-border bg-card text-left transition-all hover:-translate-y-0.5 hover:border-brand/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="relative aspect-[3/4] w-full overflow-hidden bg-muted">
                    <button
                      type="button"
                      aria-label={favoriteIds.has(row.id) ? "取消收藏" : "收藏模板"}
                      title={favoriteIds.has(row.id) ? "取消收藏" : "收藏模板"}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleFavorite(row.id);
                      }}
                      className={cn(
                        "absolute left-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded-full bg-background/80 transition-colors hover:bg-background",
                        favoriteIds.has(row.id) ? "text-rose-500" : "text-muted-foreground",
                      )}
                    >
                      <HeartIcon
                        className={cn("size-3.5", favoriteIds.has(row.id) && "fill-current")}
                      />
                    </button>
                    {coverId ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={ASSET_FILE_URL(coverId)}
                        alt={row.name}
                        loading="lazy"
                        className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : videoFile ? (
                      <InViewAutoplayVideo
                        src={refUrl(videoFile)}
                        poster={reference?.file ? refUrl(reference.file) : undefined}
                        className="absolute inset-0 size-full object-cover"
                      />
                    ) : reference?.file ? (
                      // 参考封面（marketing-reference 本地素材，待替换）
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={refUrl(reference.file)}
                        alt={row.name}
                        loading="lazy"
                        className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="absolute inset-0 flex items-center justify-center">
                        {tab === "image" ? (
                          <ImageIcon className="size-8 text-muted-foreground/40" />
                        ) : (
                          <VideoIcon className="size-8 text-muted-foreground/40" />
                        )}
                      </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent p-2 pt-6">
                      <Badge variant="secondary" className="text-[10px]">
                        {categoryLabel(row.category)}
                      </Badge>
                      {!coverId && reference?.file ? (
                        <Badge
                          variant="outline"
                          className="border-white/30 bg-black/30 text-[10px] text-white/90"
                        >
                          参考
                        </Badge>
                      ) : null}
                      {videoFile ? <VideoIcon className="size-3 text-white/80" /> : null}
                      {(performanceScores[row.id]?.conversions ?? 0) > 0 ? (
                        <span className="rounded bg-brand px-1 py-px text-[9px] font-medium text-white">
                          高转化
                        </span>
                      ) : null}
                      {row.aspectRatio ? (
                        <span className="text-[10px] text-white/80">{row.aspectRatio}</span>
                      ) : null}
                      {row.durationSec ? (
                        <span className="text-[10px] text-white/80">{row.durationSec}s</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="p-2">
                    <p className="line-clamp-1 text-xs font-medium">{row.name}</p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">
                      {toJsonArray(row.requiredSlots).length} 个必填位 · 点击复刻
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── 弹窗层：模板复刻（图5）+ 病毒广告改编（图3）+ 产品链接（图4）+ 结果交付（图2） ── */}
      <TemplateRunDialog
        template={runTemplate}
        open={runDialogOpen}
        onOpenChange={(next) => {
          setRunDialogOpen(next);
          if (!next) setRefineContext(null);
        }}
        onRunCreated={handleRunCreated}
        moreTemplates={templates ?? []}
        onSelectTemplate={(row) => setRunTemplate(row)}
        initialDescription={refineContext?.description ?? composedDescription}
        initialProductId={refineContext?.productId ?? brief.productId ?? ""}
        initialAvatarAssetId={refineContext?.avatarAssetId ?? brief.avatarAssetId ?? ""}
        initialAspectRatio={brief.aspectRatio}
        initialModelId={tab === "image" ? brief.modelId : brief.videoModelId}
        initialImageCount={brief.imageCount}
        initialResolution={brief.resolution}
        initialStyleName={brief.styleName ?? undefined}
        initialDurationSec={brief.durationSec}
      />
      <ViralAdDialog
        open={viralOpen}
        onOpenChange={setViralOpen}
        onRunCreated={handleRunCreated}
        initialDescription={composedDescription}
        initialProductId={brief.productId ?? ""}
        initialAspectRatio={brief.aspectRatio}
      />
      <ProductLinkDialog
        open={productLinkOpen}
        onOpenChange={setProductLinkOpen}
        onRunCreated={handleRunCreated}
        initialDescription={composedDescription}
        initialAspectRatio={brief.aspectRatio}
      />
      <ResultDialog
        run={run}
        open={resultOpen}
        onOpenChange={(next) => {
          setResultOpen(next);
          if (!next) {
            setPromptJobs(undefined);
            setPromptLabel(undefined);
          }
        }}
        onNewRun={handleNewRun}
        onRefine={handleRefine}
        promptJobs={promptJobs}
        contextLabel={promptLabel}
        modelId={brief.modelId}
        videoModelId={brief.videoModelId}
        imageCount={brief.imageCount}
        resolution={brief.resolution}
        styleName={brief.styleName ?? undefined}
        durationSec={brief.durationSec}
        aspectRatio={brief.aspectRatio}
      />
    </div>
  );
}
