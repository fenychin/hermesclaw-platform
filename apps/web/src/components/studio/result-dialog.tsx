"use client";

/**
 * 营销工作室 · 统一结果交付对话框（四入口集中，2026-09-29 拍板）
 *
 * 覆盖入口：复刻模板 / 病毒广告改编 / 一键视频广告（脚本链路，按 scriptId 轮询）
 *           ＋ {+} 直生成 / 素材中心生成 tab（无脚本链路，按 jobIds 轮询）。
 *
 * 核心交互：
 *   - 快速判优：按镜头分组网格，单击卡片全屏预览（图片/视频）
 *   - 抽卡：多变体（×1-4）点击选中——每镜头一选（紫环高亮），默认自动选首个成功品
 *   - 继续优化：失败重试（带原快照参数）/ 模板「调整重现」/ 换入口再来
 *   - 保存到发布中心：选中资产 → PublishTask(DRAFT) → PUBLISH_REVIEW 异人审批
 *     →（批准后回此点击）zip 打包下载；门禁拦截时 DRAFT 建档留痕并提示
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Check as CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  HeartIcon,
  Loader2Icon,
  RefreshCwIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { contentFactoryFetch, toJsonArray } from "@/components/content-factory/client";
import { adoptCampaign, studioGenerate, type StudioAspectRatio, type StudioRunResult } from "./client";
import { cnyFromUsdBase, formatCny, quoteStudioBilling } from "@/lib/studio-billing";
import { DEFAULT_STUDIO_IMAGE_MODEL_ID, DEFAULT_STUDIO_VIDEO_MODEL_ID } from "@/lib/studio-models";

const ASSET_FILE_URL = (assetId: string) =>
  `/api/content-factory/assets/${encodeURIComponent(assetId)}/file`;

const POLL_INTERVAL_MS = 4000;
const TERMINAL_JOB_STATUSES = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);

/** 与 prisma GenerationJob 行对齐（API 返回原行） */
interface JobRow {
  id: string;
  jobType: string;
  status: string;
  shotId: string | null;
  scriptId: string | null;
  outputAssetIds: unknown;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  /** 实际成本（USD 基准，成功后回填；RMB 由 billing 换算派生） */
  actualCost: number | null;
  createdAt: string;
}

interface PublishTaskLite {
  id: string;
  status: string;
  exportPackageUrl: string | null;
}

type SaveState = "idle" | "working" | "awaiting_approval" | "saved";

interface ResultDialogProps {
  run: StudioRunResult | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewRun: () => void;
  /** 「调整重现」：带复刻上下文重开复刻弹窗（模板 run 专用） */
  onRefine?: (run: StudioRunResult) => void;
  /** 无脚本链路的任务清单（{+} 直生成 / 素材中心生成 tab 启动） */
  promptJobs?: Array<{ id: string; jobType: string }>;
  /** 无脚本链路的标题（保存发布中心时的任务名） */
  contextLabel?: string;
  /** 输入栏已选出图模型：透传「生成」键（图像任务用） */
  modelId?: string;
  /** 输入栏已选视频模型（生成前预估视频单价用） */
  videoModelId?: string;
  /** 输入栏已选数量：透传「生成」键（1-4，每镜头变体数） */
  imageCount?: number;
  /** 输入栏已选分辨率：透传「生成」键（1K/2K/4K） */
  resolution?: string;
  /** 输入栏已选风格：透传「生成」键 */
  styleName?: string;
  /** 输入栏已选时长：透传「生成」键（秒） */
  durationSec?: number;
  /** 输入栏已选画面比例：透传「生成」键（Provider 映射出图尺寸） */
  aspectRatio?: string;
}

