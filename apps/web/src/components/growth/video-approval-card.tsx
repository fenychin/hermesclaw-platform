"use client";

/**
 * VideoApprovalCard —— 决策 2 成片审批卡（批准分发前完整视频预览 + 渠道/token 直配）
 *
 * 硬约束（用户需求）：「批准分发前必须有完整视频预览环节」「分发渠道选项和 token 配置要直观显示注入填写入口」
 * 结构：
 *   1. 完整成片预览播放器（全屏控制条：播放/进度/音量/全屏）—— 批准按钮在看完全片前保持弱提示
 *   2. 分发渠道多选（TIKTOK / YOUTUBE_SHORTS / LINKEDIN / X）+ 每渠道 token 状态徽章
 *   3. token 直填入口（未配置渠道就地展开输入框，保存仅存 masked 摘要）
 *   4. 审批操作（批准并分发 / 拒绝）
 */
import { useEffect, useRef, useState } from "react";
import {
  Clapperboard, Check, X, Loader2, Play, Pause, Volume2, VolumeX,
  Maximize2, ShieldCheck, ShieldAlert, RefreshCw, Send,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUser } from "@/hooks/use-user";

export interface PublishChannel {
  id: string;
  name: string;
  desc: string;
  envKey: string;
  configured: boolean;
  source: "env" | "manual" | "none";
  masked: string | null;
  updatedAt: string | null;
}

