"use client";

/**
 * 【生成队列】前端数据层（M3-B 生成任务编排）
 *
 * - 复用 contentFactoryFetch（x-workspace-id 头 + json.data 解包）
 * - 列表 / 详情 / 入队 / 取消；列表存在 QUEUED|RUNNING 活跃任务时自动轮询
 *   （R1 刷新恢复：页面刷新后重新拉全量列表即恢复轮询，无需会话态）
 * - 重新生成 = 用原任务参数 + 新 idempotencyKey 入队新 Job（inputSnapshot 建行定稿、写后不可变）
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { contentFactoryFetch } from "@/components/content-factory/client";
import type {
  GenerationJobDetail,
  GenerationReceiptView,
} from "@/lib/server/content-factory/generation-orchestrator";

export type GenerationJobRow = GenerationJobDetail["job"];
export type GenerationReceiptRow = GenerationReceiptView;

export const GENERATION_JOB_TYPES = [
  "image",
  "cover",
  "voice",
  "subtitle",
  "video",
  "compose",
] as const;
export type GenerationJobTypeOption = (typeof GENERATION_JOB_TYPES)[number];

export const GENERATION_JOB_TYPE_LABELS: Record<GenerationJobTypeOption, string> = {
  image: "分镜图片",
  cover: "封面图",
  voice: "配音",
  subtitle: "字幕",
  video: "分镜视频",
  compose: "成片合成",
};

export const GENERATION_JOB_STATUS_FILTERS = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
] as const;

export const GENERATION_STATUS_META: Record<string, { label: string; className: string }> = {
  QUEUED: {
    label: "排队中",
    className: "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  },
  RUNNING: {
    label: "执行中",
    className: "border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400",
  },
  SUCCEEDED: {
    label: "成功",
    className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  FAILED: {
    label: "失败",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  CANCELLED: {
    label: "已取消",
    className: "border-muted-foreground/30 bg-muted text-muted-foreground",
  },
};

const ACTIVE_STATUSES = new Set(["QUEUED", "RUNNING"]);
const POLL_INTERVAL_MS = 4000;

/** 生成幂等键（客户端作用域 + 时间戳 + 随机段），满足入队校验 8-128 长度 */
export function makeGenerationIdempotencyKey(scope = "ui"): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14).padEnd(12, "0");
  return `${scope}-${Date.now().toString(36)}-${random}`;
}

/** 生成任务错误人性化（正则规则链，未命中返回原文） */
export function humanizeGenerationJobError(raw: string): string {
  if (/GENERATION_PROMPT_MISSING|prompt 为空|生成提示词为空/i.test(raw))
    return "生成提示词缺失：请先在脚本工作台为分镜填写画面描述（generationPrompt），或入队时直接填写 prompt。";
  if (/GENERATION_BUDGET_EXCEEDED|成本熔断|超预算|预算/i.test(raw))
    return "成本熔断触发：本批次预估成本超过单轮上限，可减少任务数量或提高 maxCostPerRun 后重试。";
  if (/GENERATION_SCRIPT_NOT_GENERATABLE|门禁|blockers/i.test(raw))
    return "脚本未过生成门禁：请先完成整体与逐镜头审批，并确认分镜画面描述已填写、时长在允许区间。";
  if (/GENERATION_JOB_NOT_CANCELLABLE|不可取消|无法取消/i.test(raw))
    return "任务当前状态不可取消：仅排队中或执行中的任务可以取消。";
  if (/GENERATION_JOB_TIMEOUT|超时/i.test(raw))
    return "任务超过执行时限被判死：可在详情页查看回执链，确认供应商耗时后重试。";
  if (/GENERATION_JOB_NOT_FOUND|不存在或无权访问/i.test(raw))
    return "任务不存在或无权访问：可能已被删除，或当前工作区不匹配。";
  if (/GENERATION_JOB_STATUS_INVALID/i.test(raw))
    return "状态筛选值不合法：仅支持 QUEUED/RUNNING/SUCCEEDED/FAILED/CANCELLED。";
  if (/GENERATION_JOB_INPUT_INVALID|入队参数校验失败/i.test(raw))
    return "入队参数不合法：请检查任务类型、脚本 ID 与成本上限后重试。";
  if (/GENERATION_SNAPSHOT_INVALID/i.test(raw))
    return "任务快照异常：该任务记录的输入快照不完整，请联系管理员核查。";
  if (/权限|FORBIDDEN|cannot/i.test(raw))
    return "权限不足：该操作需要成员及以上角色。";
  return raw;
}