/** 单卡：成功显产物（点击=选中该变体；角标预览按钮） */
function OutcomeCard({
  assetId,
  jobType,
  status,
  errorMessage,
  picked,
  onPick,
  onPreview,
  faved,
  onToggleFav,
}: {
  assetId: string | null;
  jobType: string;
  status: string;
  errorMessage: string | null;
  picked: boolean;
  onPick: () => void;
  onPreview: () => void;
  faved: boolean;
  onToggleFav: () => void;
}) {
  const isVideo = jobType === "video";
  return (
    <div
      className={cn(
        "group relative aspect-square overflow-hidden rounded-lg border bg-muted outline-none transition-colors",
        picked ? "border-brand ring-2 ring-brand/40" : "border-border hover:border-ring/50",
      )}
    >
      {status === "SUCCEEDED" && assetId ? (
        <>
          <button type="button" onClick={onPick} className="absolute inset-0 size-full" title="点击选中（抽卡）">
            {isVideo ? (
              <video
                src={ASSET_FILE_URL(assetId)}
                muted
                loop
                autoPlay
                playsInline
                className="size-full bg-black object-cover"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={ASSET_FILE_URL(assetId)}
                alt="生成产物"
                loading="lazy"
                className="size-full object-cover"
              />
            )}
          </button>
          {picked ? (
            <span className="absolute top-1.5 left-1.5 z-10 flex size-5 items-center justify-center rounded-full bg-brand text-white">
              <CheckIcon className="size-3" />
            </span>
          ) : null}
          <div className="absolute top-1 right-1 z-10 hidden flex-col gap-1 group-hover:flex">
            <button
              type="button"
              title="预览大图"
              aria-label="预览大图"
              onClick={onPreview}
              className="flex size-6 items-center justify-center rounded-full bg-background/85 text-foreground/80 shadow-sm hover:bg-background"
            >
              <SparklesIcon className="size-3" />
            </button>
            <button
              type="button"
              title={faved ? "取消收藏" : "收藏"}
              aria-label={faved ? "取消收藏" : "收藏"}
              onClick={onToggleFav}
              className={cn(
                "flex size-6 items-center justify-center rounded-full bg-background/85 shadow-sm hover:bg-background",
                faved ? "text-rose-500" : "text-foreground/80",
              )}
            >
              <HeartIcon className={cn("size-3", faved && "fill-current")} />
            </button>
            <a
              href={ASSET_FILE_URL(assetId)}
              download
              title="下载"
              aria-label="下载"
              className="flex size-6 items-center justify-center rounded-full bg-background/85 text-foreground/80 shadow-sm hover:bg-background"
            >
              <DownloadIcon className="size-3" />
            </a>
          </div>
        </>
      ) : (
        <div
          className={cn(
            "absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center",
            status === "FAILED" || status === "CANCELLED"
              ? "bg-destructive/10 text-destructive"
              : "bg-muted/80 text-muted-foreground",
          )}
        >
          {status === "FAILED" || status === "CANCELLED" ? (
            <CircleAlertIcon className="size-5" />
          ) : (
            <Loader2Icon className="size-5 animate-spin" />
          )}
          <span className="text-xs font-medium">
            {status === "FAILED" || status === "CANCELLED" ? errorMessage ?? "生成失败" : status === "RUNNING" ? "生成中" : "排队中"}
          </span>
        </div>
      )}
    </div>
  );
}

