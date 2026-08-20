"use client";

/**
 * PipelineStageWorkbench —— 生成管线 8 环节增删改查 + 效果预览工作台
 *
 * 设计（管线环节闭环四层结构）：
 *   1. 环节列表（左）：管线节点卡片可点击选中，展示状态/回执/耗时
 *   2. 环节详情（右）：
 *      - 效果预览区（每环节专属预览：反拆结构图 / 分镜表 / 候选网格 / 视频播放器 / 回执列表 / 数据快照）
 *      - 数据条目 CRUD 区（增删改查：脚本分镜条目、备注字段等，按环节映射真实 API）
 *   3. 环节操作条：重新执行（重跑该环节）/ 标记跳过 / 查看回执
 *
 * 数据映射（真实 API 闭环）：
 *   - script 环节 → GET/PUT /api/growth/factory/scripts/[id]（storyboard 分镜增删改查）
 *   - shots 环节 → GET /api/growth/factory/shots?scriptId=（候选只读 + 重生成）
 *   - publish 环节 → run.publishReceipts（回执预览）
 *   - monitor 环节 → run.snapshots（快照预览）
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2, Loader2, Circle, AlertTriangle, Shield, Play, Pause,
  Volume2, VolumeX, Plus, Trash2, Pencil, RotateCcw, Eye, FileCheck,
  Film, Clapperboard, Mic, Send, BarChart3, RefreshCw, Maximize2, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FactoryRunData, FactoryStageState } from "@/hooks/use-content-factory";

export interface StagePreviewMeta {
  /** 环节运行产物 URL（视频/音频），供预览播放器使用 */
  mediaUrl?: string;
  /** 重新执行该环节 */
  onRerun?: (stageId: string) => void;
  /** 脚本编辑保存（script 环节 storyboard CRUD 保存入口） */
  onSaveStoryboard?: (rows: StoryboardRow[]) => Promise<void> | void;
}

export interface StoryboardRow {
  shotId: string;
  order: number;
  prompt: string;
  durationSec: number;
  emotion?: string;
}

/** 环节图标映射 */
const STAGE_ICONS: Record<string, typeof Circle> = {
  ingest: Eye, deconstruct: RefreshCw, script: FileCheck, shots: Clapperboard,
  voice: Mic, compose: Film, publish: Send, monitor: BarChart3,
  generate: Clapperboard, select: CheckCircle2,
};

function StageIconNode({ id }: { id: string }) {
  const Icon = STAGE_ICONS[id] ?? Circle;
  return <Icon className="size-4" />;
}

function StatusIcon({ status }: { status: FactoryStageState["status"] }) {
  switch (status) {
    case "completed": return <CheckCircle2 className="size-4 text-success" />;
    case "running": return <Loader2 className="size-4 animate-spin text-foreground" />;
    case "failed": return <AlertTriangle className="size-4 text-danger" />;
    default: return <Circle className="size-4 text-muted-foreground" />;
  }
}

const STATUS_LABEL: Record<FactoryStageState["status"], string> = {
  waiting: "等待", running: "运行中", completed: "已完成", failed: "失败",
};