export interface EnqueueGenerationJobRequest {
  jobType: string;
  scriptId?: string;
  shotId?: string;
  prompt?: string;
  provider?: string;
  providerOptions?: Record<string, unknown>;
  campaignId?: string;
  templateId?: string;
  idempotencyKey: string;
  maxCostPerRun?: number;
}

export interface UseGenerationJobsOptions {
  scriptId?: string;
  status?: string;
  /** 自动轮询开关（默认开） */
  poll?: boolean;
}

export interface UseGenerationJobsResult {
  jobs: GenerationJobRow[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<GenerationJobRow[]>;
  enqueue: (
    input: EnqueueGenerationJobRequest,
  ) => Promise<{ job: GenerationJobRow; idempotentReplay: boolean }>;
  cancel: (jobId: string) => Promise<{ id: string; status: string }>;
  loadDetail: (jobId: string) => Promise<GenerationJobDetail>;
}

export function useGenerationJobs(options: UseGenerationJobsOptions = {}): UseGenerationJobsResult {
  const { scriptId, status, poll = true } = options;
  const [jobs, setJobs] = useState<GenerationJobRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<GenerationJobRow[]> => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (scriptId) params.set("scriptId", scriptId);
      if (status) params.set("status", status);
      const qs = params.toString();
      const data = await contentFactoryFetch<{ jobs: GenerationJobRow[] }>(
        `/api/growth/generation-jobs${qs ? `?${qs}` : ""}`,
      );
      setJobs(data.jobs);
      setError(null);
      return data.jobs;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return [];
    } finally {
      setLoading(false);
    }
  }, [scriptId, status]);

  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  // 活跃任务自动轮询：本轮结果仍存在 QUEUED/RUNNING 时延迟续轮；页面刷新后由首次 tick 恢复（R1）
  useEffect(() => {
    if (!poll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const rows = await refreshRef.current();
      if (cancelled) return;
      if (rows.some((row) => ACTIVE_STATUSES.has(row.status))) {
        timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [poll, refresh]);

  const enqueue = useCallback(
    async (
      input: EnqueueGenerationJobRequest,
    ): Promise<{ job: GenerationJobRow; idempotentReplay: boolean }> => {
      const data = await contentFactoryFetch<{
        job: GenerationJobRow;
        idempotentReplay: boolean;
      }>("/api/growth/generation-jobs", {
        method: "POST",
        body: JSON.stringify(input),
      });
      void refreshRef.current();
      return data;
    },
    [],
  );

  const cancel = useCallback(
    async (jobId: string): Promise<{ id: string; status: string }> => {
      const data = await contentFactoryFetch<{ job: { id: string; status: string } }>(
        `/api/growth/generation-jobs/${encodeURIComponent(jobId)}/cancel`,
        { method: "POST" },
      );
      void refreshRef.current();
      return data.job;
    },
    [],
  );

  const loadDetail = useCallback(
    async (jobId: string): Promise<GenerationJobDetail> =>
      contentFactoryFetch<GenerationJobDetail>(
        `/api/growth/generation-jobs/${encodeURIComponent(jobId)}`,
      ),
    [],
  );

  return { jobs, loading, error, refresh, enqueue, cancel, loadDetail };
}
