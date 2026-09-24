"use client";

/**
 * 营销工作室 · 结果交付对话框（图2）
 *
 * 状态机：
 *   blocked     — run.generatable=false，展示 blockers（Agent 编排时发现的前置缺口）
 *   ready       — 脚本已就绪，展示分镜概要，等待「生成」
 *   generating  — 已入队，轮询 /api/growth/generation-jobs?scriptId=xxx，进度条
 *   done        — 全部终态：产物网格 + 采纳 / 重新生成（失败镜头）/ 导出
 *
 * 两键审批（用户确认的方案）：
 *   「生成」= POST /studio/runs/[scriptId]/generate（脚本整体审批 + 全镜头入队）
 *   「导出」= POST /publishing（建发布任务）→ POST /publishing/[id]/approval（PUBLISH_REVIEW 异人审批）
 *            → 审批人批准后再次点击即 POST /publishing/[id]/export 拿 zip 下载
 *   失败镜头「重试」= 前端换幂等键 studio:{scriptId}:{shotId}:r{retry+1} 重新入队
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  FileTextIcon,
  Loader2Icon,
  RefreshCwIcon,
  SparklesIcon,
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
import { adoptCampaign, studioGenerate, type StudioRunResult } from "./client";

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
  createdAt: string;
}

interface PublishTaskLite {
  id: string;
  status: string;
  exportPackageUrl: string | null;
}

type ExportState =
  | "idle"
  | "working"
  | "awaiting_approval"
  | "packaged";

interface ResultDialogProps {
  run: StudioRunResult | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewRun: () => void;
  /** 输入栏已选出图模型：透传「生成」键（图像任务用） */
  modelId?: string;
  /** 输入栏已选数量：透传「生成」键（1-4，每镜头变体数） */
  imageCount?: number;
  /** 输入栏已选分辨率：透传「生成」键（1K/2K/4K） */
  resolution?: string;
  /** 输入栏已选风格：透传「生成」键 */
  styleName?: string;
  /** 输入栏已选时长：透传「生成」键（秒） */
  durationSec?: number;
}

function JobPreview({ job }: { job: JobRow }) {
  const assetIds = toJsonArray(job.outputAssetIds);
  if (job.status !== "SUCCEEDED" || assetIds.length === 0) return null;
  const assetId = assetIds[0];
  const src = ASSET_FILE_URL(assetId);

  if (job.jobType === "video") {
    return (
      <video
        src={src}
        controls
        className="absolute inset-0 size-full bg-black object-contain"
      />
    );
  }
  if (job.jobType === "voice") {
    return (
      <div className="absolute inset-0 flex items-center justify-center p-2">
        <audio src={src} controls className="w-full" />
      </div>
    );
  }
  if (job.jobType === "subtitle") {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-muted-foreground">
        <FileTextIcon className="size-6" />
        <span className="text-xs">字幕文件</span>
      </div>
    );
  }
  // image / cover
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={`产物 ${assetId}`}
      className="absolute inset-0 size-full object-cover"
    />
  );
}

