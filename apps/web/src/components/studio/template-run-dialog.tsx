"use client";

/**
 * 营销工作室 · 模板复刻弹窗（对齐图1 参考设计：RECREATE TEMPLATE 极简卡式）
 *
 * 布局：左侧模板封面大图预览（含播放角标），右侧三要素：
 *   1. 更换产品（Required 卡）—— 点击展开产品选择浮层；卡下「上传产品图」直传
 *   2. 替换头像（Optional 卡）—— 点击展开头像选择浮层（含「不用」）
 *   3. 编辑描述（可选）—— Textarea
 * 底部单一主按钮「重现图像/视频 ✦ ×N」（数量 1-4 步进条）。
 *
 * 图像 / 视频全程区分（模板类别 → 媒介形态单源 client.categoryTab）：
 *   - 预览：视频模板封面叠加播放角标；图像模板纯图
 *   - 徽章：[类别] + [图像|视频] + [比例] + [时长(仅视频)]
 *   - 按钮：「重现图像 ✦ ×N」（N 张图）/「重现视频 ✦ ×N」（N 条视频）
 * 提交链路不变：POST /api/growth/studio/runs（mode=template，服务端按类别派生 jobType）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Check as CheckIcon,
  ImagePlusIcon,
  Loader2Icon,
  PlayIcon,
  PlusIcon,
  Search as SearchIcon,
  UserIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { contentFactoryFetch, type Asset, type Product } from "@/components/content-factory/client";
import {
  categoryLabel,
  categoryTab,
  createStudioRun,
  type StudioAspectRatio,
  type StudioRunResult,
} from "./client";
import { formatCny, quoteStudioBilling } from "@/lib/studio-billing";
import { DEFAULT_STUDIO_IMAGE_MODEL_ID, DEFAULT_STUDIO_VIDEO_MODEL_ID } from "@/lib/studio-models";
import { refUrl, useMarketingReference } from "@/hooks/use-marketing-reference";

export interface StudioTemplateLite {
  id: string;
  name: string;
  category: string;
  coverAssetId: string | null;
  aspectRatio: string | null;
  durationSec: number | null;
  /** 模板编码（参考素材库 byCode 键；视频模板即时播放依赖它取 videoFile） */
  code?: string;
}

const ASSET_FILE_URL = (assetId: string) =>
  `/api/content-factory/assets/${encodeURIComponent(assetId)}/file`;

/** 产品图直传大小上限（与后端单参考图 4MB 上限对齐，防白传） */
const PRODUCT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

interface TemplateRunDialogProps {
  template: StudioTemplateLite | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  /** Command Bar 暂存的描述：打开弹窗时预填（用户可在弹窗内改） */
  initialDescription?: string;
  /** 输入栏已选产品：预填并免去重复选择 */
  initialProductId?: string;
  /** 输入栏已选头像素材：预填（可选） */
  initialAvatarAssetId?: string;
  /** 输入栏已选画幅比例：透传后端 aspectRatio */
  initialAspectRatio?: StudioAspectRatio;
  /** 输入栏已选出图模型：透传后端（图像 tab 模型选择器） */
  initialModelId?: string;
  /** 输入栏已选数量：预填数量步进条（1-4，每镜头变体数） */
  initialImageCount?: number;
  /** 输入栏已选分辨率（1K/2K/4K）：透传后端 */
  initialResolution?: "1K" | "2K" | "4K";
  /** 输入栏已选风格：透传后端 */
  initialStyleName?: string;
  /** 输入栏已选时长（秒）：透传后端 */
  initialDurationSec?: number;
  /** 【了解更多】候选模板（同媒介形态，自动剔除当前模板；缺省不渲染该区） */
  moreTemplates?: StudioTemplateLite[];
  /** 【了解更多】点击候选模板 → 原地切换复刻对象（弹窗不关闭） */
  onSelectTemplate?: (template: StudioTemplateLite) => void;
}

function aspectClass(ratio: string | null): string {
  switch (ratio) {
    case "1:1":
      return "aspect-square";
    case "16:9":
      return "aspect-video";
    case "4:3":
      return "aspect-[4/3]";
    case "3:4":
      return "aspect-[3/4]";
    default:
      return "aspect-[9/16]";
  }
}

