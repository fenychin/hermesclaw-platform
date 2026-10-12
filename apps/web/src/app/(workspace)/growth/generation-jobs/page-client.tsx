"use client";

/**
 * 【生成队列】生成任务列表 + 详情 + 入队/取消/重新生成（M3-B 执行正文第 5 条）
 *
 * - 列表：状态筛选 / 脚本筛选 / 活跃任务自动轮询（QUEUED|RUNNING）
 * - 详情：Job 概览 + ActionReceipt 回执链（逐条哈希读后核验结果可视化）
 * - 入队：jobType + 脚本（prompt 派生）或显式 prompt；重复派发由幂等键兜底
 * - 重新生成 = 原参数 + 新 idempotencyKey 入队新 Job（快照不可变，不改写原行）
 */
import { useCallback, useState } from "react";
import {
  Ban,
  Eye,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { cnyFromUsdBase, formatCny } from "@/lib/studio-billing";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime, toJsonArray } from "@/components/content-factory/client";
import type { GenerationJobDetail } from "@/lib/server/content-factory/generation-orchestrator";
import {
  GENERATION_JOB_STATUS_FILTERS,
  GENERATION_JOB_TYPES,
  GENERATION_JOB_TYPE_LABELS,
  GENERATION_STATUS_META,
  humanizeGenerationJobError,
  makeGenerationIdempotencyKey,
  useGenerationJobs,
  type GenerationJobRow,
  type GenerationJobTypeOption,
  type GenerationReceiptRow,
} from "@/hooks/use-generation-jobs";

const TERMINAL_STATUSES = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const CANCELLABLE_STATUSES = new Set(["QUEUED", "RUNNING"]);

