"use client";

/**
 * 营销工作室 · 病毒广告改编弹窗（图3）
 *
 * 「粘贴一条病毒式传播的广告，把它变成你自己的广告——同样的噱头，同样的能量」
 * 用户仅两个关键决策：选择产品（必需）+ 粘贴病毒式广告（必需）；
 * 口播稿/描述为可选增强。其余（行业包/渠道/文案/镜头批准）交给 Agent 自动编排。
 * 「改编」键 → POST /api/growth/studio/runs（mode=viral）→ onRunCreated 交由结果交付对话框
 */
import { useCallback, useEffect, useState } from "react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectList,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { contentFactoryFetch, type Product } from "@/components/content-factory/client";
import { createStudioRun, type StudioAspectRatio, type StudioRunResult } from "./client";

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
      <DialogContent className="sm:max-w-xl">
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
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [productId, setProductId] = useState(initialProductId);
  const [adTitle, setAdTitle] = useState("");
  const [adSummary, setAdSummary] = useState("");
  const [adTranscript, setAdTranscript] = useState("");
  const [description, setDescription] = useState(initialDescription);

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

  const handleAdapt = useCallback(async () => {
    if (!productId || !adSummary.trim()) return;
    setSubmitting(true);
    try {
      const run = await createStudioRun({
        mode: "viral",
        productId,
        viralAd: {
          ...(adTitle.trim() ? { title: adTitle.trim() } : {}),
          summary: adSummary.trim(),
          ...(adTranscript.trim() ? { transcript: adTranscript.trim() } : {}),
        },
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
      toast.error(err instanceof Error ? err.message : "改编失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }, [productId, adTitle, adSummary, adTranscript, description, initialAspectRatio, initialModelId, initialImageCount, initialDurationSec, onOpenChange, onRunCreated]);

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 选择产品（必需） */}
      <div className="space-y-1.5">
        <p className="text-sm font-medium">
          选择产品 <span className="text-destructive">*</span>
        </p>
        {loading ? (
          <Skeleton className="h-9 w-full" />
        ) : products.length === 0 ? (
          <p className="text-sm text-muted-foreground">尚无产品，请先在「产品」页添加</p>
        ) : (
          <Select value={productId} onValueChange={(value) => setProductId(String(value))}>
            <SelectTrigger>
              <SelectValue placeholder="选择要推广的产品" />
            </SelectTrigger>
            <SelectContent>
              <SelectList>
                {products.map((product) => (
                  <SelectItem key={product.id} value={product.id}>
                    {product.sku ? `${product.name}（${product.sku}）` : product.name}
                  </SelectItem>
                ))}
              </SelectList>
            </SelectContent>
          </Select>
        )}
      </div>

      {/* 2. 粘贴病毒式广告（必需）：标题可选 + 内容必需 */}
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

      {/* 3. 原片口播稿（可选） */}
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

      {/* 4. 编辑描述（可选） */}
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

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
          取消
        </Button>
        <Button
          variant="brand"
          onClick={handleAdapt}
          disabled={!productId || !adSummary.trim() || submitting}
        >
          {submitting ? (
            <>
              <Loader2Icon className="size-4 animate-spin" />
              编排中…
            </>
          ) : (
            "改编"
          )}
        </Button>
      </div>
    </div>
  );
}
