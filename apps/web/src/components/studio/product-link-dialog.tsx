"use client";

/**
 * 营销工作室 · 产品链接一键视频弹窗（图4）
 *
 * 「只需提供产品链接，即可获得适用于 TikTok、Reels 和 Shorts 的广告素材」
 * 用户仅一个关键决策：粘贴产品链接（必需）；描述可选。
 * Agent 决策链：链接 → 匹配/自动建档产品 → 行业包/渠道派生 → 编排 → 脚本。
 * 「一键生成」键 → POST /api/growth/studio/runs（mode=product_link）→ onRunCreated 交由结果交付对话框
 */
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createStudioRun, type StudioAspectRatio, type StudioRunResult } from "./client";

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
      <DialogContent className="sm:max-w-lg">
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
    <div className="flex flex-col gap-4">
      {/* 1. 产品链接（必需） */}
      <div className="space-y-1.5">
        <p className="text-sm font-medium">
          产品链接 <span className="text-destructive">*</span>
        </p>
        <Input
          type="url"
          inputMode="url"
          value={productUrl}
          onChange={(event) => setProductUrl(event.target.value)}
          placeholder="https://your-store.com/products/..."
        />
        {productUrl.trim() && !urlValid ? (
          <p className="text-xs text-destructive">请输入有效的 http(s) 产品链接</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            链接未匹配到既有产品时，Agent 会自动建档（工作区需已有 BrandKit）
          </p>
        )}
      </div>

      {/* 2. 编辑描述（可选） */}
      <div className="space-y-1.5">
        <p className="text-sm font-medium">编辑描述（可选）</p>
        <Textarea
          rows={3}
          maxLength={500}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="补充产品卖点、活动信息或想要的风格，Agent 会写入脚本"
        />
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
          取消
        </Button>
        <Button variant="brand" onClick={handleCreate} disabled={!urlValid || submitting}>
          {submitting ? (
            <>
              <Loader2Icon className="size-4 animate-spin" />
              编排中…
            </>
          ) : (
            "一键生成"
          )}
        </Button>
      </div>
    </div>
  );
}
