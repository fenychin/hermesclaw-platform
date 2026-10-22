"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Sparkles, Heart, MessageCircle, Share2, Plus, ChevronDown, Check,
  Play, Pause, VolumeX, Volume2, Settings, Maximize,
  Monitor, Clock, Globe, Music2, Smartphone, Square,
} from "lucide-react";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";

interface HotReferenceDetailModalProps {
  item: HotReferenceListItem | null;
  open: boolean;
  onClose: () => void;
  onGenerate?: (
    item: HotReferenceListItem,
    extra?: {
      images?: string[];
      prompt?: string;
      aspectRatio?: string;
      generationMode?: string;
      duration?: number;
      locale?: string;
      resolution?: string;
      count?: number;
    }
  ) => void;
}

function compactCount(s: string): string {
  const n = Number(s);
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

function aspectRatioIcon(value: string) {
  if (value === "9:16") return <Smartphone className="size-3.5" />;
  if (value === "16:9") return <Monitor className="size-3.5" />;
  return <Square className="size-3.5" />;
}

// 选项配置定义
const ASPECT_RATIO_OPTIONS = [
  { value: "9:16", label: "9:16" },
  { value: "16:9", label: "16:9" },
  { value: "1:1", label: "1:1" },
];

const GENERATION_MODES = [
  { value: "mini", label: "Mini 模式", tag: "5折", desc: "快速出片 · 低成本" },
  { value: "fast", label: "快速模式", tag: "8折", desc: "均衡质量 · 效率高" },
  { value: "hq", label: "高质模式", desc: "高清画质 · 细节饱满" },
  { value: "seedance", label: "Seedance 2.5", desc: "旗舰模型 · 动作一致" },
];

const DURATION_OPTIONS = [
  { value: 10, label: "10s" },
  { value: 15, label: "15s" },
  { value: 30, label: "30s" },
];

const LOCALE_OPTIONS = [
  { value: "en", label: "文案语言: 英语", short: "英语" },
  { value: "zh", label: "文案语言: 中文", short: "中文" },
  { value: "ja", label: "文案语言: 日语", short: "日语" },
  { value: "de", label: "文案语言: 德语", short: "德语" },
];

const RESOLUTION_OPTIONS = [
  { value: "480p", label: "480P" },
  { value: "720p", label: "720P" },
  { value: "1080p", label: "1080P" },
];

const COUNT_OPTIONS = [
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3" },
];

/**
 * 爆款参考库视频详情/复刻配置模态框（对标图 2/图 3 标准设计）
 * —— 16:9 比例开阔弹窗尺寸
 * —— 移除内层重复的 X 图标，保留 Dialog 统一关闭按钮
 * —— 视频设置六联排支持图 2/图 3 风格暗黑紫色 Popover 展开选择
 */
export function HotReferenceDetailModal({
  item,
  open,
  onClose,
  onGenerate,
}: HotReferenceDetailModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 表单状态
  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const [promptText, setPromptText] = useState("");

  // 视频播放器控制状态
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [durationSec, setDurationSec] = useState(15);
  /** 视频源加载失败标记（无效/被墙的 videoUrl → 回退封面图，避免 autoPlay unhandledRejection） */
  const [videoError, setVideoError] = useState(false);

  // 视频设置参数（对标图 2/图 3）
  const [aspectRatio, setAspectRatio] = useState("9:16");
  const [generationMode, setGenerationMode] = useState("mini");
  const [duration, setDuration] = useState<number>(15);
  const [locale, setLocale] = useState("en");
  const [resolution, setResolution] = useState("480p");
  const [count, setCount] = useState<number>(1);

  useEffect(() => {
    if (open) {
      setUploadedImages([]);
      setPromptText("");
      setAspectRatio("9:16");
      setGenerationMode("mini");
      setDuration(15);
      setLocale("en");
      setResolution("480p");
      setCount(1);
      setIsPlaying(true);
      setIsMuted(true);
      setCurrentTime(0);
      setVideoError(false);
      videoRef.current?.play().catch(() => {
        // 视频源未就绪/加载失败：静默降级（不触发 unhandledRejection）
        setIsPlaying(false);
      });
    } else {
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.currentTime = 0;
      }
    }
  }, [open, item?.id]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => setIsPlaying(false));
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    setCurrentTime(v.currentTime);
    if (v.duration && !Number.isNaN(v.duration)) {
      setDurationSec(v.duration);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    const urls: string[] = [];
    Array.from(files).forEach((file) => {
      if (uploadedImages.length + urls.length < 9) {
        urls.push(URL.createObjectURL(file));
      }
    });
    setUploadedImages((prev) => [...prev, ...urls].slice(0, 9));
    e.target.value = "";
  };

  const removeImage = (idx: number) => {
    setUploadedImages((prev) => prev.filter((_, i) => i !== idx));
  };

  if (!item) return null;

  // 动态积分计算
  const modeCreditsMap: Record<string, number> = {
    mini: 30,
    fast: 45,
    hq: 60,
    seedance: 75,
  };
  const baseCredits = modeCreditsMap[generationMode] ?? 30;
  const durationMultiplier = duration === 30 ? 1.5 : duration === 10 ? 0.8 : 1;
  const resolutionMultiplier = resolution === "1080p" ? 1.5 : resolution === "720p" ? 1.2 : 1;
  const totalCredits = Math.round(baseCredits * durationMultiplier * resolutionMultiplier * count);

  const handleConfirm = () => {
    onGenerate?.(item, {
      images: uploadedImages,
      prompt: promptText,
      aspectRatio,
      generationMode,
      duration,
      locale,
      resolution,
      count,
    });
  };

  const creatorName = item.creatorHandle ? item.creatorHandle.replace(/^@/, "") : "Sadie Lady";
  const creatorHandle = item.creatorHandle ?? "@sadiemarie0222";

  const selectedMode = GENERATION_MODES.find((m) => m.value === generationMode) ?? GENERATION_MODES[0];
  const selectedLocale = LOCALE_OPTIONS.find((l) => l.value === locale) ?? LOCALE_OPTIONS[0];

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        showCloseButton={true}
        className="max-w-5xl overflow-hidden rounded-lg border border-border bg-card p-0 text-card-foreground sm:max-w-5xl md:max-w-6xl xl:max-w-6xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>爆款复刻配置 - {item.title}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col md:flex-row min-h-[580px]">
          {/* 左侧：原视频预览 (9:16 卡片式设计，占约 35% 宽度形成 16:9 舒展比例) */}
          <div className="flex flex-col bg-background p-6 md:w-[36%] border-r border-border/40">
            <span className="mb-3 text-xs font-medium text-muted-foreground">原视频预览</span>
            <div className="group relative aspect-[9/16] w-full max-w-[320px] mx-auto overflow-hidden rounded-lg bg-black ring-1 ring-border">
              {item.videoUrl && !videoError ? (
                <video
                  ref={videoRef}
                  src={item.videoUrl}
                  autoPlay
                  muted={isMuted}
                  loop
                  playsInline
                  onTimeUpdate={handleTimeUpdate}
                  onError={() => setVideoError(true)}
                  className="h-full w-full object-cover"
                  poster={item.coverUrl ?? undefined}
                />
              ) : item.coverUrl ? (
                <img
                  src={item.coverUrl}
                  alt={item.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-muted-foreground">
                  无预览
                </div>
              )}

              {/* 顶部：作者信息 + 平台图标（视频叠加层，白/黑渐变豁免） */}
              <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 via-black/40 to-transparent p-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="size-8 overflow-hidden rounded-full border border-white/20 bg-brand-muted p-0.5">
                      <img
                        src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=100&h=100&q=80"
                        alt="avatar"
                        className="h-full w-full rounded-full object-cover"
                      />
                    </div>
                    <div>
                      <div className="text-xs font-semibold leading-none text-white drop-shadow">
                        {creatorName}
                      </div>
                      <div className="mt-0.5 text-[10px] text-white/70 drop-shadow">
                        {creatorHandle}
                      </div>
                    </div>
                  </div>
                  <div className="flex size-6 items-center justify-center rounded-full bg-black/40 text-white/90 backdrop-blur-sm">
                    <Music2 className="size-3.5" />
                  </div>
                </div>
              </div>

              {/* 右侧互动指标（视频叠加层，白字豁免） */}
              <div className="pointer-events-none absolute bottom-14 right-3 flex flex-col items-center gap-3 text-white drop-shadow">
                <div className="flex flex-col items-center gap-0.5">
                  <div className="flex size-8 items-center justify-center rounded-full bg-black/30 backdrop-blur-sm">
                    <Heart className="size-4 fill-white text-white" />
                  </div>
                  <span className="text-[10px] font-medium">{compactCount(item.likes)}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5">
                  <div className="flex size-8 items-center justify-center rounded-full bg-black/30 backdrop-blur-sm">
                    <MessageCircle className="size-4 fill-white text-white" />
                  </div>
                  <span className="text-[10px] font-medium">{compactCount(item.comments)}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5">
                  <div className="flex size-8 items-center justify-center rounded-full bg-black/30 backdrop-blur-sm">
                    <Share2 className="size-4 fill-white text-white" />
                  </div>
                  <span className="text-[10px] font-medium">{compactCount(item.shares)}</span>
                </div>
              </div>

              {/* 底部播放控制条（视频叠加层，白字豁免） */}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-3 pt-6">
                {/* 进度条 */}
                <div className="relative mb-2 h-1 w-full overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full bg-brand transition-all duration-100"
                    style={{ width: `${(currentTime / (durationSec || 15)) * 100}%` }}
                  />
                </div>
                {/* 控制按钮与时间 */}
                <div className="flex items-center justify-between text-xs text-white/90">
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={togglePlay} className="hover:text-white">
                      {isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
                    </button>
                    <button type="button" onClick={toggleMute} className="hover:text-white">
                      {isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                    </button>
                    <span className="text-[10px] text-white/70">
                      {formatTime(currentTime)}/{formatTime(durationSec)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-white/70">
                    <button type="button" className="hover:text-white"><Settings className="size-4" /></button>
                    <button type="button" className="hover:text-white"><Maximize className="size-4" /></button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 右侧：爆款复刻配置 (占约 64% 空间) */}
          <div className="flex flex-1 flex-col justify-between p-7">
            <div>
              {/* 头部标题与副标（已去除内部重复 X 按钮） */}
              <div className="flex items-center gap-3">
                <div className="flex size-10 items-center justify-center rounded-lg bg-brand text-brand-foreground">
                  <Sparkles className="size-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-foreground">爆款复刻配置</h2>
                  <p className="text-xs text-muted-foreground">设置你的复刻参数，AI 将基于原视频生成全新内容</p>
                </div>
              </div>

              {/* 上传商品图片 (必填，最多 9 张) */}
              <div className="mt-5">
                <div className="flex items-center gap-1">
                  <span className="text-xs font-medium text-foreground">上传商品图片（必填，最多 9 张）</span>
                  <span className="text-xs text-danger">*</span>
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  最多 9 张白底商品图（多角度可提升视频一致性）。带模特请至【模特商品图】上传。
                </p>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*"
                  className="hidden"
                  onChange={handleFileUpload}
                />

                <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                  {/* 示例占位图 */}
                  <div className="relative aspect-square w-14 overflow-hidden rounded-md border border-dashed border-border bg-muted p-1">
                    <img
                      src="https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=100&h=100&q=80"
                      alt="示例"
                      className="h-full w-full rounded-md object-cover opacity-60"
                    />
                    <span className="absolute bottom-1 right-1 rounded bg-background/70 px-1 py-0.5 text-[8px] text-muted-foreground">
                      示例
                    </span>
                  </div>

                  {/* 用户上传的图片列表 */}
                  {uploadedImages.map((url, idx) => (
                    <div key={idx} className="group relative aspect-square w-14 overflow-hidden rounded-md border border-border bg-muted">
                      <img src={url} alt={`upload-${idx}`} className="h-full w-full object-cover" />
                      <button
                        type="button"
                        onClick={() => removeImage(idx)}
                        className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-background/70 text-foreground opacity-0 transition-opacity group-hover:opacity-100"
                      >
                        ×
                      </button>
                    </div>
                  ))}

                  {/* 上传按钮 */}
                  {uploadedImages.length < 9 && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex aspect-square w-14 flex-col items-center justify-center gap-0.5 rounded-md border border-dashed border-border bg-muted/80 transition-colors hover:border-brand hover:bg-accent"
                    >
                      <Plus className="size-4 text-muted-foreground" />
                      <span className="text-[10px] text-muted-foreground">上传</span>
                    </button>
                  )}
                </div>
                <div className="mt-1.5 text-[10px] text-muted-foreground">已上传 {uploadedImages.length}/9</div>
              </div>

              {/* 复刻提示词（选填） */}
              <div className="mt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-foreground">复刻提示词（选填）</span>
                  <span className="text-[10px] text-muted-foreground">{promptText.length}/2000</span>
                </div>
                <textarea
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  maxLength={2000}
                  rows={3}
                  placeholder={item.promptHint ?? "请输入产品信息、卖点、价格及原视频修改需求，AI 将基于原爆款结构生成新的带货内容"}
                  className="mt-1.5 w-full resize-none rounded-md border border-input bg-background px-3.5 py-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-1 focus:ring-brand/30"
                />
              </div>

              {/* 视频设置 */}
              <div className="mt-4">
                <div className="text-xs font-medium text-foreground">视频设置</div>
                <div className="mt-2.5 grid grid-cols-3 gap-3 sm:grid-cols-3 md:grid-cols-6">
                  {/* 1. 视频比例 */}
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] text-muted-foreground">视频比例</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-accent hover:border-brand/50 cursor-pointer">
                          <span className="flex items-center gap-1 truncate">{aspectRatioIcon(aspectRatio)} {ASPECT_RATIO_OPTIONS.find((o) => o.value === aspectRatio)?.label}</span>
                          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-28 rounded-md border border-border bg-popover p-1">
                        {ASPECT_RATIO_OPTIONS.map((o) => (
                          <DropdownMenuItem
                            key={o.value}
                            onClick={() => setAspectRatio(o.value)}
                            className={cn(
                              "flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground cursor-pointer",
                              aspectRatio === o.value && "bg-accent font-medium text-accent-foreground"
                            )}
                          >
                            <span>{o.label}</span>
                            {aspectRatio === o.value && <Check className="size-3 text-brand" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 2. 生成模式（图 3 风格） */}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-muted-foreground">生成模式</span>
                      <span className="rounded bg-warning/15 px-1 py-0.5 text-[8px] font-semibold text-warning">限时5折</span>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-brand/50 bg-brand/10 px-2.5 text-xs text-brand transition-colors hover:bg-brand/20 cursor-pointer">
                          <span className="truncate">{selectedMode.label}</span>
                          <ChevronDown className="size-3 shrink-0 text-brand" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-44 rounded-md border border-border bg-popover p-1">
                        {GENERATION_MODES.map((m) => (
                          <DropdownMenuItem
                            key={m.value}
                            onClick={() => setGenerationMode(m.value)}
                            className={cn(
                              "flex flex-col items-start gap-0.5 rounded-md px-3 py-2 text-xs transition-colors cursor-pointer",
                              generationMode === m.value
                                ? "bg-accent font-medium text-accent-foreground"
                                : "text-foreground hover:bg-accent hover:text-accent-foreground"
                            )}
                          >
                            <div className="flex w-full items-center justify-between">
                              <span className="font-medium">{m.label}</span>
                              {m.tag && (
                                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[9px] font-bold text-warning">
                                  {m.tag}
                                </span>
                              )}
                            </div>
                            {m.desc && <span className="text-[10px] text-muted-foreground">{m.desc}</span>}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 3. 时长（图 2 风格） */}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-muted-foreground">时长</span>
                      <span className="rounded bg-brand/10 px-1 py-0.5 text-[8px] font-semibold text-brand">新增 30S</span>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-brand/50 bg-brand/10 px-2.5 text-xs text-brand transition-colors hover:bg-brand/20 cursor-pointer">
                          <span className="flex items-center gap-1"><Clock className="size-3.5" /> {duration}s</span>
                          <ChevronDown className="size-3 shrink-0 text-brand" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-24 rounded-md border border-border bg-popover p-1">
                        {DURATION_OPTIONS.map((d) => (
                          <DropdownMenuItem
                            key={d.value}
                            onClick={() => setDuration(d.value)}
                            className={cn(
                              "flex items-center justify-between rounded-md px-3 py-2 text-xs transition-colors cursor-pointer",
                              duration === d.value
                                ? "bg-accent font-medium text-accent-foreground"
                                : "text-foreground hover:bg-accent hover:text-accent-foreground"
                            )}
                          >
                            <span>{d.label}</span>
                            {duration === d.value && <Check className="size-3 text-brand" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 4. 文案语言 */}
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] text-muted-foreground">文案语言</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-accent hover:border-brand/50 cursor-pointer">
                          <span className="flex items-center gap-1 truncate"><Globe className="size-3.5" /> {selectedLocale.short}</span>
                          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-32 rounded-md border border-border bg-popover p-1">
                        {LOCALE_OPTIONS.map((l) => (
                          <DropdownMenuItem
                            key={l.value}
                            onClick={() => setLocale(l.value)}
                            className={cn(
                              "flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground cursor-pointer",
                              locale === l.value && "bg-accent font-medium text-accent-foreground"
                            )}
                          >
                            <span>{l.short}</span>
                            {locale === l.value && <Check className="size-3 text-brand" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 5. 清晰度 */}
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] text-muted-foreground">清晰度</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-accent hover:border-brand/50 cursor-pointer">
                          <span>{resolution.toUpperCase()}</span>
                          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-24 rounded-md border border-border bg-popover p-1">
                        {RESOLUTION_OPTIONS.map((r) => (
                          <DropdownMenuItem
                            key={r.value}
                            onClick={() => setResolution(r.value)}
                            className={cn(
                              "flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground cursor-pointer",
                              resolution === r.value && "bg-accent font-medium text-accent-foreground"
                            )}
                          >
                            <span>{r.label}</span>
                            {resolution === r.value && <Check className="size-3 text-brand" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 6. 生成数量 */}
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] text-muted-foreground">生成数量</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger className="w-full">
                        <div className="flex h-8.5 w-full items-center justify-between gap-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-accent hover:border-brand/50 cursor-pointer">
                          <span>{count}</span>
                          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                        </div>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-20 rounded-md border border-border bg-popover p-1">
                        {COUNT_OPTIONS.map((c) => (
                          <DropdownMenuItem
                            key={c.value}
                            onClick={() => setCount(c.value)}
                            className={cn(
                              "flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground cursor-pointer",
                              count === c.value && "bg-accent font-medium text-accent-foreground"
                            )}
                          >
                            <span>{c.label}</span>
                            {count === c.value && <Check className="size-3 text-brand" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </div>
            </div>

            {/* 底部：提示与生成按钮 */}
            <div className="mt-7 flex items-center justify-between border-t border-border/80 pt-4">
              <span className="text-xs text-muted-foreground">
                生成时间约 2-5 分钟，可在项目管理中查看进度
              </span>
              <Button
                onClick={handleConfirm}
                className="h-10 gap-2 rounded-md bg-brand px-6 text-xs font-semibold text-brand-foreground hover:bg-brand-muted active:scale-95"
              >
                <Sparkles className="size-4" />
                生成
                <span className="rounded-md bg-brand-foreground/20 px-2 py-0.5 text-[10px] font-bold text-brand-foreground">
                  {totalCredits} 积分
                </span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
