"use client";

/**
 * 营销工作室 · 病毒广告改编弹窗（对齐图1 参考设计：广告参考两步流）
 *
 * Step 1（图1 版式）：Hero（图标 + 「从病毒式广告中汲取灵感」+ 描述）
 *   + 「参考广告视频」三卡区（上传你的视频 / 产品(必选) / 风格(可选)）+ 全宽「继续」
 * Step 2：粘贴区（广告标题/爆款文案(必填)/口播稿/编辑描述）+ 全宽「改编」
 *
 * 功能映射（后端契约不变：POST /api/growth/studio/runs mode=viral）：
 *   - 上传你的视频：/api/files/upload → 素材库 Asset（purpose=viral-reference，
 *     授权自持），提交时以「[参考视频] 文件名」注入描述供 Agent 借鉴镜头与节奏
 *   - 产品（必选）：点击打开选择浮层（搜索 + 首图，与复刻弹窗同源）
 *   - 风格（可选）：风格类目浮层，选中以「[风格] 类目」注入描述
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeftIcon,
  Check as CheckIcon,
  ClapperboardIcon,
  DownloadIcon,
  Loader2Icon,
  PlusIcon,
  Search as SearchIcon,
  SparklesIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { STYLE_MEDIUM_GROUPS } from "@/lib/studio-styles";
import { contentFactoryFetch, type Asset, type Product } from "@/components/content-factory/client";
import { createStudioRun, type StudioAspectRatio, type StudioRunResult } from "./client";
import { formatCny, quoteStudioBilling } from "@/lib/studio-billing";
import { DEFAULT_STUDIO_VIDEO_MODEL_ID } from "@/lib/studio-models";

/** 参考视频上传大小上限（与通用上传服务对齐，防白传） */
const REF_VIDEO_MAX_BYTES = 200 * 1024 * 1024;

/** 风格类目平铺（图1「风格」卡选项；来自参考素材库类目分组） */
const STYLE_OPTIONS = STYLE_MEDIUM_GROUPS.flatMap((medium) =>
  medium.groups.map((group) => ({ label: `${group.label}`, medium: medium.medium })),
);

interface ViralAdDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  /** Command Bar 暂存的描述：打开弹窗时预填（用户可在弹窗内改） */
  initialDescription?: string;
  /** 输入栏已选产品：预填并免去重复选择 */
  initialProductId?: string;
  /** 输入栏已选画幅比例：透传后端 aspectRatio */
  initialAspectRatio?: StudioAspectRatio;
  /** 输入栏已选视频模型：透传后端（视频链路） */
  initialModelId?: string;
  /** 输入栏已选数量：透传后端（1-4，每镜头变体数） */
  initialImageCount?: number;
  /** 输入栏已选时长：透传后端（秒） */
  initialDurationSec?: number;
}

export function ViralAdDialog({
  open,
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialProductId,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialDurationSec,
}: ViralAdDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>病毒广告改编</DialogTitle>
          <DialogDescription>
            粘贴一条爆款广告，Agent 复刻它的噱头与节奏用来推销你的产品（只借鉴结构，不复刻原文）
          </DialogDescription>
        </DialogHeader>

        <ViralAdForm
          onOpenChange={onOpenChange}
          onRunCreated={onRunCreated}
          initialDescription={initialDescription ?? ""}
          initialProductId={initialProductId ?? ""}
          initialAspectRatio={initialAspectRatio ?? "9:16"}
          initialModelId={initialModelId}
          initialImageCount={initialImageCount}
          initialDurationSec={initialDurationSec}
        />
      </DialogContent>
    </Dialog>
  );
}