export function TemplateRunDialog({
  template,
  open,
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialProductId,
  initialAvatarAssetId,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialResolution,
  initialStyleName,
  initialDurationSec,
  moreTemplates,
  onSelectTemplate,
}: TemplateRunDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>复刻模板</DialogTitle>
          <DialogDescription>
            选好产品即可重现此模板，其余交给 Agent 自动编排
          </DialogDescription>
        </DialogHeader>

        {template ? (
          <TemplateRunBody
            template={template}
            onOpenChange={onOpenChange}
            onRunCreated={onRunCreated}
            initialDescription={initialDescription ?? ""}
            initialProductId={initialProductId ?? ""}
            initialAvatarAssetId={initialAvatarAssetId ?? ""}
            initialAspectRatio={initialAspectRatio ?? "9:16"}
            initialModelId={initialModelId}
            initialImageCount={initialImageCount}
            initialResolution={initialResolution}
            initialStyleName={initialStyleName}
            initialDurationSec={initialDurationSec}
            moreTemplates={moreTemplates}
            onSelectTemplate={onSelectTemplate}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function TemplateRunBody({
  template,
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialProductId,
  initialAvatarAssetId,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialResolution,
  initialStyleName,
  initialDurationSec,
  moreTemplates,
  onSelectTemplate,
}: {
  template: StudioTemplateLite;
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  initialDescription: string;
  initialProductId: string;
  initialAvatarAssetId: string;
  initialAspectRatio: StudioAspectRatio;
  initialModelId?: string;
  initialImageCount?: number;
  initialResolution?: "1K" | "2K" | "4K";
  initialStyleName?: string;
  initialDurationSec?: number;
  moreTemplates?: StudioTemplateLite[];
  onSelectTemplate?: (template: StudioTemplateLite) => void;
}) {
  const [products, setProducts] = useState<Product[]>([]);
  const [imageAssets, setImageAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [picker, setPicker] = useState<"product" | "avatar" | null>(null);
  const [productKeyword, setProductKeyword] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [productId, setProductId] = useState(initialProductId);
  const [avatarAssetId, setAvatarAssetId] = useState(initialAvatarAssetId);
  const [description, setDescription] = useState(initialDescription);
  const [count, setCount] = useState(Math.max(1, Math.min(4, initialImageCount ?? 1)));

  const mediaTab = categoryTab(template.category);
  const isVideo = mediaTab === "video";
  // 参考素材库（静态 manifest，加载失败静默降级）：视频模板即时播放与封面回填的单源
  const { byCode: refByCode } = useMarketingReference();
  const reference = template.code ? (refByCode.get(template.code) ?? null) : null;
  const videoFileUrl = isVideo && reference?.videoFile ? refUrl(reference.videoFile) : null;
  const previewImageUrl =
    template.coverAssetId
      ? ASSET_FILE_URL(template.coverAssetId)
      : reference?.file
        ? refUrl(reference.file)
        : null;

  /** 【了解更多】：同媒介形态候选（剔除当前模板，最多 12 张） */
  const moreCandidates = useMemo(
    () =>
      (moreTemplates ?? [])
        .filter((item) => item.id !== template.id && categoryTab(item.category) === mediaTab)
        .slice(0, 12),
    [moreTemplates, template.id, mediaTab],
  );

  const loadAssets = useCallback(async () => {
    const assetRows = await contentFactoryFetch<Asset[]>("/api/content-factory/assets");
    return assetRows.filter(
      (row) =>
        !row.archivedAt &&
        typeof row.fileType === "string" &&
        row.fileType.startsWith("image/"),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      contentFactoryFetch<Product[]>("/api/content-factory/products"),
      loadAssets(),
    ])
      .then(([productRows, assets]) => {
        if (cancelled) return;
        setProducts(productRows);
        setImageAssets(assets);
      })
      .catch((err: unknown) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "素材加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadAssets]);

  const selectedProduct = useMemo(
    () => products.find((product) => product.id === productId) ?? null,
    [products, productId],
  );
  const selectedAvatar = useMemo(
    () => imageAssets.find((asset) => asset.id === avatarAssetId) ?? null,
    [imageAssets, avatarAssetId],
  );
  /** 产品首图（图生图「替换主体」的视觉参考，与素材库同源） */
  const productCover = useMemo(() => {
    if (!productId) return null;
    return imageAssets.find((asset) => asset.productId === productId) ?? null;
  }, [imageAssets, productId]);

  const matchedProducts = useMemo(() => {
    const kw = productKeyword.trim().toLowerCase();
    if (!kw) return products;
    return products.filter(
      (product) =>
        product.name.toLowerCase().includes(kw) || (product.sku ?? "").toLowerCase().includes(kw),
    );
  }, [products, productKeyword]);

  /** 产品图直传：/api/files/upload → 素材库 Asset（关联 productId，授权自持） */
  const handleProductImageUpload = useCallback(
    async (files: FileList | null) => {
      const file = files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        toast.error("请选择图片文件");
        return;
      }
      if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
        toast.error("图片不能超过 4MB");
        return;
      }
      if (!productId) {
        toast.error("请先选择产品");
        return;
      }
      setUploading(true);
      try {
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
        await contentFactoryFetch<Asset>("/api/content-factory/assets", {
          method: "POST",
          body: JSON.stringify({
            fileName: rec.name ?? file.name,
            fileType: rec.mimeType ?? file.type,
            fileSize: rec.size ?? file.size,
            fileUrl: rec.url,
            productId,
            licenseStatus: "declared",
            licenseNote: "营销工作室复刻弹窗直传产品图，授权自持",
            purpose: "product_image",
            source: "studio-template-run",
          }),
        });
        setImageAssets(await loadAssets());
        toast.success("产品图已上传，重现时将作为图生图参考");
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "产品图上传失败");
      } finally {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [productId, loadAssets],
  );

  const handleRecreate = useCallback(async () => {
    if (!productId) return;
    setSubmitting(true);
    try {
      const run = await createStudioRun({
        mode: "template",
        templateId: template.id,
        productId,
        ...(avatarAssetId ? { avatarAssetId } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        aspectRatio: initialAspectRatio,
        ...(initialModelId ? { modelId: initialModelId } : {}),
        ...(count > 1 ? { imageCount: count } : {}),
        ...(initialResolution ? { resolution: initialResolution } : {}),
        ...(initialStyleName ? { styleName: initialStyleName } : {}),
        ...(initialDurationSec ? { durationSec: initialDurationSec } : {}),
      });
      toast.success(
        run.generatable
          ? "编排完成：脚本已就绪，点击「生成」开始制作"
          : "编排完成：存在待解决项，请在结果面板确认",
      );
      onOpenChange(false);
      onRunCreated(run);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "重现失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }, [template, productId, avatarAssetId, description, initialAspectRatio, initialModelId, count, initialResolution, initialStyleName, initialDurationSec, onOpenChange, onRunCreated]);

  return (
    <>
      <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-5 sm:flex-row">
      {/* 左：模板预览（图像=大图；视频=参考素材即时播放，自动静音循环） */}
      <div className="flex shrink-0 flex-col gap-2 sm:w-1/2">
        <div
          className={cn(
            "relative w-full overflow-hidden rounded-lg border border-border bg-muted",
            aspectClass(template.aspectRatio),
          )}
        >
          {videoFileUrl ? (
            <video
              key={videoFileUrl}
              src={videoFileUrl}
              poster={previewImageUrl ?? undefined}
              autoPlay
              muted
              loop
              playsInline
              controls
              className="absolute inset-0 size-full bg-black object-cover"
            />
          ) : previewImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={previewImageUrl}
              alt={template.name}
              className="absolute inset-0 size-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center">
              <PlayIcon className="size-10 text-muted-foreground/50" />
            </div>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium leading-tight">{template.name}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{categoryLabel(template.category)}</Badge>
            {/* 媒介形态徽章：图像 / 视频全程区分 */}
            <Badge variant={isVideo ? "default" : "outline"}>{isVideo ? "视频" : "图像"}</Badge>
            {template.aspectRatio ? (
              <Badge variant="outline">{template.aspectRatio}</Badge>
            ) : null}
            {isVideo && template.durationSec ? (
              <Badge variant="outline">{template.durationSec}s</Badge>
            ) : null}
          </div>
        </div>
      </div>

      {/* 右：三要素（对齐图2：产品/头像双列卡 + Required/Optional 角标）+ 重现按钮 */}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {/* 1+2. 更换产品（必选）+ 替换头像（可选）双列卡 */}
        <div className="grid grid-cols-2 gap-3">
          {/* 产品卡 */}
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-medium">
                更换产品 <span className="text-destructive">*</span>
              </p>
              {productId ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading || loading}
                  className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                >
                  {uploading ? <Loader2Icon className="size-3 animate-spin" /> : <ImagePlusIcon className="size-3" />}
                  上传产品图
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setPicker("product")}
              className="group relative flex aspect-square w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-border bg-card transition-colors hover:border-ring/60"
            >
              <span className="absolute top-1.5 right-1.5 z-10 rounded bg-background/75 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                必选
              </span>
              {selectedProduct ? (
                <>
                  {productCover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={ASSET_FILE_URL(productCover.id)}
                      alt={selectedProduct.name}
                      className="absolute inset-0 size-full object-cover"
                    />
                  ) : null}
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-2 pt-6 pb-1.5 text-white">
                    <span className="block truncate text-xs font-medium">{selectedProduct.name}</span>
                    <span className="block truncate text-[10px] text-white/70">
                      {productCover ? "点击更换产品 · 已有产品图" : "点击更换产品 · 暂无产品图"}
                    </span>
                  </span>
                </>
              ) : (
                <>
                  <span className="flex size-9 items-center justify-center rounded-full border border-border text-muted-foreground">
                    <PlusIcon className="size-4" />
                  </span>
                  <span className="text-xs font-medium">选择产品</span>
                </>
              )}
            </button>
          </div>

          {/* 头像卡 */}
          <div className="min-w-0 space-y-1.5">
            <p className="truncate text-sm font-medium">
              替换头像 <span className="text-xs font-normal text-muted-foreground">（可选）</span>
            </p>
            <button
              type="button"
              onClick={() => setPicker("avatar")}
              className="group relative flex aspect-square w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-border bg-card transition-colors hover:border-ring/60"
            >
              <span className="absolute top-1.5 right-1.5 z-10 rounded bg-background/75 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                可选
              </span>
              {selectedAvatar ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ASSET_FILE_URL(selectedAvatar.id)}
                    alt={selectedAvatar.fileName}
                    className="absolute inset-0 size-full object-cover"
                  />
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-2 pt-6 pb-1.5 text-white">
                    <span className="block truncate text-xs font-medium">{selectedAvatar.fileName}</span>
                    <span className="block truncate text-[10px] text-white/70">点击更换头像</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="flex size-9 items-center justify-center rounded-full border border-border text-muted-foreground">
                    <UserIcon className="size-4" />
                  </span>
                  <span className="text-xs font-medium">选择头像</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 3. 编辑描述（可选） */}
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            编辑描述 <span className="text-xs font-normal text-muted-foreground">（可选）</span>
          </p>
          <Textarea
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="补充产品卖点、活动信息或想要的风格，Agent 会写入脚本"
          />
        </div>

        {/* 数量步进 + 重现按钮（图像 ✦ N 张图 / 视频 ✦ N 条） */}
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <div className="flex items-center gap-1.5" role="group" aria-label={isVideo ? "出片数量" : "出图数量"}>
            {[1, 2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setCount(n)}
                aria-pressed={count === n}
                className={cn(
                  "size-7 rounded-md border text-xs transition-colors",
                  count === n
                    ? "border-ring bg-accent font-medium text-foreground"
                    : "border-border text-muted-foreground hover:border-ring/50 hover:text-foreground",
                )}
              >
                {n}
              </button>
            ))}
            <span className="ml-1 text-xs text-muted-foreground">
              {isVideo ? "条视频 / 镜头" : "张图 / 镜头"}
            </span>
            {(() => {
              const unitModel = initialModelId ?? (isVideo ? DEFAULT_STUDIO_VIDEO_MODEL_ID : DEFAULT_STUDIO_IMAGE_MODEL_ID)
              const unit = quoteStudioBilling({ modelId: unitModel, count: 1 })?.unitCny ?? 0
              return (
                <span className="ml-2 shrink-0 text-[11px] tabular-nums text-muted-foreground" title="官方指导价 × 汇率7.2 × (1+20% 项目损耗)；最终按分镜数结算">
                  {formatCny(unit)}/{isVideo ? "条" : "张"} · 本次 {formatCny(unit * count)}
                </span>
              )
            })()}
          </div>
          <Button variant="brand" onClick={handleRecreate} disabled={!productId || submitting}>
            {submitting ? (
              <>
                <Loader2Icon className="size-4 animate-spin" />
                编排中…
              </>
            ) : (
              <>重现{isVideo ? "视频" : "图像"} ✦ ×{count}</>
            )}
          </Button>
        </div>
      </div>
      </div>

      {/* 【了解更多】：同媒介形态模板（图像模板看图像、视频模板看视频），点击原地切换复刻对象 */}
      {moreCandidates.length > 0 && onSelectTemplate ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm font-medium">了解更多</p>
          <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-6">
            {moreCandidates.map((item) => {
              const itemIsVideo = categoryTab(item.category) === "video";
              const itemRef = item.code ? (refByCode.get(item.code) ?? null) : null;
              const itemImg = item.coverAssetId
                ? ASSET_FILE_URL(item.coverAssetId)
                : itemRef?.file
                  ? refUrl(itemRef.file)
                  : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.name}
                  onClick={() => onSelectTemplate(item)}
                  className={cn(
                    "group relative overflow-hidden rounded-lg border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
                    aspectClass(item.aspectRatio),
                    "border-border hover:border-ring/60",
                  )}
                >
                  {itemImg ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={itemImg}
                      alt={item.name}
                      loading="lazy"
                      className="absolute inset-0 size-full object-cover transition-transform group-hover:scale-105"
                    />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center bg-muted">
                      <PlayIcon className="size-4 text-muted-foreground/50" />
                    </span>
                  )}
                  {itemIsVideo ? (
                    <span className="absolute top-1 left-1 rounded bg-black/55 px-1 py-px text-[9px] text-white">
                      视频
                    </span>
                  ) : null}
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1 pt-4 pb-0.5 text-[9px] text-white">
                    {item.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>

      {/* 产品选择浮层 */}
      <Dialog open={picker === "product"} onOpenChange={(next) => { if (!next) setPicker(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选择要推广的产品</DialogTitle>
            <DialogDescription>产品图将作为图生图/图生视频的替换主体参考</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={productKeyword}
              onChange={(event) => setProductKeyword(event.target.value)}
              placeholder="搜索产品…"
              aria-label="搜索产品"
              className="h-9 w-full rounded-md bg-accent/40 px-3 pl-8 text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="max-h-72 overflow-y-auto">
            {matchedProducts.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                {productKeyword.trim() ? "没有匹配的产品" : "尚无产品，请先在「产品」页添加"}
              </p>
            ) : (
              matchedProducts.map((product) => {
                const cover = imageAssets.find((asset) => asset.productId === product.id) ?? null;
                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => {
                      setProductId(product.id);
                      setPicker(null);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent",
                      product.id === productId && "bg-accent/70",
                    )}
                  >
                    <span className="size-9 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                      {cover ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={ASSET_FILE_URL(cover.id)}
                          alt={product.name}
                          className="size-full object-cover"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{product.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {product.sku ? `SKU ${product.sku}` : "推广产品"}
                      </span>
                    </span>
                    {product.id === productId ? (
                      <CheckIcon className="size-4 shrink-0 text-brand" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 头像选择浮层 */}
      <Dialog open={picker === "avatar"} onOpenChange={(next) => { if (!next) setPicker(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>替换头像</DialogTitle>
            <DialogDescription>人物形象将作为图生图的人物一致性参考</DialogDescription>
          </DialogHeader>
          <div className="grid max-h-72 grid-cols-4 gap-2.5 overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                setAvatarAssetId("");
                setPicker(null);
              }}
              className={cn(
                "flex aspect-square items-center justify-center rounded-md border text-xs text-muted-foreground",
                avatarAssetId === ""
                  ? "border-brand ring-2 ring-brand/30"
                  : "border-border hover:border-ring/50",
              )}
            >
              不用
            </button>
            {imageAssets.map((asset) => (
              <button
                key={asset.id}
                type="button"
                title={asset.fileName}
                onClick={() => {
                  setAvatarAssetId(asset.id);
                  setPicker(null);
                }}
                className={cn(
                  "relative aspect-square overflow-hidden rounded-md border",
                  avatarAssetId === asset.id
                    ? "border-brand ring-2 ring-brand/30"
                    : "border-border hover:border-ring/50",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ASSET_FILE_URL(asset.id)}
                  alt={asset.fileName}
                  loading="lazy"
                  className="size-full object-cover"
                />
                {avatarAssetId === asset.id ? (
                  <CheckIcon className="absolute top-1 right-1 size-3.5 rounded-full bg-background/80 p-0.5 text-brand" />
                ) : null}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => void handleProductImageUpload(event.target.files)}
      />
    </>
  );
}
