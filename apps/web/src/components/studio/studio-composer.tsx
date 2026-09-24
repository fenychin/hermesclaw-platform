"use client";

/**
 * 营销工作室 · 灵感输入栏（Studio Composer）
 *
 * 形态对标 higgsfield Marketing Studio 的对话框：
 *   ┌──┐ ┌──────────────────────────────────────────────────────┐
 *   │图│ │ 描述一下你想创作什么……                                │
 *   │像│ │                                                      │
 *   │  │ │ [+][比例][引擎][分辨率][时长][数量]   [产品][头像][开始] │
 *   └──┘ └──────────────────────────────────────────────────────┘
 *
 * 决策边界（延续「用户只做关键决策」）：
 *   - 真控件（后端 studio-run-service 实际接收）：描述 / 比例 / 产品 / 头像；
 *   - 只读透明展示：引擎、分辨率、时长、数量 —— Agent 依据模板与素材自动决定，
 *     故不做可点选的假控件，仅以只读芯片 + tooltip 说明。
 * 配色沿用设计系统（--brand 紫做主 CTA），不引入新 token。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CloudUploadIcon,
  CropIcon,
  HashIcon,
  HeartIcon,
  Image as ImageIcon,
  DownloadIcon,
  Loader2Icon,
  MinusIcon,
  MonitorIcon,
  PackageIcon,
  PaletteIcon,
  PlusIcon,
  Search as SearchIcon,
  SparklesIcon,
  VideoIcon,
  BrushIcon,
  SearchIcon as StyleSearchIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { apiClient } from "@/lib/api-client";
import type { BrandAssetView } from "@/lib/knowledge-types";
import {
  DEFAULT_STUDIO_IMAGE_MODEL_ID,
  DEFAULT_STUDIO_VIDEO_MODEL_ID,
  estimateCredits,
  estimateVideoCredits,
  findStudioImageModel,
  findStudioVideoModel,
  STUDIO_IMAGE_COUNT_OPTIONS,
  STUDIO_IMAGE_MODELS,
  STUDIO_VIDEO_MODELS,
  STUDIO_VIDEO_DURATION_OPTIONS,
  type StudioResolution,
} from "@/lib/studio-models";
import { STYLE_MEDIUM_GROUPS } from "@/lib/studio-styles";
import { refUrl, useMarketingReference } from "@/hooks/use-marketing-reference";
import { contentFactoryFetch, type Asset, type Product } from "@/components/content-factory/client";
import type { StudioAspectRatio } from "./client";

export type GalleryTab = "image" | "video";

/** {+} 素材中心「上传」tab 的数据范围：媒体（最近/全部）+ 产品 / 头像 / 品牌 三个独立数据列表 */
export type UploadScope = "recent" | "all" | "products" | "avatars" | "brand";

/** composer 已选 brief：由首页持有，用于预填三个复刻弹窗 */
export interface StudioBrief {
  description: string;
  aspectRatio: StudioAspectRatio;
  productId: string | null;
  productName: string | null;
  avatarAssetId: string | null;
  avatarAssetName: string | null;
  /** 知识库品牌系统素材（/api/knowledge/brand）：品牌上下文随 description 注入策略与参考解析 */
  brandAssetId: string | null;
  brandAssetTitle: string | null;
  /** 出图模型（图像 tab，Command Bar 模型选择器）：官方指导价积分制见 lib/studio-models */
  modelId: string;
  /** 每镜头出图数量 1-4（图像 tab） */
  imageCount: number;
  /** 输出分辨率质量档（1K/2K/4K） */
  resolution: StudioResolution;
  /** 已选风格（素材库 styles 目录）：名称/封面/类目，随生成链路 providerOptions 留痕 */
  styleName: string | null;
  styleFile: string | null;
  styleCategory: string | null;
  /** 视频模型（视频 tab，Command Bar 模型选择器）：官方指导价积分制见 lib/studio-models */
  videoModelId: string;
  /** 视频单条成片时长（秒，视频 tab 时长选择器） */
  durationSec: number;
}

export const EMPTY_BRIEF: StudioBrief = {
  description: "",
  aspectRatio: "9:16",
  productId: null,
  productName: null,
  avatarAssetId: null,
  avatarAssetName: null,
  brandAssetId: null,
  brandAssetTitle: null,
  modelId: DEFAULT_STUDIO_IMAGE_MODEL_ID,
  imageCount: 1,
  resolution: "2K",
  styleName: null,
  styleFile: null,
  styleCategory: null,
  videoModelId: DEFAULT_STUDIO_VIDEO_MODEL_ID,
  durationSec: 5,
};

const COMPOSER_TABS: Array<{ key: GalleryTab; label: string; icon: typeof ImageIcon }> = [
  { key: "image", label: "图像", icon: ImageIcon },
  { key: "video", label: "视频", icon: VideoIcon },
];

const ASPECT_RATIO_OPTIONS: Array<{
  value: StudioAspectRatio;
  label: string;
  hint: string;
}> = [
  { value: "9:16", label: "9:16", hint: "竖版 · 短视频 / 直播切片" },
  { value: "1:1", label: "1:1", hint: "方形 · 信息流广告" },
  { value: "16:9", label: "16:9", hint: "横版 · 官网 / 演示" },
  { value: "3:4", label: "3:4", hint: "竖版 · 详情页主图" },
  { value: "4:3", label: "4:3", hint: "横版 · 展示图" },
];

const ASSET_FILE_URL = (assetId: string) =>
  `/api/content-factory/assets/${encodeURIComponent(assetId)}/file`;

interface StudioComposerProps {
  tab: GalleryTab;
  onTabChange: (tab: GalleryTab) => void;
  brief: StudioBrief;
  onBriefChange: (patch: Partial<StudioBrief>) => void;
  /** 当前 tab 下可复刻模板数（CTA 副行真实值） */
  templateCount: number;
  onStart: () => void;
  /** 直生成提交中：禁用「开始」并显示 loading */
  startBusy?: boolean;
  /** {+} 素材中心面板开关与范围（受控于首页，直生成完成后自动打开）；缺省走内部状态 */
  mediaPanelOpen?: boolean;
  onMediaPanelOpenChange?: (open: boolean) => void;
  panelScope?: UploadScope;
  onPanelScopeChange?: (scope: UploadScope) => void;
}