export function VideoApprovalCard({
  masterDurationSec, voiceDetail, mediaUrl, busy,
  approverRoleBadge, onApprove, onReject,
}: {
  masterDurationSec: number;
  voiceDetail?: string;
  /** 成片视频 URL（SIMULATED 环境无真实视频时传 undefined，展示占位） */
  mediaUrl?: string;
  busy: boolean;
  approverRoleBadge?: React.ReactNode;
  onApprove: (platforms: string[]) => void;
  onReject: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [durationSec, setDurationSec] = useState(masterDurationSec);
  const [watchedFull, setWatchedFull] = useState(false);

  const [channels, setChannels] = useState<PublishChannel[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [tokenEditing, setTokenEditing] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [tokenSaving, setTokenSaving] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [channelsLoading, setChannelsLoading] = useState(true);

  // 拉取渠道 + token 配置状态
  const loadChannels = async () => {
    try {
      const res = await fetch("/api/growth/factory/publish/channels", {
        headers: { "x-workspace-id": useUser.getState().workspaceId },
      });
      const json = await res.json();
      if (json?.success) {
        const list: PublishChannel[] = json.data.channels;
        setChannels(list);
        // 默认选中已配置 token 的渠道
        setSelected((prev) => (prev.length ? prev : list.filter((c) => c.configured).map((c) => c.id)));
      }
    } catch {
      // 静默降级：拉取失败时保留空列表
    } finally {
      setChannelsLoading(false);
    }
  };

  useEffect(() => { void loadChannels(); }, []);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) { v.play().catch(() => setIsPlaying(false)); setIsPlaying(true); }
    else { v.pause(); setIsPlaying(false); }
  };
  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
  };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  const handleTimeUpdate = (t: number) => {
    setCurrentTime(t);
    if (durationSec > 0 && t >= durationSec - 0.3) setWatchedFull(true);
  };

  const toggleChannel = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  const saveToken = async (platform: string) => {
    if (!tokenDraft.trim()) { setTokenError("token 不能为空"); return; }
    setTokenSaving(true);
    setTokenError(null);
    try {
      const res = await fetch("/api/growth/factory/publish/channels", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-workspace-id": useUser.getState().workspaceId,
        },
        body: JSON.stringify({ platform, token: tokenDraft.trim() }),
      });
      const json = await res.json();
      if (!res.ok || json?.success === false) {
        throw new Error(json?.error ?? `保存失败（HTTP ${res.status}）`);
      }
      setTokenDraft("");
      setTokenEditing(null);
      await loadChannels();
    } catch (err) {
      setTokenError((err as Error).message);
    } finally {
      setTokenSaving(false);
    }
  };

  const selectedConfigured = selected.filter((id) => channels.find((c) => c.id === id)?.configured);
  const canApprove = selected.length > 0 && selectedConfigured.length === selected.length && !busy;

  return (
    <div className="max-w-[85%] space-y-3 rounded-lg border border-warning/40 bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Clapperboard className="size-4 text-warning" /> 审批成片（决策 2/3）
        </div>
        {approverRoleBadge}
      </div>

      {/* ── 1. 完整成片预览（批准前必须看完） ── */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">完整成片预览（批准分发前必看）</span>
          {watchedFull ? (
            <span className="flex items-center gap-1 text-[11px] text-success"><ShieldCheck className="size-3" /> 已完整观看</span>
          ) : (
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground"><ShieldAlert className="size-3" /> 建议看完全片再批准</span>
          )}
        </div>
        {mediaUrl ? (
          <div className="overflow-hidden rounded-lg border border-border bg-black">
            <div className="relative">
              <video
                ref={videoRef}
                src={mediaUrl}
                muted={isMuted}
                className="max-h-72 w-full object-contain"
                onTimeUpdate={(e) => handleTimeUpdate(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || masterDurationSec)}
                onEnded={() => { setIsPlaying(false); setWatchedFull(true); }}
              />
              <button
                type="button"
                onClick={togglePlay}
                className="absolute inset-0 flex items-center justify-center"
              >
                {!isPlaying && (
                  <span className="flex size-14 items-center justify-center rounded-full bg-black/60 backdrop-blur transition-transform hover:scale-105">
                    <Play className="size-6 text-white" />
                  </span>
                )}
              </button>
            </div>
            <div className="flex items-center gap-2 bg-background px-3 py-2">
              <button type="button" onClick={togglePlay} className="text-muted-foreground hover:text-foreground">
                {isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
              </button>
              <input
                type="range"
                min={0} max={durationSec || 0} step={0.1} value={currentTime}
                onChange={(e) => {
                  const v = videoRef.current;
                  const t = Number(e.target.value);
                  if (v) v.currentTime = t;
                  setCurrentTime(t);
                }}
                className="h-1 flex-1 accent-foreground"
              />
              <span className="text-[10px] text-muted-foreground tabular-nums">{fmt(currentTime)} / {fmt(durationSec)}</span>
              <button type="button" onClick={toggleMute} className="text-muted-foreground hover:text-foreground">
                {isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
              </button>
              <button
                type="button"
                onClick={() => videoRef.current?.requestFullscreen?.()}
                className="text-muted-foreground hover:text-foreground"
              >
                <Maximize2 className="size-4" />
              </button>
            </div>
          </div>
        ) : (
          /* SIMULATED 环境无真实成片 URL：占位预览（时长/音轨信息 + 看完确认勾选） */
          <div className="space-y-2 rounded-lg border border-dashed border-border bg-background px-3 py-4">
            <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Clapperboard className="size-4" />
              成片已合成（SIMULATED 环境，视频流未挂载）
            </div>
            <div className="text-center text-xs text-muted-foreground">
              时长 {masterDurationSec}s · 9:16/16:9 双比例 · 配音{voiceDetail ?? "完成"}
            </div>
            <label className="flex cursor-pointer items-center justify-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={watchedFull}
                onChange={(e) => setWatchedFull(e.target.checked)}
                className="size-3.5 accent-foreground"
              />
              <span className={watchedFull ? "text-success" : "text-muted-foreground"}>
                我已确认成片内容（时长/比例/配音）
              </span>
            </label>
          </div>
        )}
      </div>

      {/* ── 2. 分发渠道选择 + token 直填入口 ── */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">分发渠道与凭据注入</span>
          <button
            type="button"
            onClick={() => void loadChannels()}
            className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className="size-3" /> 刷新状态
          </button>
        </div>
        {channelsLoading ? (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> 加载渠道配置…
          </div>
        ) : (
          <div className="space-y-1.5">
            {channels.map((c) => {
              const checked = selected.includes(c.id);
              return (
                <div key={c.id} className="rounded-lg border border-border bg-background px-3 py-2">
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleChannel(c.id)}
                      className="size-3.5 shrink-0 accent-foreground"
                    />
                    <span className="font-medium">{c.name}</span>
                    <span className="hidden truncate text-muted-foreground sm:inline">{c.desc}</span>
                    {/* token 状态徽章 */}
                    {c.configured ? (
                      <span
                        className="ml-auto flex shrink-0 items-center gap-1 rounded-full border border-success/40 px-1.5 py-0.5 text-[10px] text-success"
                        title={c.masked ?? ""}
                      >
                        <ShieldCheck className="size-3" />
                        token 已配置{c.source === "env" ? "（env）" : ""} {c.masked}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => { setTokenEditing(tokenEditing === c.id ? null : c.id); setTokenError(null); }}
                        className="ml-auto flex shrink-0 items-center gap-1 rounded-full border border-warning/40 px-1.5 py-0.5 text-[10px] text-warning hover:bg-accent"
                      >
                        <ShieldAlert className="size-3" /> 填写 token
                      </button>
                    )}
                  </div>
                  {/* token 直填展开区 */}
                  {tokenEditing === c.id && (
                    <div className="mt-2 flex items-center gap-1.5">
                      <Input
                        value={tokenDraft}
                        onChange={(e) => { setTokenDraft(e.target.value); setTokenError(null); }}
                        placeholder={`粘贴 ${c.name} Access Token（仅存摘要，明文走 Secret 注入）`}
                        type="password"
                        className="h-7 flex-1 text-xs"
                        autoFocus
                      />
                      <Button size="sm" onClick={() => void saveToken(c.id)} disabled={tokenSaving}>
                        {tokenSaving ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Check className="mr-1 size-3" />}
                        保存
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => { setTokenEditing(null); setTokenDraft(""); setTokenError(null); }}>
                        <X className="size-3" />
                      </Button>
                    </div>
                  )}
                  {tokenError && tokenEditing === c.id && (
                    <p className="mt-1 text-[11px] text-danger">{tokenError}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {selected.length > 0 && selectedConfigured.length < selected.length && (
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-warning">
            <ShieldAlert className="size-3.5 shrink-0" />
            有 {selected.length - selectedConfigured.length} 个所选渠道未配置 token，发布将返回失败回执。请先填写 token 或取消勾选。
          </p>
        )}
      </div>

      {/* ── 3. 审批操作 ── */}
      <div className="flex gap-2">
        <Button onClick={() => onApprove(selected)} disabled={!canApprove} className="flex-1">
          {busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Send className="mr-1 size-4" />}
          批准并分发{selected.length > 0 ? `（${selected.length} 个渠道）` : ""}
        </Button>
        <Button onClick={onReject} variant="outline" className="flex-1">
          <X className="mr-1 size-4" /> 拒绝
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        批准后按所选渠道分发草稿（DRAFT_ONLY）并自动启动监控。
      </p>
    </div>
  );
}