/** 全屏预览浮层（图片直出 / 视频带控制条） */
function PreviewOverlay({
  assetId,
  jobType,
  onClose,
}: {
  assetId: string;
  jobType: string;
  onClose: () => void;
}) {
  const isVideo = jobType === "video" || jobType === "compose";
  const url = ASSET_FILE_URL(assetId);
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-6"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="relative flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        role="presentation"
      >
        <div className="flex max-h-[78vh] flex-1 items-center justify-center bg-black">
          {isVideo ? (
            <video src={url} controls autoPlay loop muted playsInline className="max-h-[78vh] w-full object-contain" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt="预览" className="max-h-[78vh] w-full object-contain" />
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
          <span className="text-xs text-muted-foreground">{isVideo ? "视频产物" : "图像产物"} · {assetId.slice(0, 12)}…</span>
          <div className="flex items-center gap-2">
            <a
              href={url}
              download
              className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs transition-colors hover:bg-accent"
            >
              <DownloadIcon className="size-3.5" /> 下载
            </a>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <XIcon className="size-3.5" /> 关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ResultDialog({
  run,
  open,
  onOpenChange,
  onNewRun,
  onRefine,
  promptJobs,
  contextLabel,
  modelId,
  videoModelId,
  imageCount,
  resolution,
  styleName,
  durationSec,
  aspectRatio,
}: ResultDialogProps) {
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [phase, setPhase] = useState<"idle" | "ready" | "generating" | "done">("idle");
  const [generating, setGenerating] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [adopted, setAdopted] = useState(false);
  /** 抽卡：slot（shotId 或 jobId）→ 选中 assetId */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ assetId: string; jobType: string } | null>(null);
  const [favedIds, setFavedIds] = useState<Set<string>>(new Set());
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [savedTaskId, setSavedTaskId] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const scriptId = run?.scriptId ?? "";
  /** 无脚本链路：jobIds 集合（{+} 直生成 run.jobs 或素材中心传入） */
  const promptJobIds = useMemo(() => {
    const ids = promptJobs?.map((job) => job.id) ?? run?.jobs?.map((job) => job.id) ?? [];
    return new Set(ids);
  }, [promptJobs, run]);
  const isScriptless = !scriptId && promptJobIds.size > 0;
  const dialogTitle = isScriptless ? (contextLabel ?? "生成结果") : run?.briefAngle ?? "生成结果";

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const refreshJobs = useCallback(async (): Promise<JobRow[]> => {
    if (!run) return [];
    let rows: JobRow[] = [];
    if (scriptId) {
      const data = await contentFactoryFetch<{ jobs: JobRow[] }>(
        `/api/growth/generation-jobs?scriptId=${encodeURIComponent(scriptId)}&limit=60`,
      );
      rows = data.jobs;
    } else if (promptJobIds.size > 0) {
      const data = await contentFactoryFetch<{ jobs: JobRow[] }>(
        `/api/growth/generation-jobs?limit=100`,
      );
      rows = data.jobs.filter((job) => promptJobIds.has(job.id));
    }
    setJobs(rows);
    return rows;
  }, [run, scriptId, promptJobIds]);

  // 收藏态（数据库 studio_media_favorites）
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void contentFactoryFetch<{ favorites: Array<{ assetId: string }> }>(
      "/api/growth/studio/media-favorites",
    )
      .then((data) => {
        if (!cancelled) setFavedIds(new Set((data.favorites ?? []).map((f) => f.assetId)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 打开 / run 变化 → 重置；脚本链路预取一次（幂等重开），无脚本链路直接 generating
  useEffect(() => {
    if (!open || !run) return;
    setPhase(isScriptless ? "generating" : run.generatable ? "ready" : "idle");
    setJobs([]);
    setPicked({});
    setAdopted(run.campaignStatus === "REVIEW" || run.campaignStatus === "READY_TO_PUBLISH");
    setSaveState("idle");
    setSavedTaskId(null);
    setGenerating(false);
    setRetrying(false);
    refreshJobs()
      .then((rows) => {
        if (rows.length > 0) setPhase("generating");
      })
      .catch(() => {});
    return stopPolling;
  }, [open, run, isScriptless, refreshJobs, stopPolling]);

  // 轮询：generating 阶段每 4s 拉任务，全部终态 → done
  useEffect(() => {
    if (!open || !run || phase !== "generating") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const rows = await refreshJobs();
        if (cancelled) return;
        if (rows.length > 0 && rows.every((job) => TERMINAL_JOB_STATUSES.has(job.status))) {
          setPhase("done");
        }
      } catch {
        // 单次轮询失败不终止（网络抖动容错）
      }
    };
    void tick();
    pollTimer.current = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, run, phase, refreshJobs, stopPolling]);

  /** 按镜头分组（shotId 保序；无 shotId 的直生成每任务一组） */
  const groups = useMemo(() => {
    const map = new Map<string, { slot: string; label: string; rows: JobRow[] }>();
    for (const job of jobs) {
      const slot = job.shotId ?? `job:${job.id}`;
      if (!map.has(slot)) {
        map.set(slot, { slot, label: job.shotId ? `镜头 ${job.shotId.replace(/^shot-?/, "")}` : "直生成", rows: [] });
      }
      map.get(slot)!.rows.push(job);
    }
    return Array.from(map.values());
  }, [jobs]);

  // 抽卡默认：每组首个成功产物自动选中
  useEffect(() => {
    setPicked((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const group of groups) {
        if (next[group.slot]) continue;
        const ok = group.rows.find(
          (job) => job.status === "SUCCEEDED" && toJsonArray(job.outputAssetIds)[0],
        );
        const assetId = ok ? toJsonArray(ok.outputAssetIds)[0] : null;
        if (assetId) {
          next[group.slot] = assetId;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [groups]);

  const pickedAssets = useMemo(
    () => Array.from(new Set(Object.values(picked).filter(Boolean))),
    [picked],
  );

  const failedJobs = useMemo(
    () => jobs.filter((job) => job.status === "FAILED" || job.status === "CANCELLED"),
    [jobs],
  );
  const finished = jobs.filter((job) => job.status === "SUCCEEDED").length;
  const progressPercent =
    jobs.length === 0 ? 0 : Math.round(((finished + failedJobs.length) / jobs.length) * 100);

  /** 成本透明：生成前预估 / 生成后实际（官方指导价 × 汇率 × 1+20% 损耗） */
  const estimateModelId =
    run?.jobType === "video"
      ? (videoModelId ?? DEFAULT_STUDIO_VIDEO_MODEL_ID)
      : (modelId ?? DEFAULT_STUDIO_IMAGE_MODEL_ID);
  const unitCny = quoteStudioBilling({ modelId: estimateModelId, count: 1 })?.unitCny ?? 0;
  const estimateCount = jobs.length > 0 ? jobs.length : (run?.shotCount ?? 0) * Math.max(1, imageCount ?? 1);
  const estimateCny = unitCny * estimateCount;
  const actualCnySettled = cnyFromUsdBase(
    jobs.reduce((sum, job) => sum + (job.status === "SUCCEEDED" ? (job.actualCost ?? 0) : 0), 0),
  );

  const toggleFav = useCallback(async (assetId: string, jobType: string) => {
    try {
      const data = await contentFactoryFetch<{ favorited: boolean }>(
        "/api/growth/studio/media-favorites",
        { method: "POST", body: JSON.stringify({ assetId, jobType }) },
      );
      setFavedIds((prev) => {
        const next = new Set(prev);
        if (data.favorited) next.add(assetId);
        else next.delete(assetId);
        return next;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏操作失败");
    }
  }, []);

  const handleGenerate = useCallback(async () => {
    if (!run?.scriptId) return;
    setGenerating(true);
    try {
      await studioGenerate(run.scriptId, {
        ...(modelId ? { modelId } : {}),
        ...(imageCount ? { imageCount } : {}),
        ...(resolution ? { resolution } : {}),
        ...(styleName ? { styleName } : {}),
        ...(durationSec ? { durationSec } : {}),
        ...(aspectRatio ? { aspectRatio: aspectRatio as StudioAspectRatio } : {}),
      });
      await refreshJobs();
      setPhase("generating");
      toast.success("已入队，Agent 正在逐镜头生成");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成失败，请稍后再试");
    } finally {
      setGenerating(false);
    }
  }, [run, refreshJobs, modelId, imageCount, resolution, styleName, durationSec, aspectRatio]);

  const handleAdopt = useCallback(async () => {
    if (!run?.campaignId) return;
    setAdopting(true);
    try {
      await adoptCampaign(run.campaignId);
      setAdopted(true);
      toast.success("已采纳：战役进入送审，可在工作台继续跟踪");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "采纳失败");
    } finally {
      setAdopting(false);
    }
  }, [run]);

  const handleRetry = useCallback(async () => {
    if (!run || failedJobs.length === 0) return;
    setRetrying(true);
    try {
      await Promise.all(
        failedJobs.map((job) =>
          contentFactoryFetch("/api/growth/generation-jobs", {
            method: "POST",
            body: JSON.stringify({
              jobType: job.jobType,
              scriptId: job.scriptId,
              shotId: job.shotId ?? undefined,
              campaignId: run.campaignId || undefined,
              idempotencyKey: `studio:${run.scriptId}:${job.shotId ?? job.id}:r${job.retryCount + 1}`,
            }),
          }),
        ),
      );
      toast.success(`已重新入队 ${failedJobs.length} 个镜头`);
      setPhase("generating");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重试失败");
    } finally {
      setRetrying(false);
    }
  }, [run, failedJobs]);

  /** 保存到发布中心：选中资产 → PublishTask(DRAFT) → PUBLISH_REVIEW 审批 →（批准后）zip */
  const handleSaveToPublish = useCallback(async () => {
    if (!run || pickedAssets.length === 0) {
      toast.error("请先点击卡片选中要保存的产物（抽卡）");
      return;
    }
    setSaveState("working");
    try {
      // 1. 脚本链路：查已有任务（幂等复用；无脚本链路每次新建）
      if (scriptId) {
        const { tasks } = await contentFactoryFetch<{ tasks: PublishTaskLite[] }>(
          `/api/growth/publishing?scriptId=${encodeURIComponent(scriptId)}`,
        );
        const task = tasks[0];
        if (task) {
          if (task.exportPackageUrl) {
            setSavedTaskId(task.id);
            setSaveState("saved");
            window.open(task.exportPackageUrl, "_blank");
            return;
          }
          const { package: pkg } = await contentFactoryFetch<{ package: { bundleUrl: string } }>(
            `/api/growth/publishing/${encodeURIComponent(task.id)}/export`,
            { method: "POST" },
          );
          setSavedTaskId(task.id);
          setSaveState("saved");
          window.open(pkg.bundleUrl, "_blank");
          return;
        }
      }
      // 2. 新建发布任务（选中资产为内容清单；无脚本/战役链路需自带 BrandKit 过品牌门禁）
      let brandKitId: string | undefined;
      let aliveAssets = pickedAssets;
      if (!scriptId && !run.campaignId) {
        const [kits, assetRows] = await Promise.all([
          contentFactoryFetch<Array<{ id: string; archivedAt: string | null }>>(
            "/api/content-factory/brand-kits",
          ).catch(() => [] as Array<{ id: string; archivedAt: string | null }>),
          contentFactoryFetch<Array<{ id: string; archivedAt: string | null }>>(
            "/api/content-factory/assets",
          ).catch(() => [] as Array<{ id: string; archivedAt: string | null }>),
        ]);
        brandKitId = kits.find((kit) => !kit.archivedAt)?.id;
        // 过滤已归档/已删除资产（死链产物不进发布清单）
        const alive = new Set(assetRows.filter((row) => !row.archivedAt).map((row) => row.id));
        aliveAssets = pickedAssets.filter((id) => alive.has(id));
        if (aliveAssets.length === 0) {
          toast.error("选中产物对应的素材已被删除，请重新生成后再保存");
          setSaveState("idle");
          return;
        }
        if (!brandKitId) {
          toast.error("工作区暂无可用 BrandKit：请先在品牌资产中创建，再保存到发布中心");
          setSaveState("idle");
          return;
        }
      }
      const { task: created } = await contentFactoryFetch<{ task: PublishTaskLite }>(
        "/api/growth/publishing",
        {
          method: "POST",
          body: JSON.stringify({
            title: `营销工作室 · ${dialogTitle}`,
            ...(run.campaignId ? { campaignId: run.campaignId } : {}),
            ...(scriptId ? { scriptId } : {}),
            ...(brandKitId ? { brandKitId } : {}),
            contentAssetIds: aliveAssets.slice(0, 20),
          }),
        },
      );
      setSavedTaskId(created.id);
      // 3. 创建 PUBLISH_REVIEW 审批点（异人审批）
      await contentFactoryFetch(
        `/api/growth/publishing/${encodeURIComponent(created.id)}/approval`,
        { method: "POST" },
      );
      setSaveState("awaiting_approval");
      toast.success("已保存到发布中心并提交发布审批；批准后回此点击可打包下载");
    } catch (err) {
      setSaveState("idle");
      const message = err instanceof Error ? err.message : "保存失败";
      if (message.includes("发布门禁拦截")) {
        toast.warning("已保存到发布中心（DRAFT 留痕）：门禁待修订，请到发布中心补全信息后重提");
      } else {
        toast.error(message);
      }
    }
  }, [run, scriptId, pickedAssets, dialogTitle]);

  if (!run) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SparklesIcon className="size-4 text-brand" />
            {dialogTitle}
          </DialogTitle>
          <DialogDescription>
            {isScriptless
              ? `${jobs.length} 个作品 · 点击卡片选中（抽卡），已选 ${pickedAssets.length}`
              : `战役已自动编排 · ${run.shotCount} 个分镜 · 脚本状态 ${run.scriptStatus}`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* blocked：编排前置缺口 */}
          {!run.generatable && !isScriptless ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
              <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-amber-600 dark:text-amber-400">
                <CircleAlertIcon className="size-4" />
                还不能生成，请先解决以下问题
              </p>
              <ul className="space-y-1 text-sm text-muted-foreground">
                {run.blockers.map((blocker) => (
                  <li key={blocker.code}>· {blocker.message}</li>
                ))}
              </ul>
              <div className="mt-3 flex justify-end">
                <Button variant="outline" onClick={onNewRun}>
                  换个模板重试
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* 进度 / 判优区 */}
              {jobs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center">
                  <p className="text-sm text-muted-foreground">
                    {isScriptless
                      ? "任务已入队，Agent 正在生成…"
                      : `脚本与分镜已就绪（${run.shotCount} 个镜头），点击「生成」开始制作`}
                  </p>
                  {!isScriptless ? (
                    <p className="mt-1 text-xs text-muted-foreground/70">
                      生成 = 确认脚本并开始 · 预计消耗 <span className="font-medium tabular-nums text-foreground">{formatCny(estimateCny)}</span>
                      <span className="text-muted-foreground/70">（{estimateCount} × {formatCny(unitCny)}，官方指导价 + 20% 项目损耗）</span>
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">
                      {phase === "generating" ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Loader2Icon className="size-3.5 animate-spin" />
                          Agent 生成中…
                        </span>
                      ) : failedJobs.length > 0 ? (
                        `${finished}/${jobs.length} 完成 · ${failedJobs.length} 失败`
                      ) : (
                        `${finished}/${jobs.length} 完成`
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      {jobs.length > 0 ? (
                        <Badge variant="outline" className="tabular-nums">
                          {phase === "generating" ? "已入队预估" : "实际消耗"}{" "}
                          {formatCny(actualCnySettled > 0 ? actualCnySettled : estimateCny)}
                        </Badge>
                      ) : null}
                      <Badge variant="secondary">已选 {pickedAssets.length}</Badge>
                      <Badge variant={failedJobs.length > 0 ? "destructive" : "secondary"}>
                        {phase === "generating" ? "进行中" : "已结束"}
                      </Badge>
                    </span>
                  </div>
                  <Progress value={progressPercent} />

                  {/* 按镜头分组网格（抽卡：点击选中） */}
                  <div className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
                    {groups.map((group) => (
                      <div key={group.slot} className="space-y-1.5">
                        <p className="text-xs font-medium text-muted-foreground">
                          {group.label}
                          {group.rows.length > 1 ? ` · ${group.rows.length} 个变体（点击抽卡）` : ""}
                        </p>
                        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
                          {group.rows.map((job) => {
                            const assetId =
                              job.status === "SUCCEEDED" ? toJsonArray(job.outputAssetIds)[0] ?? null : null;
                            return (
                              <OutcomeCard
                                key={job.id}
                                assetId={assetId}
                                jobType={job.jobType}
                                status={job.status}
                                errorMessage={job.errorMessage}
                                picked={Boolean(assetId && picked[group.slot] === assetId)}
                                onPick={() => {
                                  if (assetId) setPicked((prev) => ({ ...prev, [group.slot]: assetId }));
                                }}
                                onPreview={() => {
                                  if (assetId) setPreview({ assetId, jobType: job.jobType });
                                }}
                                faved={Boolean(assetId && favedIds.has(assetId))}
                                onToggleFav={() => {
                                  if (assetId) void toggleFav(assetId, job.jobType);
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 操作区：继续优化 + 保存到发布中心 */}
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                {onRefine && run.runContext?.mode === "template" ? (
                  <Button variant="ghost" onClick={() => onRefine(run)} disabled={generating} title="带当前产品/头像/描述重开复刻弹窗">
                    <SparklesIcon className="size-4" />
                    调整重现
                  </Button>
                ) : null}
                <Button variant="ghost" onClick={onNewRun} disabled={generating}>
                  换个再来
                </Button>
                {jobs.length === 0 && !isScriptless ? (
                  <Button variant="brand" onClick={handleGenerate} disabled={generating}>
                    {generating ? (
                      <>
                        <Loader2Icon className="size-4 animate-spin" />
                        提交中…
                      </>
                    ) : (
                      "生成"
                    )}
                  </Button>
                ) : (
                  <>
                    {failedJobs.length > 0 ? (
                      <Button variant="outline" onClick={handleRetry} disabled={retrying || phase === "generating"}>
                        {retrying ? (
                          <>
                            <Loader2Icon className="size-4 animate-spin" />
                            重试中…
                          </>
                        ) : (
                          <>
                            <RefreshCwIcon className="size-4" />
                            重新生成（{failedJobs.length}）
                          </>
                        )}
                      </Button>
                    ) : null}
                    {run.campaignId ? (
                      <Button variant="outline" onClick={handleAdopt} disabled={adopting || adopted || failedJobs.length > 0}>
                        {adopted ? (
                          <>
                            <CircleCheckIcon className="size-4 text-emerald-500" />
                            已采纳
                          </>
                        ) : (
                          "采纳战役"
                        )}
                      </Button>
                    ) : null}
                    <Button
                      variant="brand"
                      onClick={() => void handleSaveToPublish()}
                      disabled={saveState === "working" || pickedAssets.length === 0 || phase === "generating"}
                    >
                      {saveState === "working" ? (
                        <>
                          <Loader2Icon className="size-4 animate-spin" />
                          保存中…
                        </>
                      ) : saveState === "awaiting_approval" ? (
                        <>
                          <SendIcon className="size-4" />
                          已提交审批 · 点击打包
                        </>
                      ) : saveState === "saved" ? (
                        <>
                          <DownloadIcon className="size-4" />
                          导出包已就绪
                        </>
                      ) : (
                        <>
                          <SendIcon className="size-4" />
                          保存到发布中心（{pickedAssets.length}）
                        </>
                      )}
                    </Button>
                  </>
                )}
              </div>

              {saveState === "awaiting_approval" ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleCheckIcon className="size-3.5 text-amber-500" />
                  发布审批已提交（PUBLISH_REVIEW）：按合规要求需由其他成员在审批中心批准，批准后回此点击「打包」即可下载 zip；任务也可在发布中心跟踪。
                </p>
              ) : null}
              {saveState === "saved" && savedTaskId ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleCheckIcon className="size-3.5 text-emerald-500" />
                  导出包已就绪，若浏览器未自动下载，可到
                  <a href="/growth/publishing" className="underline underline-offset-2">发布中心</a>
                  重新获取。
                </p>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
      {preview ? (
        <PreviewOverlay
          assetId={preview.assetId}
          jobType={preview.jobType}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </Dialog>
  );
}