const RECEIPT_OUTCOME_META: Record<string, { label: string; className: string }> = {
  SUCCESS: {
    label: "成功",
    className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  FAILED: {
    label: "失败",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
};

interface EnqueueFormState {
  jobType: GenerationJobTypeOption;
  scriptId: string;
  shotId: string;
  prompt: string;
  provider: string;
  maxCostPerRun: string;
}

const EMPTY_FORM: EnqueueFormState = {
  jobType: "image",
  scriptId: "",
  shotId: "",
  prompt: "",
  provider: "",
  maxCostPerRun: "",
};

export default function GenerationJobsClient() {
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [scriptIdFilter, setScriptIdFilter] = useState("");
  const [filterInput, setFilterInput] = useState("");
  const { jobs, loading, error, refresh, enqueue, cancel, loadDetail } = useGenerationJobs({
    scriptId: scriptIdFilter.trim() || undefined,
    status: statusFilter === "ALL" ? undefined : statusFilter,
  });

  const [detail, setDetail] = useState<GenerationJobDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [enqueueOpen, setEnqueueOpen] = useState(false);
  const [form, setForm] = useState<EnqueueFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeCount = jobs.filter(
    (job) => job.status === "QUEUED" || job.status === "RUNNING",
  ).length;

  // 外部 scriptId 输入失焦/回车才生效，避免每键重置轮询
  const applyScriptIdFilter = useCallback(() => {
    setScriptIdFilter(filterInput.trim());
  }, [filterInput]);

  // 关闭即重置表单（提交成功 / 取消按钮 / ESC·遮罩三条路径统一走此回调）
  const closeEnqueue = useCallback(() => {
    setEnqueueOpen(false);
    setForm(EMPTY_FORM);
  }, []);

  const openDetail = useCallback(
    async (jobId: string) => {
      setDetailOpen(true);
      setDetailLoading(true);
      setActionError(null);
      try {
        const data = await loadDetail(jobId);
        setDetail(data);
      } catch (err) {
        setDetail(null);
        setActionError(humanizeGenerationJobError(err instanceof Error ? err.message : String(err)));
      } finally {
        setDetailLoading(false);
      }
    },
    [loadDetail],
  );

  const handleCancel = useCallback(
    async (jobId: string) => {
      setActionError(null);
      try {
        const result = await cancel(jobId);
        setNotice(`任务已取消：${result.id.slice(-8)}（状态 ${result.status}）`);
      } catch (err) {
        setActionError(humanizeGenerationJobError(err instanceof Error ? err.message : String(err)));
      }
    },
    [cancel],
  );

  const handleEnqueue = useCallback(async () => {
    const scriptId = form.scriptId.trim();
    const prompt = form.prompt.trim();
    if (!scriptId && !prompt) {
      setActionError("入队参数不完整：请填写脚本 ID（由脚本派生提示词）或直接填写 prompt。");
      return;
    }
    const maxCostRaw = form.maxCostPerRun.trim();
    let maxCostPerRun: number | undefined;
    if (maxCostRaw.length > 0) {
      const parsed = Number(maxCostRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setActionError("成本上限不合法：请填写正数，或留空使用默认上限。");
        return;
      }
      maxCostPerRun = parsed;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      const result = await enqueue({
        jobType: form.jobType,
        ...(scriptId ? { scriptId } : {}),
        ...(form.shotId.trim() ? { shotId: form.shotId.trim() } : {}),
        ...(prompt ? { prompt } : {}),
        ...(form.provider.trim() ? { provider: form.provider.trim() } : {}),
        ...(maxCostPerRun !== undefined ? { maxCostPerRun } : {}),
        idempotencyKey: makeGenerationIdempotencyKey(`gen-${form.jobType}`),
      });
      setNotice(
        result.idempotentReplay
          ? `幂等重放：该幂等键已存在任务 ${result.job.id.slice(-8)}，未重复创建。`
          : `任务已入队：${result.job.id.slice(-8)}（${GENERATION_JOB_TYPE_LABELS[result.job.jobType as GenerationJobTypeOption] ?? result.job.jobType}）`,
      );
      closeEnqueue();
    } catch (err) {
      setActionError(humanizeGenerationJobError(err instanceof Error ? err.message : String(err)));
    } finally {
      setSubmitting(false);
    }
  }, [closeEnqueue, enqueue, form]);

  const handleRegenerate = useCallback(
    async (job: GenerationJobRow) => {
      setActionError(null);
      try {
        const result = await enqueue({
          jobType: job.jobType,
          ...(job.scriptId ? { scriptId: job.scriptId } : {}),
          ...(job.shotId ? { shotId: job.shotId } : {}),
          ...(job.provider ? { provider: job.provider } : {}),
          idempotencyKey: makeGenerationIdempotencyKey(`regen-${job.jobType}`),
        });
        setNotice(
          result.idempotentReplay
            ? `幂等重放：返回已有任务 ${result.job.id.slice(-8)}，未重复创建。`
            : `重新生成已入队（新任务 ${result.job.id.slice(-8)}），原任务保持不变。`,
        );
        setDetailOpen(false);
      } catch (err) {
        setActionError(humanizeGenerationJobError(err instanceof Error ? err.message : String(err)));
      }
    },
    [enqueue],
  );

  const detailJob = detail?.job ?? null;
  const detailCanRegenerate = detailJob !== null && TERMINAL_STATUSES.has(detailJob.status);
  const detailCanCancel = detailJob !== null && CANCELLABLE_STATUSES.has(detailJob.status);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">生成队列</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            每次生成一次派发、一份输入快照、一条可核验回执；重新生成 = 新任务，原任务永不改写。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
            {loading ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            刷新
          </Button>
          <Button size="sm" onClick={() => setEnqueueOpen(true)}>
            <Plus className="size-4" />
            新建生成任务
          </Button>
        </div>
      </header>

      {notice ? (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-400">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {actionError}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
          {humanizeGenerationJobError(error)}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={statusFilter}
          onValueChange={(value) => setStatusFilter(value ?? "ALL")}
        >
          <SelectTrigger className="w-36">
            <SelectValue placeholder="全部状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">全部状态</SelectItem>
            {GENERATION_JOB_STATUS_FILTERS.map((status) => (
              <SelectItem key={status} value={status}>
                {GENERATION_STATUS_META[status]?.label ?? status}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          className="w-64"
          placeholder="按脚本 ID 过滤（回车生效）"
          value={filterInput}
          onChange={(event) => setFilterInput(event.target.value)}
          onBlur={applyScriptIdFilter}
          onKeyDown={(event) => {
            if (event.key === "Enter") applyScriptIdFilter();
          }}
        />
        <Badge
          variant="outline"
          className={cn(
            "ml-auto",
            activeCount > 0
              ? "border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400"
              : "text-muted-foreground",
          )}
        >
          {activeCount > 0
            ? `${activeCount} 个任务进行中 · 自动刷新`
            : "无进行中任务"}
        </Badge>
      </div>

      {jobs.length === 0 && !loading ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center text-sm text-muted-foreground">
          暂无生成任务。点击右上角「新建生成任务」从已批准脚本派发第一单。
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {jobs.map((job) => {
            const statusMeta = GENERATION_STATUS_META[job.status] ?? {
              label: job.status,
              className: "text-muted-foreground",
            };
            const cancellable = CANCELLABLE_STATUSES.has(job.status);
            return (
              <div
                key={job.id}
                className="rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:bg-accent/40"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <Badge variant="outline" className={statusMeta.className}>
                    {statusMeta.label}
                  </Badge>
                  <span className="text-sm font-medium">
                    {GENERATION_JOB_TYPE_LABELS[job.jobType as GenerationJobTypeOption] ?? job.jobType}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">#{job.id.slice(-8)}</span>
                  <span className="text-xs text-muted-foreground">供应商 {job.provider}</span>
                  {job.retryCount > 0 ? (
                    <span className="text-xs text-amber-600 dark:text-amber-400">
                      已重试 {job.retryCount} 次
                    </span>
                  ) : null}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {formatDateTime(job.createdAt)}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  {job.costEstimate !== null ? (
                    <span className="text-xs text-muted-foreground">
                      预估成本 {formatCny(cnyFromUsdBase(job.costEstimate ?? 0))}
                    </span>
                  ) : null}
                  {toJsonArray(job.outputAssetIds).length > 0 ? (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400">
                      产出素材 {toJsonArray(job.outputAssetIds).length} 个
                    </span>
                  ) : null}
                  {job.errorCode ? (
                    <span className="text-xs text-destructive">
                      {job.errorCode}
                      {job.errorMessage ? `：${job.errorMessage}` : ""}
                    </span>
                  ) : null}
                  <span className="ml-auto flex items-center gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => void openDetail(job.id)}>
                      <Eye className="size-3.5" />
                      详情
                    </Button>
                    {cancellable ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => void handleCancel(job.id)}
                      >
                        <Ban className="size-3.5" />
                        取消
                      </Button>
                    ) : null}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 入队对话框 */}
      <Dialog
        open={enqueueOpen}
        onOpenChange={(open) => (open ? setEnqueueOpen(true) : closeEnqueue())}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>新建生成任务</DialogTitle>
            <DialogDescription>
              填写脚本 ID 时提示词自动从分镜派生（image/video 取画面描述，voice 取口播稿）；相同幂等键重复提交只会命中同一任务。
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label>任务类型</Label>
              <Select
                value={form.jobType}
                onValueChange={(value) =>
                  setForm((prev) => ({ ...prev, jobType: value as GenerationJobTypeOption }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GENERATION_JOB_TYPES.map((jobType) => (
                    <SelectItem key={jobType} value={jobType}>
                      {GENERATION_JOB_TYPE_LABELS[jobType]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>脚本 ID（与 prompt 至少填一项）</Label>
              <Input
                placeholder="已批准脚本的 ID"
                value={form.scriptId}
                onChange={(event) => setForm((prev) => ({ ...prev, scriptId: event.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>分镜 ID（可选，仅 image/video 单镜生成）</Label>
              <Input
                placeholder="留空则覆盖全部分镜"
                value={form.shotId}
                onChange={(event) => setForm((prev) => ({ ...prev, shotId: event.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label>prompt 覆写（可选）</Label>
              <Textarea
                rows={3}
                placeholder="显式提示词优先于脚本派生"
                value={form.prompt}
                onChange={(event) => setForm((prev) => ({ ...prev, prompt: event.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>供应商（可选）</Label>
                <Input
                  placeholder="留空用默认"
                  value={form.provider}
                  onChange={(event) => setForm((prev) => ({ ...prev, provider: event.target.value }))}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>成本上限（可选）</Label>
                <Input
                  placeholder="默认 50"
                  inputMode="decimal"
                  value={form.maxCostPerRun}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, maxCostPerRun: event.target.value }))
                  }
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeEnqueue} disabled={submitting}>
              取消
            </Button>
            <Button onClick={() => void handleEnqueue()} disabled={submitting}>
              {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
              入队
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 详情对话框 */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              任务详情
              {detailJob ? (
                <span className="ml-2 font-mono text-sm font-normal text-muted-foreground">
                  #{detailJob.id.slice(-8)}
                </span>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              输入快照建行时定稿且写后不可变；回执链逐条哈希核验，任何改写都会暴露。
            </DialogDescription>
          </DialogHeader>
          {detailLoading ? (
            <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />
              加载中…
            </div>
          ) : detailJob ? (
            <div className="grid gap-4">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-border px-3 py-3 text-sm">
                <DetailField label="类型">
                  {GENERATION_JOB_TYPE_LABELS[detailJob.jobType as GenerationJobTypeOption] ??
                    detailJob.jobType}
                </DetailField>
                <DetailField label="状态">
                  <Badge
                    variant="outline"
                    className={GENERATION_STATUS_META[detailJob.status]?.className ?? ""}
                  >
                    {GENERATION_STATUS_META[detailJob.status]?.label ?? detailJob.status}
                  </Badge>
                </DetailField>
                <DetailField label="供应商 / 模型">
                  {detailJob.provider}
                  {detailJob.model ? ` · ${detailJob.model}` : ""}
                </DetailField>
                <DetailField label="成本（预估 / 实际）">
                  {formatCny(cnyFromUsdBase(detailJob.costEstimate ?? 0))} / {formatCny(cnyFromUsdBase(detailJob.actualCost ?? 0))}
                </DetailField>
                <DetailField label="重试次数">{detailJob.retryCount}</DetailField>
                <DetailField label="幂等键">
                  <span className="break-all font-mono text-xs">{detailJob.idempotencyKey}</span>
                </DetailField>
                <DetailField label="创建时间">{formatDateTime(detailJob.createdAt)}</DetailField>
                <DetailField label="完成时间">{formatDateTime(detailJob.finishedAt)}</DetailField>
                {detailJob.errorCode ? (
                  <div className="col-span-2 text-destructive">
                    {detailJob.errorCode}
                    {detailJob.errorMessage ? `：${detailJob.errorMessage}` : ""}
                  </div>
                ) : null}
                {toJsonArray(detailJob.outputAssetIds).length > 0 ? (
                  <div className="col-span-2">
                    <div className="text-xs text-muted-foreground">产出素材</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {toJsonArray(detailJob.outputAssetIds).map((assetId) => (
                        <span
                          key={assetId}
                          className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
                        >
                          {assetId}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="grid gap-2">
                <div className="text-sm font-medium">回执链（{detail?.receipts.length ?? 0}）</div>
                {(detail?.receipts ?? []).length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
                    尚未产生回执：任务仍在排队或执行中。
                  </div>
                ) : (
                  (detail?.receipts ?? []).map((receipt) => (
                    <ReceiptCard key={receipt.receiptId} receipt={receipt} />
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="py-10 text-center text-sm text-muted-foreground">任务不存在或已失效。</div>
          )}
          <DialogFooter>
            {detailCanCancel && detailJob ? (
              <Button
                variant="outline"
                className="text-destructive"
                onClick={() => void handleCancel(detailJob.id)}
              >
                <Ban className="size-4" />
                取消任务
              </Button>
            ) : null}
            {detailCanRegenerate && detailJob ? (
              <Button onClick={() => void handleRegenerate(detailJob)}>
                <RotateCcw className="size-4" />
                重新生成（新任务）
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setDetailOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

function ReceiptCard({ receipt }: { receipt: GenerationReceiptRow }) {
  const outcomeMeta = RECEIPT_OUTCOME_META[receipt.outcome] ?? {
    label: receipt.outcome,
    className: "text-muted-foreground",
  };
  return (
    <div className="rounded-lg border border-border px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant="outline" className={outcomeMeta.className}>
          {outcomeMeta.label}
        </Badge>
        <span className="font-mono text-xs text-muted-foreground">{receipt.receiptId}</span>
        {receipt.hashValid ? (
          <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="size-3.5" />
            哈希核验通过
          </span>
        ) : (
          <span className="flex items-center gap-1 text-xs text-destructive">
            <ShieldX className="size-3.5" />
            哈希核验失败
          </span>
        )}
        {receipt.durationMs !== null ? (
          <span className="text-xs text-muted-foreground">耗时 {(receipt.durationMs / 1000).toFixed(1)}s</span>
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground">
          {formatDateTime(receipt.executedAt)}
        </span>
      </div>
      {receipt.errorCode || receipt.failureReason ? (
        <div className="mt-1.5 text-xs text-destructive">
          {receipt.errorCode ? `${receipt.errorCode}` : ""}
          {receipt.failureReason ? `：${receipt.failureReason}` : ""}
        </div>
      ) : null}
      {receipt.compiledPrompt ? (
        <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap rounded bg-muted px-2 py-1.5 font-mono text-xs text-muted-foreground">
          {receipt.compiledPrompt}
        </pre>
      ) : null}
    </div>
  );
}