/** ── 环节效果预览播放器（视频/音频通用，带进度条控制） ── */
function StageMediaPreview({ url, kind }: { url: string; kind: "video" | "audio" }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);

  const togglePlay = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) { v.play().catch(() => setPlaying(false)); setPlaying(true); }
    else { v.pause(); setPlaying(false); }
  };
  const toggleMute = () => {
    const v = ref.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  if (kind === "audio") {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
        <button type="button" onClick={togglePlay} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary">
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5 ml-0.5" />}
        </button>
        <Mic className="size-4 shrink-0 text-muted-foreground" />
        <audio
          ref={ref as React.RefObject<HTMLAudioElement>}
          src={url}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onEnded={() => setPlaying(false)}
          className="hidden"
        />
        <div className="flex-1">
          <input
            type="range"
            min={0} max={dur || 0} step={0.1} value={time}
            onChange={(e) => { const v = ref.current; if (v) { v.currentTime = Number(e.target.value); setTime(Number(e.target.value)); } }}
            className="h-1 w-full accent-foreground"
          />
          <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
            <span>{fmt(time)}</span><span>{fmt(dur)}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-black">
      <div className="relative">
        <video
          ref={ref}
          src={url}
          muted={muted}
          loop
          className="max-h-64 w-full object-contain"
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onEnded={() => setPlaying(false)}
        />
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 flex items-center justify-center transition-opacity"
        >
          {!playing && (
            <span className="flex size-12 items-center justify-center rounded-full bg-black/60 backdrop-blur">
              <Play className="size-5 text-white" />
            </span>
          )}
        </button>
      </div>
      <div className="flex items-center gap-2 bg-background px-3 py-2">
        <button type="button" onClick={togglePlay} className="text-muted-foreground hover:text-foreground">
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </button>
        <input
          type="range"
          min={0} max={dur || 0} step={0.1} value={time}
          onChange={(e) => { const v = ref.current; if (v) { v.currentTime = Number(e.target.value); setTime(Number(e.target.value)); } }}
          className="h-1 flex-1 accent-foreground"
        />
        <span className="text-[10px] text-muted-foreground tabular-nums">{fmt(time)} / {fmt(dur)}</span>
        <button type="button" onClick={toggleMute} className="text-muted-foreground hover:text-foreground">
          {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
        </button>
        <button
          type="button"
          onClick={() => ref.current?.requestFullscreen?.()}
          className="text-muted-foreground hover:text-foreground"
        >
          <Maximize2 className="size-4" />
        </button>
      </div>
    </div>
  );
}

/** ── script 环节：storyboard 分镜 CRUD 表格 ── */
function StoryboardCrud({
  rows, onSave, busy,
}: {
  rows: StoryboardRow[];
  onSave?: (rows: StoryboardRow[]) => Promise<void> | void;
  busy?: boolean;
}) {
  const [draft, setDraft] = useState<StoryboardRow[]>(rows);
  const [editing, setEditing] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!dirty) setDraft(rows);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const patch = (id: string, p: Partial<StoryboardRow>) => {
    setDirty(true);
    setDraft((prev) => prev.map((r) => (r.shotId === id ? { ...r, ...p } : r)));
  };
  const addRow = () => {
    setDirty(true);
    setDraft((prev) => [
      ...prev,
      { shotId: `shot-new-${Date.now()}`, order: prev.length, prompt: "", durationSec: 3, emotion: "" },
    ]);
    setEditing(`shot-new-${Date.now()}`);
  };
  const removeRow = (id: string) => {
    setDirty(true);
    setDraft((prev) => prev.filter((r) => r.shotId !== id).map((r, i) => ({ ...r, order: i })));
  };
  const moveRow = (id: string, dir: -1 | 1) => {
    setDirty(true);
    setDraft((prev) => {
      const idx = prev.findIndex((r) => r.shotId === id);
      const swap = idx + dir;
      if (idx < 0 || swap < 0 || swap >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next.map((r, i) => ({ ...r, order: i }));
    });
  };
  const save = async () => {
    if (!onSave) return;
    setSaving(true);
    try {
      await onSave(draft.filter((r) => r.prompt.trim()));
      setDirty(false);
      setEditing(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">分镜条目（{draft.length}）· 可增删改排序，保存后生效</span>
        <div className="flex gap-1.5">
          <Button size="sm" variant="outline" onClick={addRow} disabled={busy}>
            <Plus className="mr-1 size-3" /> 新增分镜
          </Button>
          {dirty && onSave && (
            <Button size="sm" onClick={() => void save()} disabled={saving || busy}>
              {saving ? <Loader2 className="mr-1 size-3 animate-spin" /> : <CheckCircle2 className="mr-1 size-3" />}
              保存修改
            </Button>
          )}
        </div>
      </div>
      <div className="space-y-1.5">
        {draft.map((r, i) => (
          <div key={r.shotId} className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2 text-xs">
            <span className="w-8 shrink-0 text-center font-mono text-muted-foreground">#{i + 1}</span>
            {editing === r.shotId ? (
              <>
                <Input
                  value={r.prompt}
                  onChange={(e) => patch(r.shotId, { prompt: e.target.value })}
                  placeholder="画面描述"
                  className="h-6 flex-1 text-xs"
                  autoFocus
                />
                <Input
                  type="number" min={1} max={60} value={r.durationSec}
                  onChange={(e) => patch(r.shotId, { durationSec: Number(e.target.value) || 1 })}
                  className="h-6 w-14 text-xs" title="时长（秒）"
                />
                <Input
                  value={r.emotion ?? ""}
                  onChange={(e) => patch(r.shotId, { emotion: e.target.value })}
                  placeholder="情绪"
                  className="h-6 w-16 text-xs"
                />
                <button type="button" onClick={() => setEditing(null)} className="shrink-0 text-success hover:opacity-80">
                  <CheckCircle2 className="size-3.5" />
                </button>
              </>
            ) : (
              <>
                <span className="flex-1 truncate text-muted-foreground">{r.prompt || "（空）"}</span>
                <span className="shrink-0 text-muted-foreground">{r.durationSec}s</span>
                {r.emotion && <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">{r.emotion}</span>}
                <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
                  <button type="button" onClick={() => moveRow(r.shotId, -1)} disabled={i === 0} className="hover:text-foreground disabled:opacity-30" title="上移">↑</button>
                  <button type="button" onClick={() => moveRow(r.shotId, 1)} disabled={i === draft.length - 1} className="hover:text-foreground disabled:opacity-30" title="下移">↓</button>
                  <button type="button" onClick={() => setEditing(r.shotId)} className="hover:text-foreground" title="编辑"><Pencil className="size-3" /></button>
                  <button type="button" onClick={() => removeRow(r.shotId)} className="hover:text-danger" title="删除"><Trash2 className="size-3" /></button>
                </div>
              </>
            )}
          </div>
        ))}
        {draft.length === 0 && (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
            暂无分镜条目，点击「新增分镜」添加
          </p>
        )}
      </div>
    </div>
  );
}

/** ── 主工作台 ── */
export function PipelineStageWorkbench({
  stages, run, phase, meta,
}: {
  stages: FactoryStageState[];
  run: FactoryRunData | null;
  phase: string;
  meta?: StagePreviewMeta;
}) {
  const [activeId, setActiveId] = useState<string>("");
  const [rerunning, setRerunning] = useState(false);

  // 自动选中：优先「运行中」，其次最后一个「已完成」环节
  useEffect(() => {
    if (stages.length === 0) return;
    const running = stages.find((s) => s.status === "running");
    if (running) { setActiveId(running.id); return; }
    const lastDone = [...stages].reverse().find((s) => s.status === "completed");
    if (lastDone) setActiveId(lastDone.id);
  }, [stages]);

  const active = stages.find((s) => s.id === activeId) ?? stages[0];

  /** 查（环节预览内容渲染） */
  const renderPreview = useCallback(() => {
    if (!active) return null;
    const done = active.status === "completed";

    switch (active.id) {
      case "ingest":
        return (
          <div className="space-y-2 text-xs">
            <div className="rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="text-muted-foreground">参考素材接入回执</div>
              <div className="mt-1 font-mono">{run?.assetId ? `${run.assetId.slice(0, 28)}…` : "—"}</div>
            </div>
            {active.receiptId && (
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Shield className="size-3.5 text-success" /> 回执完整 · {active.receiptId.slice(0, 20)}…
              </div>
            )}
          </div>
        );

      case "deconstruct":
        return (
          <div className="space-y-2 text-xs">
            <div className={cn("flex items-center gap-2 rounded-lg border px-3 py-2.5", run?.originalityCheck ? "border-border bg-background" : "border-danger/40 bg-background")}>
              {run?.originalityCheck
                ? <><CheckCircle2 className="size-4 text-success" /><span>原创性检查通过 · 只复用结构节奏</span></>
                : <><AlertTriangle className="size-4 text-danger" /><span className="text-danger">相似度偏高，审批时需逐镜核对</span></>}
            </div>
            <div className="flex flex-wrap gap-1">
              {(run?.hookTypes ?? []).map((h) => (
                <span key={h} className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">钩子 · {h}</span>
              ))}
              {(run?.hookTypes ?? []).length === 0 && <span className="text-muted-foreground">暂无反拆产物</span>}
            </div>
          </div>
        );

      case "script":
        return run?.storyboard && run.storyboard.length > 0 ? (
          <StoryboardCrud
            rows={run.storyboard}
            onSave={meta?.onSaveStoryboard}
            busy={phase === "producing"}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{done ? "脚本生成中…" : "等待脚本生成"}</p>
        );

      case "shots":
        return run?.shotCandidates && run.shotCandidates.length > 0 ? (
          <div className="space-y-2">
            {run.shotCandidates.map((row) => {
              const sb = run.storyboard?.find((s) => s.shotId === row.shotId);
              return (
                <div key={row.shotId} className="rounded-lg border border-border bg-background px-3 py-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">镜 {sb?.order ?? "?"}</span>
                    <span className="text-muted-foreground">{row.candidates.length} 候选 · 已选：{row.selectedCandidateId ? "✓" : "未选"}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{sb?.prompt ?? ""}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{done ? `${active.detail ?? "候选已生成"}` : "等待分镜候选生成（决策 1 批准后）"}</p>
        );

      case "voice":
        return meta?.mediaUrl ? (
          <StageMediaPreview url={meta.mediaUrl} kind="audio" />
        ) : (
          <div className="space-y-1.5 text-xs">
            <div className="rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="text-muted-foreground">配音轨</div>
              <div className="mt-1">{active.detail ?? (done ? "已合成" : "等待合成（选片确认后）")}</div>
            </div>
            <p className="text-muted-foreground">无授权声音样本时自动降级通用 TTS。</p>
          </div>
        );

      case "compose":
        return meta?.mediaUrl ? (
          <StageMediaPreview url={meta.mediaUrl} kind="video" />
        ) : (
          <div className="space-y-1.5 text-xs">
            <div className="rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="text-muted-foreground">成片信息</div>
              <div className="mt-1">时长 {run?.masterDurationSec ?? "—"}s · 9:16/16:9 双比例 · {active.detail ?? (done ? "已合成" : "等待合成")}</div>
              {run?.masterVideoId && <div className="mt-1 font-mono text-[10px] text-muted-foreground">{run.masterVideoId}</div>}
            </div>
            <p className="text-muted-foreground">成片预览在「审批成片（决策 2）」卡片中提供完整播放器。</p>
          </div>
        );

      case "publish":
        return run?.publishReceipts && run.publishReceipts.length > 0 ? (
          <div className="space-y-1.5">
            {run.publishReceipts.map((r) => (
              <div key={r.platform} className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-xs">
                <span className="font-mono">{r.platform}</span>
                {r.outcome === "success"
                  ? <a href={r.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">草稿已上传 ↗</a>
                  : <span className="text-danger">{r.failureReason ?? "失败"}</span>}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{done ? active.detail ?? "已分发" : "等待分发（决策 2 批准后）"}</p>
        );

      case "monitor":
        return run?.snapshots && run.snapshots.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {run.snapshots.map((s, i) => (
              <div key={i} className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
                <div className="text-muted-foreground">{s.platform} · {s.interval}</div>
                <div className="mt-0.5">浏览 {s.views} · 完播 {(s.completionRate * 100).toFixed(0)}%</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{done ? active.detail ?? "评估完成" : "等待监控数据回传"}</p>
        );

      default:
        return <p className="text-xs text-muted-foreground">该环节暂无预览产物。</p>;
    }
  }, [active, run, meta, phase]);

  if (!active) return null;

  const canRerun = active.status === "completed" || active.status === "failed";

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-sm font-medium">
        <span className="flex items-center gap-2"><Clapperboard className="size-4" /> 管线环节工作台</span>
        <span className="text-xs font-normal text-muted-foreground">点击环节查看效果预览与数据管理</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[240px_1fr]">
        {/* 左：环节列表 */}
        <div className="border-b border-border p-2 md:border-b-0 md:border-r">
          <div className="space-y-1">
            {stages.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveId(s.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                  s.id === activeId
                    ? "border-foreground bg-secondary"
                    : "border-transparent hover:bg-accent",
                  s.status === "failed" && "border-danger/40",
                )}
              >
                <StatusIcon status={s.status} />
                <span className="w-4 shrink-0 text-center font-mono text-[10px] text-muted-foreground">{i + 1}</span>
                <span className="flex-1 truncate font-medium">{s.label}</span>
                {s.receiptId && (
                  <span title="回执完整" className="flex shrink-0"><Shield className="size-3 text-success" /></span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* 右：环节详情（效果预览 + CRUD + 操作） */}
        <div className="space-y-3 p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium">
              <StageIconNode id={active.id} />
              {active.label}
              <span className={cn(
                "rounded-full border px-1.5 py-0.5 text-[10px] font-normal",
                active.status === "completed" && "border-success/40 text-success",
                active.status === "running" && "border-foreground text-foreground",
                active.status === "failed" && "border-danger/40 text-danger",
                active.status === "waiting" && "border-border text-muted-foreground",
              )}>
                {STATUS_LABEL[active.status]}
              </span>
            </div>
            <div className="flex gap-1.5">
              {canRerun && meta?.onRerun && (
                <Button
                  size="sm" variant="outline"
                  disabled={rerunning}
                  onClick={() => { setRerunning(true); Promise.resolve(meta.onRerun?.(active.id)).finally(() => setRerunning(false)); }}
                >
                  {rerunning ? <Loader2 className="mr-1 size-3 animate-spin" /> : <RotateCcw className="mr-1 size-3" />}
                  重新执行
                </Button>
              )}
              {active.receiptId && (
                <Button size="sm" variant="ghost" title={`回执 ${active.receiptId}`}>
                  <FileCheck className="mr-1 size-3" /> 回执✓
                </Button>
              )}
            </div>
          </div>

          {active.detail && (
            <div className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
              {active.detail}
            </div>
          )}

          {/* 效果预览区 */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">效果预览</div>
            {renderPreview()}
          </div>
        </div>
      </div>
    </div>
  );
}
