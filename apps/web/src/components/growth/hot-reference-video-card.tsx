"use client";

import { useRef, useState, memo } from "react";
import { cn } from "@/lib/utils";
import { Play, Eye, Heart } from "lucide-react";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

interface HotReferenceVideoCardProps {
  item: HotReferenceListItem;
  onClick?: (item: HotReferenceListItem) => void;
}

function compactCount(s: string): string {
  const n = Number(s);
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

/**
 * 爆款参考库 9:16 竖版视频卡片
 * —— 静态显示首帧封面，鼠标悬浮播放视频（静音循环）
 * —— 点击打开详情模态框
 */
export const HotReferenceVideoCard = memo(function HotReferenceVideoCard({
  item,
  onClick,
}: HotReferenceVideoCardProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hover, setHover] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const handleEnter = () => {
    setHover(true);
    const v = videoRef.current;
    if (v && v.paused) {
      v.muted = true;
      v.play().catch(() => undefined);
    }
  };

  const handleLeave = () => {
    setHover(false);
    const v = videoRef.current;
    if (v && !v.paused) {
      v.pause();
      v.currentTime = 0;
    }
  };

  return (
    <button
      type="button"
      onClick={() => onClick?.(item)}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleEnter}
      onBlur={handleLeave}
      className="group relative flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-brand/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* 9:16 视频区 */}
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-black">
        {/* 首帧封面 */}
        {item.coverUrl ? (
          <img
            src={item.coverUrl}
            alt={item.title}
            loading="lazy"
            onLoad={() => setLoaded(true)}
            className={cn(
              "absolute inset-0 h-full w-full object-cover transition-opacity duration-300",
              hover ? "opacity-0" : "opacity-100",
            )}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-muted to-muted/50">
            <Play className="size-8 text-muted-foreground/60" />
          </div>
        )}

        {/* 悬浮播放视频 */}
        {item.videoUrl && (
          <video
            ref={videoRef}
            src={item.videoUrl}
            muted
            loop
            playsInline
            preload="none"
            className={cn(
              "absolute inset-0 h-full w-full object-cover transition-opacity duration-300",
              hover ? "opacity-100" : "opacity-0",
            )}
          />
        )}

        {/* 播放图标（未 hover 时） */}
        {!hover && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-transform duration-200 group-hover:scale-110">
              <Play className="ml-0.5 size-5 text-white" fill="white" />
            </div>
          </div>
        )}

        {/* 顶部标签 */}
        <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
          <span className="rounded bg-black/50 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            {item.category}
          </span>
          <span className="rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white/90 backdrop-blur-sm">
            {item.hookType}
          </span>
        </div>

        {/* 底部数据条 */}
        <div className="pointer-events-none absolute bottom-0 left-0 right-0 flex items-center justify-between bg-gradient-to-t from-black/70 to-transparent px-2 pb-2 pt-8 text-[10px] text-white/90">
          <span className="flex items-center gap-1">
            <Eye className="size-3" />
            {compactCount(item.views)}
          </span>
          <span className="flex items-center gap-1">
            <Heart className="size-3" />
            {compactCount(item.likes)}
          </span>
        </div>
      </div>

      {/* 标题区 */}
      <div className="flex flex-1 flex-col justify-between p-2.5">
        <p className="line-clamp-2 text-xs font-medium leading-snug" title={item.title}>
          {item.title}
        </p>
      </div>
    </button>
  );
});
