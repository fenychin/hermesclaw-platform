"use client";

/**
 * 营销工作室 · 模板复刻弹窗（图5）
 *
 * 布局：左侧模板封面预览，右侧三步表单
 *   1. 更换产品（必需）—— Select，唯一必选项
 *   2. 替换头像（可选）—— 图片素材缩略图点选
 *   3. 编辑描述（可选）—— Textarea
 * 「重现」键 → POST /api/growth/studio/runs（服务端 auto-pilot 一键编排）
 * 成功后 onRunCreated(run) 由父级切换到结果交付对话框
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2Icon, PlayIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { cn } from "@/lib/utils";
import { contentFactoryFetch, type Asset, type Product } from "@/components/content-factory/client";
import { categoryLabel, createStudioRun, type StudioAspectRatio, type StudioRunResult } from "./client";

export interface StudioTemplateLite {
  id: string;
  name: string;
  category: string;
  coverAssetId: string | null;
  aspectRatio: string | null;
  durationSec: number | null;
}

const ASSET_FILE_URL = (assetId: string) =>
  `/api/content-factory/assets/${encodeURIComponent(assetId)}/file`;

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
  /** 输入栏已选数量：透传后端（1-4，每镜头变体数） */
  initialImageCount?: number;
  /** 输入栏已选分辨率（1K/2K/4K）：透传后端 */
  initialResolution?: "1K" | "2K" | "4K";
  /** 输入栏已选风格：透传后端 */
  initialStyleName?: string;
  /** 输入栏已选时长（秒）：透传后端 */
  initialDurationSec?: number;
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
}: TemplateRunDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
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
}) {
  const [products, setProducts] = useState<Product[]>([]);
  const [avatars, setAvatars] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [productId, setProductId] = useState(initialProductId);
  const [avatarAssetId, setAvatarAssetId] = useState(initialAvatarAssetId);
  const [description, setDescription] = useState(initialDescription);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      contentFactoryFetch<Product[]>("/api/content-factory/products"),
      contentFactoryFetch<Asset[]>("/api/content-factory/assets"),
    ])
      .then(([productRows, assetRows]) => {
        if (cancelled) return;
        setProducts(productRows);
        setAvatars(
          assetRows.filter(
            (row) =>
              !row.archivedAt &&
              typeof row.fileType === "string" &&
              row.fileType.startsWith("image/"),
          ),
        );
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
  }, []);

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
        ...(initialImageCount ? { imageCount: initialImageCount } : {}),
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
  }, [template, productId, avatarAssetId, description, initialAspectRatio, initialModelId, initialImageCount, initialResolution, initialStyleName, initialDurationSec, onOpenChange, onRunCreated]);

  return (
    <div className="flex flex-col gap-5 sm:flex-row">
      {/* 左：模板封面预览 */}
      <div className="flex shrink-0 flex-col gap-2 sm:w-48">
        <div
          className={cn(
            "relative w-full overflow-hidden rounded-lg border border-border bg-muted",
            aspectClass(template.aspectRatio),
          )}
        >
          {template.coverAssetId ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={ASSET_FILE_URL(template.coverAssetId)}
              alt={template.name}
              className="absolute inset-0 size-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center">
              <PlayIcon className="size-8 text-muted-foreground/50" />
            </div>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium leading-tight">{template.name}</p>
          <div className="flex items-center gap-1.5">
            <Badge variant="secondary">{categoryLabel(template.category)}</Badge>
            {template.aspectRatio ? (
              <Badge variant="outline">{template.aspectRatio}</Badge>
            ) : null}
            {template.durationSec ? (
              <Badge variant="outline">{template.durationSec}s</Badge>
            ) : null}
          </div>
        </div>
      </div>

      {/* 右：三步表单 */}
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {/* 1. 更换产品（必需） */}
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            更换产品 <span className="text-destructive">*</span>
          </p>
          {loading ? (
            <Skeleton className="h-9 w-full" />
          ) : products.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              尚无产品，请先在「产品」页添加
            </p>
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

        {/* 2. 替换头像（可选） */}
        {avatars.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">替换头像（可选）</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setAvatarAssetId("")}
                className={cn(
                  "flex size-14 items-center justify-center rounded-md border text-xs text-muted-foreground",
                  avatarAssetId === ""
                    ? "border-ring ring-2 ring-ring/30"
                    : "border-border hover:border-ring/50",
                )}
              >
                不用
              </button>
              {avatars.slice(0, 11).map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  title={asset.fileName}
                  onClick={() => setAvatarAssetId(asset.id)}
                  className={cn(
                    "size-14 overflow-hidden rounded-md border",
                    avatarAssetId === asset.id
                      ? "border-ring ring-2 ring-ring/30"
                      : "border-border hover:border-ring/50",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ASSET_FILE_URL(asset.id)}
                    alt={asset.fileName}
                    className="size-full object-cover"
                  />
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* 3. 编辑描述（可选） */}
        <div className="space-y-1.5">
          <p className="text-sm font-medium">编辑描述（可选）</p>
          <Textarea
            rows={3}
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
            onClick={handleRecreate}
            disabled={!productId || submitting}
          >
            {submitting ? (
              <>
                <Loader2Icon className="size-4 animate-spin" />
                编排中…
              </>
            ) : (
              "重现"
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