export function StudioComposer({
  tab,
  onTabChange,
  brief,
  onBriefChange,
  templateCount,
  onStart,
  startBusy = false,
  mediaPanelOpen,
  onMediaPanelOpenChange,
  panelScope,
  onPanelScopeChange,
}: StudioComposerProps) {
  // 面板开关/范围：外部受控（factory-home 直生成后自动打开）或内部状态（独立使用/测试）
  const [internalPanelOpen, setInternalPanelOpen] = useState(false);
  const [internalScope, setInternalScope] = useState<UploadScope>("recent");
  const panelOpen = mediaPanelOpen ?? internalPanelOpen;
  const activeScope = panelScope ?? internalScope;
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (onMediaPanelOpenChange) onMediaPanelOpenChange(open);
      else setInternalPanelOpen(open);
    },
    [onMediaPanelOpenChange],
  );
  const changeScope = useCallback(
    (scope: UploadScope) => {
      if (onPanelScopeChange) onPanelScopeChange(scope);
      else setInternalScope(scope);
    },
    [onPanelScopeChange],
  );
  /** 已选参考的添加顺序（小图条按此顺序展示，只显示图不显示文件名） */
  const [refOrder, setRefOrder] = useState<Array<"avatar" | "product" | "brand">>([]);
  const rememberRef = useCallback((kind: "avatar" | "product" | "brand") => {
    setRefOrder((prev) => (prev.includes(kind) ? prev : [...prev, kind]));
  }, []);
  const forgetRef = useCallback((kind: "avatar" | "product" | "brand") => {
    setRefOrder((prev) => prev.filter((item) => item !== kind));
  }, []);

  /** 已选参考小图点击 → 打开素材中心并定位到对应列表 */
  const openMediaPanel = useCallback((scope: UploadScope) => {
    setPanelScope(scope);
    setPanelOpen(true);
  }, []);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const autoGrow = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, []);

  useEffect(() => {
    autoGrow();
  }, [autoGrow, brief.description]);

  const engineLabel = tab === "image" ? "营销工作室图片" : "营销工作室视频";
  const placeholder =
    tab === "image" ? "描述一下你想创作什么……" : "请描述一下你想制作的视频……";

  return (
    <div className="flex w-full items-stretch gap-2.5">
      {/* ── 左：图像 / 视频 竖向分段控件 ───────────────────────── */}
      <div
        role="group"
        aria-label="创作类型"
        className="flex w-[68px] shrink-0 flex-col gap-0.5 rounded-2xl border border-border bg-card p-1"
      >
        {COMPOSER_TABS.map((item) => {
          const Icon = item.icon;
          const active = item.key === tab;
          return (
            <button
              key={item.key}
              type="button"
              aria-pressed={active}
              onClick={() => onTabChange(item.key)}
              className={cn(
                "flex flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2.5 text-[11px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                active
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon className="size-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* ── 右：输入容器 ──────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col gap-2 rounded-2xl border border-border bg-card p-3 transition-colors focus-within:border-ring/60">
        {(() => {
          const thumbs = refOrder
            .map((kind) => {
              if (kind === "avatar" && brief.avatarAssetId) {
                return {
                  kind,
                  label: "出镜头像",
                  clear: () => {
                    onBriefChange({ avatarAssetId: null, avatarAssetName: null });
                    forgetRef("avatar");
                  },
                  node: (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={ASSET_FILE_URL(brief.avatarAssetId)}
                      alt=""
                      className="size-full object-cover"
                    />
                  ),
                };
              }
              if (kind === "product" && brief.productId) {
                return {
                  kind,
                  label: "推广产品",
                  clear: () => {
                    onBriefChange({ productId: null, productName: null });
                    forgetRef("product");
                  },
                  node: (
                    <span className="flex size-full items-center justify-center bg-muted">
                      <PackageIcon className="size-4 text-muted-foreground" />
                    </span>
                  ),
                };
              }
              if (kind === "brand" && brief.brandAssetId) {
                return {
                  kind,
                  label: "品牌素材",
                  clear: () => {
                    onBriefChange({ brandAssetId: null, brandAssetTitle: null });
                    forgetRef("brand");
                  },
                  node: (
                    <span className="flex size-full items-center justify-center bg-muted">
                      <PaletteIcon className="size-4 text-muted-foreground" />
                    </span>
                  ),
                };
              }
              return null;
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);
          if (thumbs.length === 0) return null;
          return (
            <div className="flex items-center gap-2 px-0.5">
              {thumbs.map((thumb) => (
                <div
                  key={thumb.kind}
                  className="group relative size-11 shrink-0 overflow-hidden rounded-lg border border-border"
                  title={thumb.label}
                >
                  {thumb.node}
                  <button
                    type="button"
                    aria-label={`移除${thumb.label}`}
                    onClick={thumb.clear}
                    className="absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <XIcon className="size-3.5 text-white" />
                  </button>
                </div>
              ))}
            </div>
          );
        })()}
        <textarea
          ref={textareaRef}
          rows={2}
          value={brief.description}
          onChange={(event) => onBriefChange({ description: event.target.value })}
          placeholder={placeholder}
          aria-label="创作描述"
          className="min-h-[52px] w-full resize-none bg-transparent px-1 text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {/* {+} 素材中心：直接弹面板（上传 / 生成 / 收藏 三 tab，图2 形态），避免下拉菜单选择综合征 */}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="添加素材来源"
            className="rounded-full"
            onClick={() => setPanelOpen(true)}
          >
            <PlusIcon className="size-4" />
          </Button>

          {/* 出图 / 视频模型（真控件，官方指导价积分制） */}
          {tab === "image" ? (
            <ModelPickerPopover
              value={brief.modelId}
              onChange={(modelId) => onBriefChange({ modelId })}
            />
          ) : (
            <VideoModelPickerPopover
              value={brief.videoModelId}
              onChange={(videoModelId) => onBriefChange({ videoModelId })}
            />
          )}

          <StylePickerPopover
            value={brief.styleName}
            valueFile={brief.styleFile}
            onChange={(style) =>
              onBriefChange({
                styleName: style?.name ?? null,
                styleFile: style?.file ?? null,
                styleCategory: style?.category ?? null,
              })
            }
          />

          <AspectRatioPopover
            value={brief.aspectRatio}
            onChange={(value) => onBriefChange({ aspectRatio: value })}
          />

          <ResolutionPickerPopover
            value={brief.resolution}
            onChange={(resolution) => onBriefChange({ resolution })}
          />

          {/* 图像 tab：数量 1-4（真控件，含预计积分）；视频 tab：数量自动 */}
          {tab === "image" ? (
            <CountPickerPopover
              modelId={brief.modelId}
              value={brief.imageCount}
              onChange={(imageCount) => onBriefChange({ imageCount })}
            />
          ) : (
            <CountStepperPill value={brief.imageCount} onChange={(imageCount) => onBriefChange({ imageCount })} />
          )}
          {tab === "video" ? (
            <DurationPickerPopover
              value={brief.durationSec}
              onChange={(durationSec) => onBriefChange({ durationSec })}
            />
          ) : null}

          {/* 主 CTA */}
          <Button
            variant="brand"
            size="lg"
            onClick={onStart}
            className="ml-auto h-14 min-w-[76px] flex-col gap-0 px-3.5"
          >
            <span className="text-sm font-semibold">开始</span>
            <span className="text-[10px] leading-tight text-brand-foreground/80">
              {templateCount} 个模板
            </span>
          </Button>
        </div>
      </div>

      {/* ── {+} 素材中心面板（上传 / 生成 / 收藏） ────────────────── */}
      <Dialog open={panelOpen} onOpenChange={setPanelOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto p-0 sm:max-w-3xl">
          <DialogTitle className="sr-only">素材中心</DialogTitle>
          <DialogDescription className="sr-only">
            上传媒体、查看生成结果与管理收藏
          </DialogDescription>
          <MediaSourcePanel
            key={activeScope}
            initialScope={activeScope}
            selectedProductId={brief.productId}
            selectedAvatarId={brief.avatarAssetId}
            selectedBrandId={brief.brandAssetId}
            onPickAvatarMedia={(asset) => {
              onBriefChange({ avatarAssetId: asset.id, avatarAssetName: asset.fileName });
              rememberRef("avatar");
              setPanelOpen(false);
              toast.success(`已设为出镜头像：${asset.fileName}`);
            }}
            onPickProduct={(product) => {
              onBriefChange({ productId: product.id, productName: product.name });
              rememberRef("product");
              setPanelOpen(false);
              toast.success(`已选推广产品：${product.name}`);
            }}
            onPickAvatar={(asset) => {
              onBriefChange({ avatarAssetId: asset.id, avatarAssetName: asset.fileName });
              rememberRef("avatar");
              setPanelOpen(false);
              toast.success(`已设为出镜头像：${asset.fileName}`);
            }}
            onPickBrand={(asset) => {
              onBriefChange({ brandAssetId: asset.assetId, brandAssetTitle: asset.title });
              rememberRef("brand");
              setPanelOpen(false);
              toast.success(`已选品牌系统素材：${asset.title}`);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ────────────────────────── 只读信息芯片 ────────────────────────── */

function InfoChip({
  icon: Icon,
  label,
  hint,
}: {
  icon: typeof ImageIcon;
  label: string;
  hint: string;
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              tabIndex={0}
              className="inline-flex h-7 cursor-default items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </span>
          }
        />
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/* ────────────────────────── 比例（真控件） ────────────────────────── */

function AspectRatioPopover({
  value,
  onChange,
}: {
  value: StudioAspectRatio;
  onChange: (value: StudioAspectRatio) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = ASPECT_RATIO_OPTIONS.find((item) => item.value === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <CropIcon className="size-3.5 shrink-0 text-muted-foreground" />
            {value}
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-56 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">画幅比例</p>
        {ASPECT_RATIO_OPTIONS.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => {
                onChange(item.value);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                active ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="w-10 shrink-0 tabular-nums">{item.label}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {item.hint}
              </span>
              {active ? <CheckIcon className="size-3.5 shrink-0 text-brand" /> : null}
            </button>
          );
        })}
        {current ? (
          <p className="border-t border-border px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
            当前：{current.label} · {current.hint}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/* ────────────────────────── 出图模型（真控件 · 官方指导价积分制） ────────────────────────── */

interface ModelEntry {
  id: string;
  name: string;
  vendor: string;
  creditsLabel: string;
  description: string;
}

function ModelPickerPopover({
  value,
  onChange,
}: {
  value: string;
  onChange: (modelId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = findStudioImageModel(value);
  const models: ModelEntry[] = STUDIO_IMAGE_MODELS.map((m) => ({
    id: m.id,
    name: m.name,
    vendor: m.vendor,
    creditsLabel: `${m.creditsPerImage} 积分/张`,
    description: m.description,
  }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-[9rem] truncate">{current?.name ?? value}</span>
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-80 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          出图模型 · 积分制（1 积分 = $0.01 官方指导价/张）
        </p>
        <ModelOptionList models={models} value={value} onPick={(id) => { onChange(id); setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}

/* ────────────────────────── 视频模型（真控件 · 官方指导价积分制） ────────────────────────── */

function VideoModelPickerPopover({
  value,
  onChange,
}: {
  value: string;
  onChange: (modelId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = findStudioVideoModel(value);
  const models: ModelEntry[] = STUDIO_VIDEO_MODELS.map((m) => ({
    id: m.id,
    name: m.name,
    vendor: m.vendor,
    creditsLabel: `${m.creditsPerVideo} 积分/条`,
    description: m.description,
  }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-[9rem] truncate">{current?.name ?? value}</span>
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-80 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          视频模型 · 积分制（1 积分 = $0.01 官方指导价/条 · 5 秒 1080p）
        </p>
        <ModelOptionList models={models} value={value} onPick={(id) => { onChange(id); setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}

function ModelOptionList({
  models,
  value,
  onPick,
}: {
  models: ModelEntry[];
  value: string;
  onPick: (id: string) => void;
}) {
  return (
    <>
      {models.map((model) => {
        const active = model.id === value;
        return (
          <button
            key={model.id}
            type="button"
            onClick={() => onPick(model.id)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
              active ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{model.name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {model.vendor} · {model.description}
              </span>
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{model.creditsLabel}</span>
            {active ? <CheckIcon className="size-3.5 shrink-0 text-brand" /> : null}
          </button>
        );
      })}
    </>
  );
}

/* ────────────────────────── 视频数量步进器（− N/4 +） ────────────────────────── */

function CountStepperPill({
  value,
  onChange,
  max = 4,
}: {
  value: number;
  onChange: (count: number) => void;
  max?: number;
}) {
  return (
    <div className="inline-flex h-7 items-center rounded-full border border-border text-xs text-foreground">
      <button
        type="button"
        aria-label="减少数量"
        disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
        className="flex h-7 w-6 items-center justify-center rounded-l-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        <MinusIcon className="size-3" />
      </button>
      <span className="min-w-9 text-center tabular-nums" title="每镜头成片数量（共 4 档）">
        {value}/{max}
      </span>
      <button
        type="button"
        aria-label="增加数量"
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="flex h-7 w-6 items-center justify-center rounded-r-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
      >
        <PlusIcon className="size-3" />
      </button>
    </div>
  );
}

/* ────────────────────────── 视频时长（真控件 · 5s/10s） ────────────────────────── */

function DurationPickerPopover({
  value,
  onChange,
}: {
  value: number;
  onChange: (durationSec: number) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            {value}s
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-56 p-3">
        <p className="text-xs font-medium text-muted-foreground">单条成片时长</p>
        <div className="mt-2 rounded-md border border-border bg-background px-3 py-2">
          <span className="text-sm font-medium tabular-nums">{value}s</span>
        </div>
        <input
          type="range"
          min={5}
          max={30}
          step={1}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          aria-label="时长滑杆"
          className="mt-3 w-full cursor-pointer accent-brand"
        />
        <div className="mt-1 flex justify-between text-[10px] tabular-nums text-muted-foreground">
          <span>5s</span>
          <span>30s</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ────────────────────────── 数量 1-4（真控件 · 含预计积分） ────────────────────────── */

function CountPickerPopover({
  modelId,
  value,
  onChange,
}: {
  modelId: string;
  value: number;
  onChange: (imageCount: number) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <HashIcon className="size-3.5 shrink-0 text-muted-foreground" />
            数量 {value}
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-60 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">每镜头出图数量</p>
        {STUDIO_IMAGE_COUNT_OPTIONS.map((count) => {
          const active = count === value;
          return (
            <button
              key={count}
              type="button"
              onClick={() => {
                onChange(count);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                active ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="w-12 shrink-0 tabular-nums">{count} 张</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                预计 {estimateCredits(modelId, count)} 积分/镜头
              </span>
              {active ? <CheckIcon className="size-3.5 shrink-0 text-brand" /> : null}
            </button>
          );
        })}
        <p className="border-t border-border px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
          积分 = 官方指导价（USD）× 100；总分镜数由脚本决定
        </p>
      </PopoverContent>
    </Popover>
  );
}

/* ────────────────────────── 分辨率质量档 1K/2K/4K（真控件） ────────────────────────── */

const RESOLUTION_OPTIONS: Array<{ value: StudioResolution; label: string; hint: string }> = [
  { value: "1K", label: "1K", hint: "标准 · 草稿与初筛" },
  { value: "2K", label: "2K", hint: "高清 · 日常投放" },
  { value: "4K", label: "4K", hint: "超清 · 主视觉与印刷" },
];

function ResolutionPickerPopover({
  value,
  onChange,
}: {
  value: StudioResolution;
  onChange: (resolution: StudioResolution) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <MonitorIcon className="size-3.5 shrink-0 text-muted-foreground" />
            {value}
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <PopoverContent align="start" side="top" className="w-52 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">分辨率质量</p>
        {RESOLUTION_OPTIONS.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => {
                onChange(item.value);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                active ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="w-10 shrink-0 tabular-nums">{item.label}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {item.hint}
              </span>
              {active ? <CheckIcon className="size-3.5 shrink-0 text-brand" /> : null}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

/* ────────────────────────── 品牌系统选择器（知识库打通） ────────────────────────── */

/**
 * {+} 面板「品牌」数据列表：
 * 数据源 GET /api/knowledge/brand（与 /knowledge-hub 品牌系统 tab 同源），
 * 展示品牌资产（官方/草稿状态 + Token/组件/规则派生计数），选中挂到 brief。
 */
function BrandSystemPickerBody({
  selectedId,
  onSelect,
  onClear,
}: {
  selectedId: string | null;
  onSelect: (asset: BrandAssetView) => void;
  onClear: () => void;
}) {
  const router = useRouter();
  const [assets, setAssets] = useState<BrandAssetView[] | null>(null);
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "official" | "draft">("all");
  const [sortBy, setSortBy] = useState<"recent" | "name">("recent");

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getKnowledgeBrand()
      .then((data) => {
        if (!cancelled) setAssets(data.assets ?? []);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setAssets([]);
          toast.error(err instanceof Error ? err.message : "品牌系统加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    let rows = assets ?? [];
    if (statusFilter === "official") rows = rows.filter((row) => row.isOfficial);
    if (statusFilter === "draft") rows = rows.filter((row) => !row.isOfficial);
    const kw = keyword.trim().toLowerCase();
    if (kw) {
      rows = rows.filter((row) => row.title.toLowerCase().includes(kw) || row.kind.toLowerCase().includes(kw));
    }
    return [...rows].sort((a, b) =>
      sortBy === "name" ? a.title.localeCompare(b.title) : b.createdAt.localeCompare(a.createdAt),
    );
  }, [assets, keyword, statusFilter, sortBy]);

  const STATUS_FILTERS: Array<{ key: typeof statusFilter; label: string }> = [
    { key: "all", label: "全部" },
    { key: "official", label: "官方" },
    { key: "draft", label: "草稿" },
  ];

  return (
    <div className="flex flex-col">
      <div className="border-b border-border p-2">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索品牌资产…"
              aria-label="搜索品牌资产"
              className="h-8 w-full rounded-md bg-accent/40 px-2.5 pl-7.5 text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-sm" aria-label="排序方式" className="shrink-0 rounded-full" />
              }
            >
              <ArrowUpDownIcon className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setSortBy("recent")}>
                {sortBy === "recent" ? <CheckIcon className="size-3.5" /> : <span className="size-3.5" />}
                最近创建
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortBy("name")}>
                {sortBy === "name" ? <CheckIcon className="size-3.5" /> : <span className="size-3.5" />}
                名称排序
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="mt-1.5 flex items-center gap-1">
          {STATUS_FILTERS.map((item) => {
            const active = statusFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setStatusFilter(item.key)}
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-xs transition-colors",
                  active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto p-1">
        {assets === null ? (
          <div className="flex flex-col gap-1 p-1">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-14 w-full rounded-md" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            {keyword.trim() || statusFilter !== "all"
              ? "没有匹配的品牌资产"
              : "知识库暂无品牌设计系统资产：请先在知识中心上传 Design Token / Style Dictionary / 组件文档"}
          </p>
        ) : (
          visible.map((asset) => {
            const active = asset.assetId === selectedId;
            const tokens = asset.derivatives.filter((d) => d.kind === "design_token").length;
            const components = asset.derivatives.filter((d) => d.kind === "component").length;
            const rules = asset.derivatives.filter((d) => d.kind === "brand_rule").length;
            return (
              <button
                key={asset.assetId}
                type="button"
                onClick={() => onSelect(asset)}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                  active && "bg-accent/70",
                )}
              >
                <PaletteIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{asset.title}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded px-1 py-px text-[10px] font-medium",
                        asset.isOfficial
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/15 text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {asset.isOfficial ? "官方" : "草稿"}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {asset.kind} · 敏感级 {asset.sensitivity} · 审批 {asset.approvalStatus}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Token {tokens} · 组件 {components} · 规则 {rules}
                  </span>
                </span>
                {active ? <CheckIcon className="mt-1 size-3.5 shrink-0 text-brand" /> : null}
              </button>
            );
          })
        )}
      </div>

      <div className="flex items-center justify-between border-t border-border px-2 py-2">
        {selectedId ? (
          <button
            type="button"
            onClick={onClear}
            className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
          >
            <XIcon className="size-3.5" />
            清除已选品牌
          </button>
        ) : (
          <span className="text-[11px] text-muted-foreground">选中后品牌上下文注入创作策略</span>
        )}
        <button
          type="button"
          onClick={() => router.push("/knowledge-hub?tab=brand")}
          className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
        >
          知识中心
          <ChevronRightIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/* ────────────────────────── 风格选择（模型与画幅之间，图1 弹窗） ────────────────────────── */

interface StyleSelection {
  name: string;
  file: string;
  category: string;
}

function StylePickerPopover({
  value,
  valueFile,
  onChange,
}: {
  value: string | null;
  valueFile: string | null;
  onChange: (style: StyleSelection | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const { manifest } = useMarketingReference();
  const styles = useMemo(() => {
    const seen = new Set<string>();
    return (manifest?.items ?? [])
      .filter((item) => item.group === "styles" && item.file && !seen.has(item.file) && seen.add(item.file))
      .map((item) => ({ name: item.name, file: item.file ?? "", category: item.category ?? "" }));
  }, [manifest]);
  const totalCount = styles.length;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
        title="选择风格"
      >
        {valueFile ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={refUrl(valueFile)} alt="" className="size-3.5 rounded-sm object-cover" />
        ) : (
          <BrushIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="max-w-[8rem] truncate">{value ?? "风格"}</span>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
      </button>

      {/* 自绘全屏层：不依赖动画结束事件，任何环境（含 prefers-reduced-motion）都能同步卸载 */}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div className="relative grid max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-lg border border-border bg-card shadow-lg">
            <h2 className="sr-only">选择风格</h2>
            <p className="sr-only">按图片 / 视频类目浏览参考风格并选择</p>
            <StylePickerBody
              styles={styles.map((item) => ({
                name: item.name,
                file: item.file ?? "",
                category: item.category ?? "",
              }))}
              totalCount={totalCount}
              selectedName={value}
              onSelect={(style) => {
                onChange(style);
                setOpen(false);
              }}
              onClear={() => {
                onChange(null);
                setOpen(false);
              }}
              onClose={() => setOpen(false)}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}

function StylePickerBody({
  styles,
  totalCount,
  selectedName,
  onSelect,
  onClear,
  onClose,
}: {
  styles: StyleSelection[];
  totalCount: number;
  selectedName: string | null;
  onSelect: (style: StyleSelection) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [medium, setMedium] = useState<"图片" | "视频">("图片");
  const [categoryLabel, setCategoryLabel] = useState("产品镜头");
  const [keyword, setKeyword] = useState("");

  const mediumDef = STYLE_MEDIUM_GROUPS.find((group) => group.medium === medium);
  const activeGroup =
    mediumDef?.groups.find((group) => group.label === categoryLabel) ?? mediumDef?.groups[0];

  const visible = useMemo(() => {
    const cats = new Set(activeGroup ? [activeGroup.category] : []);
    let rows = styles.filter((item) => cats.has(item.category));
    const kw = keyword.trim().toLowerCase();
    if (kw) {
      rows = styles.filter((item) => item.name.toLowerCase().includes(kw));
    }
    return rows;
  }, [styles, activeGroup, keyword]);

  return (
    <div className="flex">
      {/* 左：图片 / 视频 类目侧栏（图1） */}
      <div className="w-36 shrink-0 border-r border-border p-2">
        <p className="px-2 pb-1.5 text-sm font-medium">选择风格</p>
        {STYLE_MEDIUM_GROUPS.map((group) => (
          <div key={group.medium} className="mt-1">
            <p className="px-2 py-1 text-[11px] text-muted-foreground">{group.medium}</p>
            {group.groups.map((item) => {
              const active = medium === group.medium && categoryLabel === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setMedium(group.medium);
                    setCategoryLabel(item.label);
                    setKeyword("");
                  }}
                  className={cn(
                    "flex w-full items-center rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                    active
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {/* 右：搜索 + 风格卡片网格 */}
      <div className="min-w-0 flex-1 p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">{keyword.trim() ? "搜索结果" : activeGroup?.label}</p>
          <div className="flex items-center gap-2">
          <div className="relative w-44">
            <StyleSearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索…"
              aria-label="搜索风格"
              className="h-8 w-full rounded-md bg-accent/40 px-2.5 pl-7.5 text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <button
            type="button"
            aria-label="关闭选择风格"
            onClick={onClose}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-4" />
          </button>
          </div>
        </div>

        {totalCount === 0 ? (
          <p className="py-12 text-center text-xs text-muted-foreground">
            参考素材库未安装：请先运行 sync-reference-assets.mjs
          </p>
        ) : visible.length === 0 ? (
          <p className="py-12 text-center text-xs text-muted-foreground">没有匹配的风格</p>
        ) : (
          <div className="mt-3 grid max-h-[22rem] grid-cols-3 gap-3 overflow-y-auto pr-1 sm:grid-cols-4">
            {visible.map((item) => {
              const active = item.name === selectedName;
              return (
                <button
                  key={item.file}
                  type="button"
                  onClick={() => onSelect(item)}
                  className={cn(
                    "group overflow-hidden rounded-lg border text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    active ? "border-brand ring-2 ring-brand/30" : "border-border hover:border-ring/50",
                  )}
                >
                  <span className="relative block aspect-[3/4] bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={refUrl(item.file)}
                      alt={item.name}
                      loading="lazy"
                      className="size-full object-cover transition-transform group-hover:scale-105"
                    />
                    {active ? (
                      <CheckIcon className="absolute right-1.5 top-1.5 size-4 rounded-full bg-background/80 p-0.5 text-brand" />
                    ) : null}
                  </span>
                  <span className="block truncate px-1.5 py-1 text-xs">{item.name}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-2 flex items-center justify-between border-t border-border pt-2">
          <span className="text-[11px] text-muted-foreground">
            风格随生成链路注入（providerOptions 留痕）；全部 {totalCount} 个风格
          </span>
          {selectedName ? (
            <button
              type="button"
              onClick={onClear}
              className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <XIcon className="size-3" />
              清除已选风格
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ────────────────────────── {+} 素材中心面板（上传 / 生成 / 收藏） ────────────────────────── */

type MediaSourceTab = "upload" | "generations" | "favorites";

interface FavoriteMediaItem {
  /** `${jobId}:${assetId}`，防跨任务重复 */
  key: string;
  assetId: string;
  jobType: string;
  favoritedAt: string;
}

const MEDIA_FAV_KEY = "studio:media-favorites";

function readFavoriteMedia(): FavoriteMediaItem[] {
  try {
    const raw = window.localStorage.getItem(MEDIA_FAV_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is FavoriteMediaItem =>
            !!item &&
            typeof (item as FavoriteMediaItem).key === "string" &&
            typeof (item as FavoriteMediaItem).assetId === "string",
        )
      : [];
  } catch {
    return [];
  }
}

function writeFavoriteMedia(items: FavoriteMediaItem[]): void {
  window.localStorage.setItem(MEDIA_FAV_KEY, JSON.stringify(items));
}

function MediaSourcePanel({
  initialScope,
  selectedProductId,
  selectedAvatarId,
  selectedBrandId,
  onPickAvatarMedia,
  onPickProduct,
  onPickAvatar,
  onPickBrand,
}: {
  initialScope?: UploadScope;
  selectedProductId?: string | null;
  selectedAvatarId?: string | null;
  selectedBrandId?: string | null;
  onPickAvatarMedia: (asset: Asset) => void;
  onPickProduct: (product: Product) => void;
  onPickAvatar: (asset: Asset) => void;
  onPickBrand: (asset: BrandAssetView) => void;
}) {
  const [tab, setTab] = useState<MediaSourceTab>("upload");

  const TABS: Array<{ key: MediaSourceTab; label: string }> = [
    { key: "upload", label: "上传" },
    { key: "generations", label: "生成" },
    { key: "favorites", label: "收藏" },
  ];

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 border-b border-border px-4 pb-2 pt-3">
        {TABS.map((item) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={cn(
                "rounded-full px-3.5 py-1 text-sm transition-colors",
                active
                  ? "bg-foreground font-medium text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div className="min-h-[22rem]">
        {tab === "upload" && (
          <UploadTabBody
            initialScope={initialScope}
            selectedProductId={selectedProductId}
            selectedAvatarId={selectedAvatarId}
            selectedBrandId={selectedBrandId}
            onPickAvatarMedia={onPickAvatarMedia}
            onPickProduct={onPickProduct}
            onPickAvatar={onPickAvatar}
            onPickBrand={onPickBrand}
          />
        )}
        {tab === "generations" && <GenerationsTabBody />}
        {tab === "favorites" && <FavoritesTabBody />}
      </div>
    </div>
  );
}

/* ── 上传 tab：真实上传（文件 → 素材库 → 知识库品牌系统共享）+ 最近/全部 + 排序 ── */

function UploadTabBody({
  initialScope,
  selectedProductId,
  selectedAvatarId,
  selectedBrandId,
  onPickAvatarMedia,
  onPickProduct,
  onPickAvatar,
  onPickBrand,
}: {
  initialScope?: UploadScope;
  selectedProductId?: string | null;
  selectedAvatarId?: string | null;
  selectedBrandId?: string | null;
  onPickAvatarMedia: (asset: Asset) => void;
  onPickProduct: (product: Product) => void;
  onPickAvatar: (asset: Asset) => void;
  onPickBrand: (asset: BrandAssetView) => void;
}) {
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [scope, setScope] = useState<UploadScope>(initialScope ?? "recent");
  const [sortBy, setSortBy] = useState<"recent" | "name">("recent");
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const rows = await contentFactoryFetch<Asset[]>("/api/content-factory/assets");
      setAssets(rows);
    } catch (err) {
      setAssets([]);
      toast.error(err instanceof Error ? err.message : "素材加载失败");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const images = useMemo(
    () =>
      (assets ?? []).filter(
        (row) =>
          !row.archivedAt &&
          typeof row.fileType === "string" &&
          row.fileType.startsWith("image/"),
      ),
    [assets],
  );

  const sorted = useMemo(
    () =>
      [...images].sort((a, b) =>
        sortBy === "name"
          ? a.fileName.localeCompare(b.fileName)
          : String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
      ),
    [images, sortBy],
  );
  const visible = scope === "recent" ? sorted.slice(0, 8) : sorted;

  /** 上传三步真实链路：物理文件 → 素材库 Asset → 知识库品牌系统共享登记 */
  async function handleUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("file", file);
        const upRes = await fetch("/api/files/upload", { method: "POST", body: form });
        const upJson = (await upRes.json().catch(() => null)) as
          | { data?: { file?: { name?: string; url?: string; mimeType?: string; size?: number } }; error?: string }
          | null;
        if (!upRes.ok || !upJson?.data?.file?.url) {
          throw new Error(upJson?.error ?? `文件上传失败（${upRes.status}）`);
        }
        const rec = upJson.data.file;
        const asset = await contentFactoryFetch<Asset>("/api/content-factory/assets", {
          method: "POST",
          body: JSON.stringify({
            fileName: rec.name ?? file.name,
            fileType: rec.mimeType ?? file.type,
            fileSize: rec.size ?? file.size,
            fileUrl: rec.url,
            purpose: "studio-media",
            source: "studio-upload",
          }),
        });
        await fetch("/api/knowledge/assets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "brand_design_system",
            title: `品牌参考媒体 · ${rec.name ?? file.name}`,
            mimeType: "text/plain",
            businessDomain: "brand",
            sensitivity: "internal",
            sourceRef: rec.url,
            content: `品牌参考媒体：${rec.name ?? file.name}（${rec.mimeType ?? file.type}，${Math.max(1, Math.round((rec.size ?? file.size) / 1024))}KB）。经营销工作室「素材中心」上传，素材库 ID ${asset.id}，源文件 ${rec.url}。自动共享至知识库品牌系统。`,
          }),
        });
      }
      toast.success("上传完成，已共享至知识库品牌系统");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div className="p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          {(
            [
              { key: "recent", label: "最近的" },
              { key: "all", label: "全部" },
              { key: "products", label: "产品" },
              { key: "avatars", label: "头像" },
              { key: "brand", label: "品牌" },
            ] as const
          ).map((item) => {
            const active = scope === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setScope(item.key)}
                className={cn(
                  "rounded-full px-3 py-1 text-xs transition-colors",
                  active
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  "gap-1.5 text-xs text-muted-foreground",
                  (scope === "products" || scope === "brand") && "invisible",
                )}
              >
                <ArrowUpDownIcon className="size-3.5" />
                排序方式
              </Button>
            }
          >
            排序方式
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setSortBy("recent")}>
              {sortBy === "recent" ? <CheckIcon className="size-3.5" /> : <span className="size-3.5" />}
              最近创建
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setSortBy("name")}>
              {sortBy === "name" ? <CheckIcon className="size-3.5" /> : <span className="size-3.5" />}
              名称排序
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {scope === "products" ? (
        <ProductsListBody selectedId={selectedProductId} onSelect={onPickProduct} />
      ) : scope === "avatars" ? (
        <AvatarsListBody selectedId={selectedAvatarId} onSelect={onPickAvatar} />
      ) : scope === "brand" ? (
        <div className="mt-3">
          <BrandSystemPickerBody
            selectedId={selectedBrandId ?? null}
            onSelect={onPickBrand}
            onClear={() => undefined}
          />
        </div>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex aspect-square flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-card text-xs text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground disabled:opacity-60"
            >
              {uploading ? (
                <Loader2Icon className="size-5 animate-spin" />
              ) : (
                <CloudUploadIcon className="size-5" />
              )}
              上传媒体
            </button>
            {visible.map((asset) => (
              <button
                key={asset.id}
                type="button"
                title={`${asset.fileName} · 点击设为出镜头像`}
                onClick={() => onPickAvatarMedia(asset)}
                className="group relative aspect-square overflow-hidden rounded-lg border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ASSET_FILE_URL(asset.id)}
                  alt={asset.fileName}
                  loading="lazy"
                  className="size-full object-cover transition-transform group-hover:scale-105"
                />
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-[10px] text-white">
                  {asset.fileName}
                </span>
              </button>
            ))}
          </div>

          {assets !== null && visible.length === 0 ? (
            <p className="mt-6 text-center text-xs text-muted-foreground">
              {scope === "recent" ? "最近暂无上传，点击上方「上传媒体」开始" : "尚无上传媒体"}
            </p>
          ) : null}
        </>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => void handleUpload(event.target.files)}
      />
    </div>
  );
}

/* ── 上传 tab 子列表：产品（结构化数据） ── */

function ProductsListBody({
  selectedId,
  onSelect,
}: {
  selectedId?: string | null;
  onSelect: (product: Product) => void;
}) {
  const [products, setProducts] = useState<Product[] | null>(null);
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    let cancelled = false;
    contentFactoryFetch<Product[]>("/api/content-factory/products")
      .then((rows) => {
        if (!cancelled) setProducts(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProducts([]);
          toast.error(err instanceof Error ? err.message : "产品加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return products ?? [];
    return (products ?? []).filter(
      (row) => row.name.toLowerCase().includes(kw) || (row.sku ?? "").toLowerCase().includes(kw),
    );
  }, [products, keyword]);

  return (
    <div className="mt-3">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索产品…"
          aria-label="搜索产品"
          className="h-8 w-full rounded-md bg-accent/40 px-3 pl-8 text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="mt-2 max-h-72 overflow-y-auto">
        {products === null ? (
          <div className="flex flex-col gap-1">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-10 w-full rounded-md" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {keyword.trim() ? "没有匹配的产品" : "尚无产品，请先在「产品」页添加"}
          </p>
        ) : (
          visible.map((product) => {
            const active = product.id === selectedId;
            return (
              <button
                key={product.id}
                type="button"
                onClick={() => onSelect(product)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                  active && "bg-accent/70",
                )}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
                  <PackageIcon className="size-4 text-muted-foreground" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{product.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {product.sku ? `SKU ${product.sku}` : "推广产品"}
                  </span>
                </span>
                {active ? <CheckIcon className="size-4 shrink-0 text-brand" /> : null}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ── 上传 tab 子列表：头像（图片素材网格） ── */

function AvatarsListBody({
  selectedId,
  onSelect,
}: {
  selectedId?: string | null;
  onSelect: (asset: Asset) => void;
}) {
  const [assets, setAssets] = useState<Asset[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    contentFactoryFetch<Asset[]>("/api/content-factory/assets")
      .then((rows) => {
        if (!cancelled) setAssets(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setAssets([]);
          toast.error(err instanceof Error ? err.message : "素材加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const images = useMemo(
    () =>
      (assets ?? []).filter(
        (row) =>
          !row.archivedAt &&
          typeof row.fileType === "string" &&
          row.fileType.startsWith("image/"),
      ),
    [assets],
  );

  return (
    <div className="mt-3">
      {assets === null ? (
        <div className="grid grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="aspect-square rounded-lg" />
          ))}
        </div>
      ) : images.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          尚无图片素材：在「最近的」页签上传，或在「素材库」添加
        </p>
      ) : (
        <div className="grid max-h-80 grid-cols-4 gap-3 overflow-y-auto">
          {images.slice(0, 32).map((asset) => {
            const active = asset.id === selectedId;
            return (
              <button
                key={asset.id}
                type="button"
                title={`${asset.fileName} · 点击设为出镜头像`}
                onClick={() => onSelect(asset)}
                className={cn(
                  "relative aspect-square overflow-hidden rounded-lg border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
                  active ? "border-brand ring-2 ring-brand/30" : "border-border hover:border-ring/50",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ASSET_FILE_URL(asset.id)}
                  alt={asset.fileName}
                  loading="lazy"
                  className="size-full object-cover"
                />
                {active ? (
                  <CheckIcon className="absolute right-1.5 top-1.5 size-4 rounded-full bg-background/80 p-0.5 text-brand" />
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── 生成 tab：generation-jobs 产物真实数据（抽屉式卡片：预览 / 下载 / 收藏） ── */

interface GenerationMediaItem {
  key: string;
  assetId: string;
  jobType: string;
  createdAt: string;
  fileName: string | null;
}

/** 产物预览大图层（fixed 浮层，图片直出 / 视频带控制条），含下载按钮 */
function GenerationPreviewOverlay({
  item,
  onClose,
}: {
  item: { assetId: string; fileName: string | null; jobType: string };
  onClose: () => void;
}) {
  const isVideo = item.jobType === "video";
  const url = ASSET_FILE_URL(item.assetId);
  const downloadName = item.fileName ?? `${item.jobType}-${item.assetId.slice(0, 8)}`;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-6"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        role="presentation"
      >
        <div className="flex max-h-[70vh] flex-1 items-center justify-center bg-black">
          {isVideo ? (
            <video src={url} controls autoPlay loop muted playsInline className="max-h-[70vh] w-full object-contain" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={downloadName} className="max-h-[70vh] w-full object-contain" />
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {downloadName} · {item.jobType}
          </span>
          <a
            href={url}
            download={downloadName}
            className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent"
          >
            下载
          </a>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function GenerationsTabBody() {
  const [jobs, setJobs] = useState<
    Array<{
      id: string;
      jobType: string;
      status: string;
      outputAssetIds: unknown;
      createdAt?: string | Date;
    }> | null
  >(null);
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [favorites, setFavorites] = useState<FavoriteMediaItem[]>(() => readFavoriteMedia());
  const [preview, setPreview] = useState<GenerationMediaItem | null>(null);

  useEffect(() => {
    let cancelled = false;
    const fetchAll = () => {
      void contentFactoryFetch<{
        jobs: Array<{
          id: string;
          jobType: string;
          status: string;
          outputAssetIds: unknown;
          createdAt?: string | Date;
        }>;
      }>("/api/growth/generation-jobs")
        .then((data) => {
          if (!cancelled) setJobs(data.jobs ?? []);
        })
        .catch(() => {
          if (!cancelled) setJobs([]);
        });
      void contentFactoryFetch<Asset[]>("/api/content-factory/assets")
        .then((rows) => {
          if (!cancelled) setAssets(rows);
        })
        .catch(() => undefined);
    };
    fetchAll();
    // 生成 tab 激活期间 8s 轮询：任务完成后产物自动出现
    const timer = setInterval(fetchAll, 8000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const fileNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of assets ?? []) map.set(row.id, row.fileName);
    return map;
  }, [assets]);

  const media = useMemo<GenerationMediaItem[]>(() => {
    const out: GenerationMediaItem[] = [];
    for (const job of jobs ?? []) {
      if (job.status !== "SUCCEEDED") continue;
      if (!["image", "cover", "compose"].includes(job.jobType)) continue;
      const ids = Array.isArray(job.outputAssetIds)
        ? job.outputAssetIds.filter((x): x is string => typeof x === "string")
        : [];
      for (const assetId of ids) {
        out.push({
          key: `${job.id}:${assetId}`,
          assetId,
          jobType: job.jobType,
          createdAt: String(job.createdAt ?? ""),
          fileName: fileNameById.get(assetId) ?? null,
        });
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [jobs, fileNameById]);

  function toggleFavorite(item: GenerationMediaItem) {
    setFavorites((prev) => {
      const exists = prev.some((f) => f.key === item.key);
      const next = exists
        ? prev.filter((f) => f.key !== item.key)
        : [
            ...prev,
            {
              key: item.key,
              assetId: item.assetId,
              jobType: item.jobType,
              favoritedAt: new Date().toISOString(),
            },
          ];
      writeFavoriteMedia(next);
      return next;
    });
  }

  return (
    <div className="p-4">
      {jobs === null ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="h-24 w-full rounded-lg" />
          ))}
        </div>
      ) : media.length === 0 ? (
        <p className="py-14 text-center text-sm text-muted-foreground">
          您的图像生成结果将显示在此处。
          <br />
          生成图像即可在此处查看。
        </p>
      ) : (
        <div className="flex max-h-[26rem] flex-col gap-2.5 overflow-y-auto pr-1">
          {media.map((item) => {
            const faved = favorites.some((f) => f.key === item.key);
            const name = fileNameById.get(item.assetId) ?? `${item.jobType}-${item.assetId.slice(0, 8)}`;
            return (
              <div
                key={item.key}
                className="flex items-center gap-3 rounded-lg border border-border bg-card p-2.5 transition-colors hover:border-ring/50"
              >
                <button
                  type="button"
                  title="点击预览"
                  onClick={() => setPreview(item)}
                  className="relative h-20 w-20 shrink-0 overflow-hidden rounded-md border border-border"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ASSET_FILE_URL(item.assetId)}
                    alt={name}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {item.jobType === "compose" ? "成片" : item.jobType === "cover" ? "封面图" : "分镜图片"} ·{" "}
                    {item.createdAt ? new Date(item.createdAt).toLocaleString() : ""}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={faved ? "取消收藏" : "收藏"}
                  title={faved ? "取消收藏" : "收藏"}
                  onClick={() => toggleFavorite(item)}
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-full border border-border transition-colors hover:bg-accent",
                    faved ? "text-rose-500" : "text-muted-foreground",
                  )}
                >
                  <HeartIcon className={cn("size-4", faved && "fill-current")} />
                </button>
                <a
                  href={ASSET_FILE_URL(item.assetId)}
                  download={name}
                  title="下载"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <DownloadIcon className="size-4" />
                </a>
              </div>
            );
          })}
        </div>
      )}
      {preview ? (
        <GenerationPreviewOverlay item={preview} onClose={() => setPreview(null)} />
      ) : null}
    </div>
  );
}

/* ── 收藏 tab：收藏的生成产物（localStorage 持久化 + 预览/下载） ── */

function FavoritesTabBody() {
  const [favorites, setFavorites] = useState<FavoriteMediaItem[]>(() => readFavoriteMedia());
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [preview, setPreview] = useState<FavoriteMediaItem | null>(null);

  useEffect(() => {
    let cancelled = false;
    void contentFactoryFetch<Asset[]>("/api/content-factory/assets")
      .then((rows) => {
        if (!cancelled) setAssets(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const fileNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of assets ?? []) map.set(row.id, row.fileName);
    return map;
  }, [assets]);

  function removeFavorite(key: string) {
    setFavorites((prev) => {
      const next = prev.filter((f) => f.key !== key);
      writeFavoriteMedia(next);
      return next;
    });
  }

  return (
    <div className="p-4">
      {favorites.length === 0 ? (
        <p className="py-14 text-center text-sm text-muted-foreground">
          您最喜欢的生成结果将出现在这里，
          <br />
          把喜欢的标记起来，保存到这里。
        </p>
      ) : (
        <div className="flex max-h-[26rem] flex-col gap-2.5 overflow-y-auto pr-1">
          {favorites.map((item) => {
            const name = fileNameById.get(item.assetId) ?? `${item.jobType}-${item.assetId.slice(0, 8)}`;
            return (
              <div
                key={item.key}
                className="flex items-center gap-3 rounded-lg border border-border bg-card p-2.5 transition-colors hover:border-ring/50"
              >
                <button
                  type="button"
                  title="点击预览"
                  onClick={() => setPreview(item)}
                  className="relative h-20 w-20 shrink-0 overflow-hidden rounded-md border border-border"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ASSET_FILE_URL(item.assetId)}
                    alt={name}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {item.jobType} · 收藏于 {new Date(item.favoritedAt).toLocaleString()}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="取消收藏"
                  title="取消收藏"
                  onClick={() => removeFavorite(item.key)}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-rose-500 transition-colors hover:bg-accent"
                >
                  <HeartIcon className="size-4 fill-current" />
                </button>
                <a
                  href={ASSET_FILE_URL(item.assetId)}
                  download={name}
                  title="下载"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <DownloadIcon className="size-4" />
                </a>
              </div>
            );
          })}
        </div>
      )}
      {preview ? <GenerationPreviewOverlay item={preview} onClose={() => setPreview(null)} /> : null}
    </div>
  );
}