export function ResultDialog({
  run,
  open,
  onOpenChange,
  onNewRun,
  modelId,
  imageCount,
  resolution,
  styleName,
  durationSec,
}: ResultDialogProps) {
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [phase, setPhase] = useState<"idle" | "ready" | "generating" | "done">("idle");
  const [generating, setGenerating] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [exportState, setExportState] = useState<ExportState>("idle");
  const [exportPackageUrl, setExportPackageUrl] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const refreshJobs = useCallback(async (scriptId: string): Promise<JobRow[]> => {
    const data = await contentFactoryFetch<{ jobs: JobRow[] }>(
      `/api/growth/generation-jobs?scriptId=${encodeURIComponent(scriptId)}&limit=50`,
    );
    setJobs(data.jobs);
    return data.jobs;
  }, []);

  // 打开 / run 变化 → 重置状态；ready 阶段预取一次任务（幂等重开场景）
  useEffect(() => {
    if (!open || !run) return;
    setPhase(run.generatable ? "ready" : "idle");
    setJobs([]);
    setAdopted(run.campaignStatus === "REVIEW" || run.campaignStatus === "READY_TO_PUBLISH");
    setExportState("idle");
    setExportPackageUrl(null);
    setGenerating(false);
    setRetrying(false);
    refreshJobs(run.scriptId).then((rows) => {
      if (rows.length > 0) {
        setPhase("generating");
      }
    }).catch(() => {});
    return stopPolling;
  }, [open, run, refreshJobs, stopPolling]);

  // 轮询：generating 阶段每 4s 拉任务，全部终态 → done
  useEffect(() => {
    if (!open || !run || phase !== "generating") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const rows = await refreshJobs(run.scriptId);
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

  const handleGenerate = useCallback(async () => {
    if (!run) return;
    setGenerating(true);
    try {
      await studioGenerate(run.scriptId, {
        ...(modelId ? { modelId } : {}),
        ...(imageCount ? { imageCount } : {}),
        ...(resolution ? { resolution } : {}),
        ...(styleName ? { styleName } : {}),
        ...(durationSec ? { durationSec } : {}),
      });
      await refreshJobs(run.scriptId);
      setPhase("generating");
      toast.success("已入队，Agent 正在逐镜头生成");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "生成失败，请稍后再试");
    } finally {
      setGenerating(false);
    }
  }, [run, refreshJobs, modelId, imageCount, resolution, styleName, durationSec]);

  const handleAdopt = useCallback(async () => {
    if (!run) return;
    setAdopting(true);
    try {
      await adoptCampaign(run.campaignId);
      setAdopted(true);
      toast.success("已采纳：战役进入送审，可在工作台继续跟踪");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "采纳失败");
    } finally {
      setAdopting(false);
    }
  }, [run]);

  const handleRetry = useCallback(async () => {
    if (!run) return;
    const failed = jobs.filter(
      (job) => job.status === "FAILED" || job.status === "CANCELLED",
    );
    if (failed.length === 0) return;
    setRetrying(true);
    try {
      await Promise.all(
        failed.map((job) =>
          contentFactoryFetch("/api/growth/generation-jobs", {
            method: "POST",
            body: JSON.stringify({
              jobType: job.jobType,
              scriptId: job.scriptId,
              shotId: job.shotId ?? undefined,
              campaignId: run.campaignId,
              idempotencyKey: `studio:${run.scriptId}:${job.shotId ?? job.id}:r${job.retryCount + 1}`,
            }),
          }),
        ),
      );
      toast.success(`已重新入队 ${failed.length} 个镜头`);
      setPhase("generating");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "重试失败");
    } finally {
      setRetrying(false);
    }
  }, [run, jobs]);

  const handleExport = useCallback(async () => {
    if (!run) return;
    setExportState("working");
    try {
      // 1. 查已有发布任务（幂等：一脚本一任务链）
      const { tasks } = await contentFactoryFetch<{ tasks: PublishTaskLite[] }>(
        `/api/growth/publishing?scriptId=${encodeURIComponent(run.scriptId)}`,
      );
      const task = tasks[0];
      if (task) {
        if (task.exportPackageUrl) {
          setExportPackageUrl(task.exportPackageUrl);
          setExportState("packaged");
          window.open(task.exportPackageUrl, "_blank");
          return;
        }
        // 审批已批 → 直接打包；未批 → fail-closed 抛错走 toast
        const { package: pkg } = await contentFactoryFetch<{
          package: { bundleUrl: string };
        }>(`/api/growth/publishing/${encodeURIComponent(task.id)}/export`, {
          method: "POST",
        });
        setExportPackageUrl(pkg.bundleUrl);
        setExportState("packaged");
        window.open(pkg.bundleUrl, "_blank");
        return;
      }
      // 2. 无任务 → 建发布任务（产物随任务打包）
      const { task: created } = await contentFactoryFetch<{ task: PublishTaskLite }>(
        "/api/growth/publishing",
        {
          method: "POST",
          body: JSON.stringify({
            title: `营销工作室 · ${run.briefAngle}`,
            campaignId: run.campaignId,
            scriptId: run.scriptId,
            contentAssetIds: jobs.flatMap((job) => toJsonArray(job.outputAssetIds)).slice(0, 20),
          }),
        },
      );
      // 3. 创建 PUBLISH_REVIEW 审批点（异人审批，发起人不能自审）
      await contentFactoryFetch(
        `/api/growth/publishing/${encodeURIComponent(created.id)}/approval`,
        { method: "POST" },
      );
      setExportState("awaiting_approval");
      toast.success("已提交发布审批，审批人批准后再次点击「导出」即可打包下载");
    } catch (err: unknown) {
      setExportState("idle");
      toast.error(err instanceof Error ? err.message : "导出失败");
    }
  }, [run, jobs]);

  if (!run) return null;

  const finished = jobs.filter((job) => job.status === "SUCCEEDED").length;
  const failedJobs = jobs.filter(
    (job) => job.status === "FAILED" || job.status === "CANCELLED",
  );
  const total = Math.max(jobs.length, run.shotCount);
  const progressPercent =
    jobs.length === 0
      ? 0
      : Math.round(((finished + failedJobs.length) / Math.max(jobs.length, 1)) * 100);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SparklesIcon className="size-4 text-brand" />
            {run.briefAngle}
          </DialogTitle>
          <DialogDescription>
            战役已自动编排 · {run.shotCount} 个分镜 · 脚本状态 {run.scriptStatus}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* blocked：Agent 编排发现的前置缺口 */}
          {!run.generatable ? (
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
              {/* 进度区 */}
              {jobs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center">
                  <p className="text-sm text-muted-foreground">
                    脚本与分镜已就绪（{run.shotCount} 个镜头），点击「生成」开始制作
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground/70">
                    生成 = 确认脚本并开始 · 产物将在本对话框内交付
                  </p>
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
                    <Badge variant={failedJobs.length > 0 ? "destructive" : "secondary"}>
                      {phase === "generating" ? "进行中" : "已结束"}
                    </Badge>
                  </div>
                  <Progress value={progressPercent} />
                  {/* 产物网格 */}
                  <div className="grid max-h-72 grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-3">
                    {jobs.map((job) => (
                      <div
                        key={job.id}
                        className="group relative aspect-[9/16] overflow-hidden rounded-lg border border-border bg-muted"
                      >
                        <JobPreview job={job} />
                        {job.status !== "SUCCEEDED" ? (
                          <div
                            className={cn(
                              "absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center",
                              job.status === "FAILED" || job.status === "CANCELLED"
                                ? "bg-destructive/10 text-destructive"
                                : "bg-muted/80 text-muted-foreground",
                            )}
                          >
                            {job.status === "FAILED" || job.status === "CANCELLED" ? (
                              <CircleAlertIcon className="size-5" />
                            ) : (
                              <Loader2Icon className="size-5 animate-spin" />
                            )}
                            <span className="text-xs font-medium">
                              {job.status === "FAILED" || job.status === "CANCELLED"
                                ? job.errorMessage ?? "生成失败"
                                : job.status === "RUNNING"
                                  ? "生成中"
                                  : "排队中"}
                            </span>
                            <span className="text-[10px] uppercase tracking-wide opacity-70">
                              {job.jobType} · {job.shotId?.slice(-6) ?? job.id.slice(-6)}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 操作区 */}
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                <Button variant="ghost" onClick={onNewRun} disabled={generating}>
                  换模板再跑
                </Button>
                {jobs.length === 0 ? (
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
                      <Button
                        variant="outline"
                        onClick={handleRetry}
                        disabled={retrying || phase === "generating"}
                      >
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
                    <Button
                      variant="outline"
                      onClick={handleAdopt}
                      disabled={adopting || adopted || failedJobs.length > 0}
                    >
                      {adopted ? (
                        <>
                          <CircleCheckIcon className="size-4 text-emerald-500" />
                          已采纳
                        </>
                      ) : (
                        "采纳"
                      )}
                    </Button>
                    <Button
                      variant="brand"
                      onClick={handleExport}
                      disabled={exportState === "working" || failedJobs.length > 0}
                    >
                      {exportState === "working" ? (
                        <>
                          <Loader2Icon className="size-4 animate-spin" />
                          处理中…
                        </>
                      ) : (
                        <>
                          <DownloadIcon className="size-4" />
                          {exportState === "awaiting_approval" ? "导出（待审批）" : "导出"}
                        </>
                      )}
                    </Button>
                  </>
                )}
              </div>

              {exportState === "awaiting_approval" ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleCheckIcon className="size-3.5 text-amber-500" />
                  发布审批已提交（PUBLISH_REVIEW）：按合规要求需由其他成员批准，批准后回到此处点「导出」即可下载 zip。
                </p>
              ) : null}
              {exportState === "packaged" && exportPackageUrl ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleCheckIcon className="size-3.5 text-emerald-500" />
                  导出包已就绪，若浏览器未自动下载，
                  <a href={exportPackageUrl} className="underline underline-offset-2" target="_blank" rel="noreferrer">
                    点此下载
                  </a>
                </p>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
