"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { X, Sparkles, Eye, Heart, MessageCircle, Share2, ExternalLink } from "lucide-react";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

interface HotReferenceDetailModalProps {
  item: HotReferenceListItem | null;
  open: boolean;
  onClose: () => void;
  onGenerate?: (item: HotReferenceListItem) => void;
}

function compactCount(s: string): string {
  const n = Number(s);
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

function platformLabel(p: string): string {
  const map: Record<string, string> = {
    TIKTOK: "TikTok",
    YOUTUBE_SHORTS: "YouTube Shorts",
    REELS: "Reels",
  };
  return map[p] ?? p;
}

/**
 * 爆款参考库视频详情模态框（图1 版式）
 * —— 左侧 9:16 视频播放器，右侧模板介绍 / 使用场景 / 商品图上传 / 提示词 / 生成按钮
 * —— 点击【生成】后显示所需积分
 */
export function HotReferenceDetailModal({
  item,
  open,
  onClose,
  onGenerate,
}: HotReferenceDetailModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [showCredits, setShowCredits] = useState(false);

  useEffect(() => {
    if (open) {
      setShowCredits(false);
      void videoRef.current?.play();
    } else {
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.currentTime = 0;
      }
    }
  }, [open, item?.id]);

  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-5xl overflow-hidden border-border bg-card p-0">
        <DialogHeader className="sr-only">
          <DialogTitle>{item.title}</DialogTitle>
        </DialogHeader>

        <div className="flex max-h-[85vh] flex-col md:flex-row">
          {/* 左侧：9:16 视频 */}
          <div className="relative flex items-center justify-center bg-black md:w-[45%]">
            <button
              type="button"
              onClick={onClose}
              className="absolute right-3 top-3 z-10 flex size-8 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
            >
              <X className="size-4" />
            </button>
            {item.videoUrl ? (
              <video
                ref={videoRef}
                src={item.videoUrl}
                controls
                autoPlay
                muted
                loop
                playsInline
                className="h-full max-h-[80vh] w-full object-contain"
                poster={item.coverUrl ?? undefined}
              />
            ) : item.coverUrl ? (
              <img
                src={item.coverUrl}
                alt={item.title}
                className="h-full max-h-[80vh] w-full object-contain"
              />
            ) : (
              <div className="flex aspect-[9/16] items-center justify-center text-muted-foreground">
                无预览
              </div>
            )}
          </div>

          {/* 右侧：模板信息与生成 */}
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5 md:p-6">
            {/* 标题与指标 */}
            <div>
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-base font-semibold leading-snug">{item.title}</h2>
                <a
                  href={item.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  title="查看原片"
                >
                  <ExternalLink className="size-4" />
                </a>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                  {platformLabel(item.platform)}
                </span>
                <span>{item.region}</span>
                <span>·</span>
                <span>{item.category}</span>
                <span className="flex items-center gap-1"><Eye className="size-3" />{compactCount(item.views)}</span>
                <span className="flex items-center gap-1"><Heart className="size-3" />{compactCount(item.likes)}</span>
                <span className="flex items-center gap-1"><MessageCircle className="size-3" />{compactCount(item.comments)}</span>
                <span className="flex items-center gap-1"><Share2 className="size-3" />{compactCount(item.shares)}</span>
              </div>
            </div>

            {/* 模板介绍 */}
            <div className="rounded-xl border border-border bg-secondary/40 p-4">
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
                <span className="inline-block h-3.5 w-1 rounded-full bg-brand" />
                模版介绍
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {item.intro ?? "暂无模板介绍"}
              </p>
            </div>

            {/* 使用场景 */}
            <div className="rounded-xl border border-border bg-secondary/40 p-4">
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
                <span className="inline-block h-3.5 w-1 rounded-full bg-brand" />
                使用场景
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {item.scenario ?? "暂无使用场景"}
              </p>
            </div>

            {/* 上传商品图片（占位） */}
            <div className="rounded-xl border border-border bg-secondary/40 p-4">
              <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
                <span className="inline-block h-3.5 w-1 rounded-full bg-brand" />
                上传商品图片（必填，最多 9 张）
              </h3>
              <div className="flex flex-wrap gap-2">
                <div className="flex aspect-square w-16 items-center justify-center rounded-lg border border-dashed border-border bg-card">
                  <span className="text-lg text-muted-foreground">+</span>
                </div>
                <div className="flex aspect-square w-16 items-center justify-center rounded-lg border border-dashed border-border bg-card">
                  <span className="text-xs text-muted-foreground">上传</span>
                </div>
              </div>
              <p className="mt-2 text-[10px] text-muted-foreground">已上传 0/9</p>
            </div>

            {/* 模板提示词 */}
            <div className="rounded-xl border border-border bg-secondary/40 p-4">
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
                <span className="inline-block h-3.5 w-1 rounded-full bg-brand" />
                模版提示词（选填）
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {item.promptHint ?? "请输入产品信息、卖点、价格及想要修改的内容，AI 会基于模版结构生成新的带货视频。"}
              </p>
            </div>

            {/* 底部：生成按钮 + 积分提示 */}
            <div className="mt-auto flex items-center justify-between gap-3 border-t border-border pt-4">
              <p className="text-xs text-muted-foreground">
                生成时间约 2-5 分钟，可在项目管理中查看进度
              </p>
              <Button
                onClick={() => {
                  if (!showCredits) {
                    setShowCredits(true);
                  } else {
                    onGenerate?.(item);
                  }
                }}
                className={cn(
                  "relative gap-2 bg-gradient-to-r from-pink-500 to-violet-600 text-white transition-all hover:from-pink-600 hover:to-violet-700",
                  showCredits && "pr-12",
                )}
              >
                <Sparkles className="size-4" />
                {!showCredits ? "生成" : "确认生成"}
                {showCredits && (
                  <span className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-semibold">
                    {item.credits ?? 75} 积分
                  </span>
                )}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