function ViralAdForm({
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialProductId,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialDurationSec,
}: {
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  initialDescription: string;
  initialProductId: string;
  initialAspectRatio: StudioAspectRatio;
  initialModelId?: string;
  initialImageCount?: number;
  initialDurationSec?: number;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [picker, setPicker] = useState<"product" | "style" | null>(null);
  const [productKeyword, setProductKeyword] = useState("");
  const videoInputRef = useRef<HTMLInputElement>(null);

  const [productId, setProductId] = useState(initialProductId);
  const [styleLabel, setStyleLabel] = useState<string | null>(null);
  /** 参考视频（上传后登记素材库；提交时注入描述供 Agent 借鉴） */
  const [refVideo, setRefVideo] = useState<{ assetId: string; fileName: string } | null>(null);
  const [adTitle, setAdTitle] = useState("");
  const [adSummary, setAdSummary] = useState("");
  const [adTranscript, setAdTranscript] = useState("");
  const [description, setDescription] = useState(initialDescription);

  const selectedProduct = products.find((product) => product.id === productId) ?? null;

  const matchedProducts = (() => {
    const kw = productKeyword.trim().toLowerCase();
    if (!kw) return products;
    return products.filter(
      (product) =>
        product.name.toLowerCase().includes(kw) || (product.sku ?? "").toLowerCase().includes(kw),
    );
  })();

  useEffect(() => {
    let cancelled = false;
    contentFactoryFetch<Product[]>("/api/content-factory/products")
      .then((rows) => {
        if (!cancelled) setProducts(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "产品加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** 参考视频上传：/api/files/upload → 素材库 Asset（purpose=viral-reference，授权自持） */
  const handleVideoUpload = useCallback(async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      toast.error("请选择视频文件");
      return;
    }
    if (file.size > REF_VIDEO_MAX_BYTES) {
      toast.error("视频不能超过 200MB");
      return;
    }
    setUploadingVideo(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("autoParse", "false");
      const upRes = await fetch("/api/files/upload", { method: "POST", body: form });
      const upJson = (await upRes.json().catch(() => null)) as
        | { data?: { file?: { name?: string; url?: string; mimeType?: string; size?: number } }; error?: string }
        | null;
      if (!upRes.ok || !upJson?.data?.file?.url) {
        throw new Error(upJson?.error ?? `视频上传失败（${upRes.status}）`);
      }
      const rec = upJson.data.file;
      const asset = await contentFactoryFetch<Asset>("/api/content-factory/assets", {
        method: "POST",
        body: JSON.stringify({
          fileName: rec.name ?? file.name,
          fileType: rec.mimeType ?? file.type,
          fileSize: rec.size ?? file.size,
          fileUrl: rec.url,
          licenseStatus: "declared",
          licenseNote: "病毒广告改编参考视频，用户自上传，授权自持",
          purpose: "viral-reference",
          source: "studio-viral-ad",
        }),
      });
      setRefVideo({ assetId: asset.id, fileName: asset.fileName });
      toast.success("参考视频已上传，改编时将告知 Agent 借鉴其镜头与节奏");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "视频上传失败");
    } finally {
      setUploadingVideo(false);
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  }, []);

  const handleAdapt = useCallback(async () => {
    if (!productId || !adSummary.trim()) return;
    setSubmitting(true);
    try {
      // 参考视频 / 风格以标记注入描述（后端契约不变：viralAd 承接噱头，description 承接意图）
      const injected = [
        description.trim(),
        refVideo ? `[参考视频] ${refVideo.fileName}（借鉴其镜头与节奏）` : null,
        styleLabel ? `[风格] ${styleLabel}` : null,
      ]
        .filter((item): item is string => item !== null && item.length > 0)
        .join("\n");
      const run = await createStudioRun({
        mode: "viral",
        productId,
        viralAd: {
          ...(adTitle.trim() ? { title: adTitle.trim() } : {}),
          summary: adSummary.trim(),
          ...(adTranscript.trim() ? { transcript: adTranscript.trim() } : {}),
        },
        ...(injected ? { description: injected } : {}),
        aspectRatio: initialAspectRatio,
        ...(initialModelId ? { modelId: initialModelId } : {}),
        ...(initialImageCount ? { imageCount: initialImageCount } : {}),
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
      toast.error(err instanceof Error ? err.message : "改编失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }, [productId, adTitle, adSummary, adTranscript, description, refVideo, styleLabel, initialAspectRatio, initialModelId, initialImageCount, initialDurationSec, onOpenChange, onRunCreated]);

  return (
    <div className="flex flex-col gap-5">
      {step === 1 ? (
        <>
          {/* Hero（对齐图1：粉色渐变图标块 + 大标题 + 描述） */}
          <div className="space-y-3">
            <span className="flex size-12 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-md">
              <ClapperboardIcon className="size-6 text-white" />
            </span>
            <h3 className="text-xl font-bold leading-tight">从病毒式广告中汲取灵感</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">
              粘贴一条病毒式传播的广告，然后把它变成你自己的广告——同样的噱头，同样的能量，现在用来推销你的产品。
            </p>
          </div>

          {/* 参考广告视频三卡区 */}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">参考广告视频</p>
            <div className="rounded-xl bg-accent/40 p-3">
              <div className="grid grid-cols-[1fr_auto_auto] gap-2.5">
                {/* 大卡：上传你的视频 */}
                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  disabled={uploadingVideo}
                  className="flex min-h-24 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-card px-3 text-center transition-colors hover:border-ring/60 disabled:opacity-60"
                >
                  {uploadingVideo ? (
                    <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                  ) : (
                    <span className="flex size-9 items-center justify-center rounded-full bg-accent">
                      {refVideo ? (
                        <CheckIcon className="size-4 text-emerald-500" />
                      ) : (
                        <DownloadIcon className="size-4 text-muted-foreground" />
                      )}
                    </span>
                  )}
                  {refVideo ? (
                    <>
                      <span className="max-w-full truncate px-2 text-xs font-medium">{refVideo.fileName}</span>
                      <span className="text-[10px] text-muted-foreground">点击重新上传</span>
                    </>
                  ) : (
                    <>
                      <span className="text-xs font-medium">上传你的视频</span>
                      <span className="text-[10px] text-muted-foreground">拖到上传区域</span>
                    </>
                  )}
                </button>
                {/* 小卡：产品（必选） */}
                <button
                  type="button"
                  onClick={() => setPicker("product")}
                  className={cn(
                    "flex min-h-24 w-24 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-card px-2 text-center transition-colors hover:border-ring/60",
                    selectedProduct ? "border-solid border-ring/60" : "border-border",
                  )}
                >
                  {selectedProduct ? (
                    <CheckIcon className="size-4 text-brand" />
                  ) : (
                    <span className="flex size-6 items-center justify-center rounded-full border border-border text-muted-foreground">
                      <PlusIcon className="size-3" />
                    </span>
                  )}
                  <span className="w-full truncate text-[11px] font-medium">
                    {selectedProduct ? selectedProduct.name : "产品"}
                  </span>
                </button>
                {/* 小卡：风格（可选） */}
                <button
                  type="button"
                  onClick={() => setPicker("style")}
                  className={cn(
                    "flex min-h-24 w-24 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-card px-2 text-center transition-colors hover:border-ring/60",
                    styleLabel ? "border-solid border-ring/60" : "border-border",
                  )}
                >
                  {styleLabel ? (
                    <CheckIcon className="size-4 text-brand" />
                  ) : (
                    <span className="flex size-6 items-center justify-center rounded-full border border-border text-muted-foreground">
                      <PlusIcon className="size-3" />
                    </span>
                  )}
                  <span className="w-full truncate text-[11px] font-medium">{styleLabel ?? "风格"}</span>
                </button>
              </div>
              {!selectedProduct ? (
                <p className="mt-2 text-xs text-muted-foreground">产品为必选项：选择要推广的产品后才能继续</p>
              ) : null}
            </div>
          </div>

          {/* 全宽「继续」 */}
          <Button
            onClick={() => {
              if (!productId) {
                toast.error("请先选择要推广的产品");
                setPicker("product");
                return;
              }
              setStep(2);
            }}
            variant="brand"
            className="w-full"
          >
            继续
          </Button>
        </>
      ) : (
        <>
          {/* Step 2：粘贴区 */}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">
              粘贴病毒式广告 <span className="text-destructive">*</span>
            </p>
            <Input
              value={adTitle}
              maxLength={200}
              onChange={(event) => setAdTitle(event.target.value)}
              placeholder="广告标题（可选）"
            />
            <Textarea
              rows={5}
              maxLength={2000}
              value={adSummary}
              onChange={(event) => setAdSummary(event.target.value)}
              placeholder="粘贴爆款广告的文案或它的核心玩法描述——同样的噱头，同样的能量"
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium">原片口播稿（可选）</p>
            <Textarea
              rows={3}
              maxLength={5000}
              value={adTranscript}
              onChange={(event) => setAdTranscript(event.target.value)}
              placeholder="若有视频逐字稿，粘贴后改编更贴近原节奏"
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium">编辑描述（可选）</p>
            <Textarea
              rows={2}
              maxLength={500}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="补充产品卖点、活动信息或想要的风格，Agent 会写入脚本"
            />
          </div>

          {/* 已选上下文回显 */}
          {refVideo || styleLabel ? (
            <p className="text-xs text-muted-foreground">
              已附：{refVideo ? `参考视频 ${refVideo.fileName}` : ""}
              {refVideo && styleLabel ? " · " : ""}
              {styleLabel ? `风格 ${styleLabel}` : ""}
            </p>
          ) : null}

          {/* 成本透明（生成前）：视频链路单价说明，最终按分镜数结算 */}
          <p className="text-xs text-muted-foreground">
            视频生成 {formatCny(quoteStudioBilling({ modelId: initialModelId ?? DEFAULT_STUDIO_VIDEO_MODEL_ID, count: 1 })?.unitCny ?? 0)}/条（官方指导价 + 20% 项目损耗）· 编排后按分镜数出精确预估
          </p>

          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setStep(1)} disabled={submitting}>
              <ArrowLeftIcon className="size-4" />
              上一步
            </Button>
            <Button
              onClick={() => void handleAdapt()}
              disabled={!adSummary.trim() || submitting}
              variant="brand"
              className="flex-1"
            >
              {submitting ? (
                <>
                  <Loader2Icon className="size-4 animate-spin" />
                  编排中…
                </>
              ) : (
                <>
                  <SparklesIcon className="size-4" />
                  改编
                </>
              )}
            </Button>
          </div>
        </>
      )}

      {/* 产品选择浮层 */}
      <Dialog open={picker === "product"} onOpenChange={(next) => { if (!next) setPicker(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选择要推广的产品</DialogTitle>
            <DialogDescription>产品将作为改编后广告的推广主体</DialogDescription>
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
            {loading ? (
              <div className="flex flex-col gap-2 p-1">
                {Array.from({ length: 3 }).map((_, index) => (
                  <Skeleton key={index} className="h-10 w-full rounded-md" />
                ))}
              </div>
            ) : matchedProducts.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                {productKeyword.trim() ? "没有匹配的产品" : "尚无产品，请先在「产品」页添加"}
              </p>
            ) : (
              matchedProducts.map((product) => (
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
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 风格选择浮层 */}
      <Dialog open={picker === "style"} onOpenChange={(next) => { if (!next) setPicker(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选择风格（可选）</DialogTitle>
            <DialogDescription>风格将注入改编意图，Agent 会写入脚本</DialogDescription>
          </DialogHeader>
          <div className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                setStyleLabel(null);
                setPicker(null);
              }}
              className={cn(
                "flex h-16 items-center justify-center rounded-md border text-xs text-muted-foreground",
                styleLabel === null
                  ? "border-brand ring-2 ring-brand/30"
                  : "border-border hover:border-ring/50",
              )}
            >
              不用
            </button>
            {STYLE_OPTIONS.map((option) => (
              <button
                key={`${option.medium}-${option.label}`}
                type="button"
                onClick={() => {
                  setStyleLabel(option.label);
                  setPicker(null);
                }}
                className={cn(
                  "relative flex h-16 flex-col items-center justify-center gap-0.5 rounded-md border text-center transition-colors",
                  styleLabel === option.label
                    ? "border-brand ring-2 ring-brand/30"
                    : "border-border hover:border-ring/50",
                )}
              >
                <span className="text-xs font-medium">{option.label}</span>
                <span className="text-[10px] text-muted-foreground">{option.medium}</span>
                {styleLabel === option.label ? (
                  <CheckIcon className="absolute top-1 right-1 size-3.5 text-brand" />
                ) : null}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <input
        ref={videoInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(event) => void handleVideoUpload(event.target.files)}
      />
    </div>
  );
}
