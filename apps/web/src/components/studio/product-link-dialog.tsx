"use client";

/**
 * 营销工作室 · 产品链接一键视频弹窗（对齐图1 参考设计：产品链接两步流）
 *
 * Step 1（图1 版式）：Hero（粉色渐变图标块 + 「一键制作视频广告」+ 描述）
 *   + 链接输入区（🔗 图标内嵌，容器卡）+ 全宽「继续」（链接合法才可点）
 * Step 2：编辑描述（可选）+ 已建档提示 + 「上一步」/ 全宽「一键生成」
 *
 * 功能映射（后端契约不变：POST /api/growth/studio/runs mode=product_link）：
 *   链接 → 匹配/自动建档产品 → 行业包/渠道派生 → 编排 → 脚本（服务端 Auto-Pilot）。
 */
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeftIcon,
  Link2Icon,
  Loader2Icon,
  MousePointerClickIcon,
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
import { Textarea } from "@/components/ui/textarea";
import { createStudioRun, type StudioAspectRatio, type StudioRunResult } from "./client";
import { formatCny, quoteStudioBilling } from "@/lib/studio-billing";
import { DEFAULT_STUDIO_VIDEO_MODEL_ID } from "@/lib/studio-models";

interface ProductLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  /** Command Bar 暂存的描述：打开弹窗时预填（用户可在弹窗内改） */
  initialDescription?: string;
  /** 输入栏已选画幅比例：透传后端 aspectRatio */
  initialAspectRatio?: StudioAspectRatio;
  /** 输入栏已选视频模型：透传后端（视频链路） */
  initialModelId?: string;
  /** 输入栏已选数量：透传后端（1-4，每镜头变体数） */
  initialImageCount?: number;
  /** 输入栏已选时长：透传后端（秒） */
  initialDurationSec?: number;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function ProductLinkDialog({
  open,
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialDurationSec,
}: ProductLinkDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>一键视频广告</DialogTitle>
          <DialogDescription>
            只需产品链接，即可获得 TikTok / Reels / Shorts 广告素材——无需拍摄、剪辑或撰写文案
          </DialogDescription>
        </DialogHeader>

        <ProductLinkForm
          onOpenChange={onOpenChange}
          onRunCreated={onRunCreated}
          initialDescription={initialDescription ?? ""}
          initialAspectRatio={initialAspectRatio ?? "9:16"}
          initialModelId={initialModelId}
          initialImageCount={initialImageCount}
          initialDurationSec={initialDurationSec}
        />
      </DialogContent>
    </Dialog>
  );
}

function ProductLinkForm({
  onOpenChange,
  onRunCreated,
  initialDescription,
  initialAspectRatio,
  initialModelId,
  initialImageCount,
  initialDurationSec,
}: {
  onOpenChange: (open: boolean) => void;
  onRunCreated: (run: StudioRunResult) => void;
  initialDescription: string;
  initialAspectRatio: StudioAspectRatio;
  initialModelId?: string;
  initialImageCount?: number;
  initialDurationSec?: number;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState(false);
  const [productUrl, setProductUrl] = useState("");
  const [description, setDescription] = useState(initialDescription);

  const urlValid = useMemo(() => isValidHttpUrl(productUrl.trim()), [productUrl]);

  const handleCreate = useCallback(async () => {
    const url = productUrl.trim();
    if (!isValidHttpUrl(url)) return;
    setSubmitting(true);
    try {
      const run = await createStudioRun({
        mode: "product_link",
        productUrl: url,
        ...(description.trim() ? { description: description.trim() } : {}),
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
      toast.error(err instanceof Error ? err.message : "生成失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }, [productUrl, description, initialAspectRatio, initialModelId, initialImageCount, initialDurationSec, onOpenChange, onRunCreated]);

  return (
    <div className="flex flex-col gap-5">
      {step === 1 ? (
        <>
          {/* Hero（对齐图1：粉色渐变图标块 + 大标题 + 描述） */}
          <div className="space-y-3">
            <span className="flex size-12 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-md">
              <MousePointerClickIcon className="size-6 text-white" />
            </span>
            <h3 className="text-xl font-bold leading-tight">一键制作视频广告</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">
              只需提供产品链接，即可获得适用于 TikTok、Reels 和 Shorts 的广告素材，无需拍摄、剪辑或撰写广告文案。
            </p>
          </div>

          {/* 链接输入区（容器卡 + 🔗 内嵌图标） */}
          <div className="space-y-1.5">
            <div className="rounded-xl bg-accent/40 p-3">
              <div className="relative">
                <Link2Icon className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="url"
                  inputMode="url"
                  value={productUrl}
                  onChange={(event) => setProductUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && urlValid) setStep(2);
                  }}
                  placeholder="www.yourproduct.com"
                  aria-label="产品链接"
                  autoFocus
                  className="h-11 w-full rounded-lg border border-border bg-card pl-10 pr-3 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/50"
                />
              </div>
              {productUrl.trim() && !urlValid ? (
                <p className="mt-2 text-xs text-destructive">请输入有效的 http(s) 产品链接</p>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  链接未匹配到既有产品时，Agent 会自动建档（工作区需已有 BrandKit）
                </p>
              )}
            </div>
          </div>

          {/* 全宽「继续」（链接合法才可点） */}
          <Button
            onClick={() => {
              if (!urlValid) {
                toast.error("请先输入有效的 http(s) 产品链接");
                return;
              }
              setStep(2);
            }}
            disabled={!urlValid}
            variant="brand"
            className="w-full disabled:opacity-50"
          >
            继续
          </Button>
        </>
      ) : (
        <>
          {/* Step 2：编辑描述 + 生成 */}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">编辑描述（可选）</p>
            <Textarea
              rows={4}
              maxLength={500}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="补充产品卖点、活动信息或想要的风格，Agent 会写入脚本"
              autoFocus
            />
          </div>

          <div className="rounded-lg bg-accent/40 px-3 py-2.5">
            <p className="truncate text-xs text-muted-foreground">
              <Link2Icon className="mr-1 inline size-3" />
              {productUrl.trim()}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              链接未匹配到既有产品时，Agent 会自动建档（工作区需已有 BrandKit）
            </p>
          </div>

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
              onClick={() => void handleCreate()}
              disabled={submitting}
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
                  一键生成
                </>
              )}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
