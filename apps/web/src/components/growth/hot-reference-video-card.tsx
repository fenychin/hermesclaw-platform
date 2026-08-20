"use client";

import { useRef, useState, memo } from "react";
import { cn } from "@/lib/utils";
import { Play, Eye, Heart, Archive, CheckCircle2, AlertTriangle, Loader2, Trash2 } from "lucide-react";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

interface HotReferenceVideoCardProps {
  item: HotReferenceListItem;
  onClick?: (item: HotReferenceListItem) => void;
  /** 点击归档按钮回调（转存本地/OSS） */
  onArchive?: (id: string) => void;
  /** 删除该记录 */
  onDelete?: (id: string) => void;
  /** 当前卡片是否正在归档 */
  archiving?: boolean;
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
 * —— 点击打开详情模态框；标题区提供「归档」入口（转存视频直链）
 */
export const HotReferenceVideoCard = memo(function HotReferenceVideoCard({
  item,
  onClick,
  onArchive,
  onDelete,
  archiving = false,
}: HotReferenceVideoCardProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hover, setHover] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const status = item.videoArchiveStatus ?? "none";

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

  const handleArchive = (e: React.MouseEvent) => {
    e.stopPropagation();
    onArchive?.(item.id);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDelete?.(item.id);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onClick?.(item)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick?.(item);
        }
      }}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      className="group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-brand/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* 9:16 视频区 */}
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-muted">
        {/* 首帧封面 */}
        {item.coverUrl ? (
          <img
            src={item.coverUrl}
            alt=""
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

        {/* 顶部遮罩渐变 */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/60 to-transparent" />

        {/* 顶部标签 */}
        <div className="pointer-events-none absolute left-2 top-2 right-2 flex items-center gap-1.5 overflow-hidden">
          <span className="shrink-0 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            {item.category}
          </span>
          <span className="truncate rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white/90 backdrop-blur-sm">
            {item.hookType}
          </span>
        </div>

        {/* 右上角归档状态徽章 */}
        {status === "archived" && (
          <span className="pointer-events-none absolute right-2 top-2 flex items-center gap-0.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-success backdrop-blur-sm">
            <CheckCircle2 className="size-3" /> 已归档
          </span>
        )}
        {status === "failed" && (
          <span
            className="pointer-events-none absolute right-2 top-2 flex items-center gap-0.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-danger backdrop-blur-sm"
            title={item.videoArchiveError ?? "归档失败"}
          >
            <AlertTriangle className="size-3" /> 失败
          </span>
        )}

        {/* 播放图标（未 hover 时） */}
        {!hover && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-transform duration-200 group-hover:scale-110">
              <Play className="ml-0.5 size-5 text-white" fill="white" />
            </div>
          </div>
        )}

        {/* 底部数据条 */}
        <div className="pointer-events-none absolute bottom-0 left-0 right-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2.5 pb-2 pt-8 text-[10px] text-white/90">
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

      {/* 标题 + 归档操作区 */}
      <div className="flex flex-1 flex-col justify-start p-2.5">
        <p className="line-clamp-2 text-xs font-medium leading-relaxed text-foreground" title={item.title}>
          {item.title}
        </p>
        <div className="mt-1.5 flex items-center justify-between">
          {status === "archiving" || archiving ? (
            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> 归档中…
            </span>
          ) : status === "archived" ? (
            <span className="flex items-center gap-1 text-[10px] text-success">
              <CheckCircle2 className="size-3" /> 可直接播放
            </span>
          ) : (
            <button
              type="button"
              onClick={handleArchive}
              disabled={archiving}
              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground disabled:opacity-50"
              title={status === "failed" ? (item.videoArchiveError ?? "归档失败，点击重试") : "转存到本地/OSS 以便直接播放"}
            >
              {archiving ? <Loader2 className="size-3 animate-spin" /> : <Archive className="size-3" />}
              {archiving ? "归档中…" : status === "failed" ? "重试" : "归档"}
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center rounded-md px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:text-destructive"
              title="删除该记录"
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
