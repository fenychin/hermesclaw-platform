"use client";

/**
 * 【内容工厂新首页】P10-1 门面（Higgsfield 式 Command Bar）
 *
 * - 任务式标题 + 六任务预设 chips + Command Bar（意图输入 + 上下文 pills + CTA）
 * - 发起即创建服务端 GenerationJob（R1：无前端编排，POST /api/growth/generation-jobs），
 *   任务推进由 useGenerationJobs 4s 自动轮询恢复
 * - 上下文 pills：Campaign → campaignId 字段；Product/比例/locale → providerOptions
 *   （schema free-form record，随 inputSnapshot 落库可追溯，无生产编排语义）
 * - 最近任务（前 5 条）/ 最近战役（前 4 条）/ 爆款样片带（HotReferenceVideoCard 复用，
 *   MEMBER 接口失败时整块隐藏不阻塞 Command Bar）
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { HotReferenceVideoCard } from "@/components/growth/hot-reference-video-card";
import {
  contentFactoryFetch,
  formatDateTime,
  type Product,
} from "@/components/content-factory/client";
import {
  GENERATION_JOB_TYPES,
  GENERATION_JOB_TYPE_LABELS,
  GENERATION_STATUS_META,
  humanizeGenerationJobError,
  makeGenerationIdempotencyKey,
  useGenerationJobs,
  type GenerationJobRow,
  type GenerationJobTypeOption,
} from "@/hooks/use-generation-jobs";
import type { HotReferenceListItem } from "@/lib/server/growth/hot-reference-service";
import type { Campaign } from "@/generated/prisma-v3/client";

/** 六任务预设 chips（Prompt 9 10-1）：点击填充意图模板并联动 jobType/比例/locale */
interface TaskPreset {
  id: string;
  label: string;
  jobType: GenerationJobTypeOption;
  aspect: string;
  locale: string;
  intent: string;
}

const TASK_PRESETS: TaskPreset[] = [
  {
    id: "product-launch",
    label: "商品上新",
    jobType: "video",
    aspect: "9:16",
    locale: "zh",
    intent: "围绕商品生成一条 9:16 上新短视频，突出核心卖点与使用场景，结尾引导下单",
  },
  {
    id: "ad-test",
    label: "广告测试",
    jobType: "image",
    aspect: "1:1",
    locale: "zh",
    intent: "为商品生成多角度广告测试图，用于投放 A/B 对比",
  },
  {
    id: "viral-adapt",
    label: "爆款改编",
    jobType: "video",
    aspect: "9:16",
    locale: "zh",
    intent: "参考爆款参考库的钩子-冲突-反转结构，改编一条同结构短视频，仅取结构不复刻人物品牌",
  },
  {
    id: "founder-ip",
    label: "创始人IP",
    jobType: "voice",
    aspect: "9:16",
    locale: "zh",
    intent: "以第一人称口吻生成创始人 IP 口播音频，主题围绕行业洞察与品牌故事",
  },
  {
    id: "overseas-lead",
    label: "海外获客",
    jobType: "video",
    aspect: "9:16",
    locale: "en",
    intent: "生成一条面向海外买家的英文获客短视频，包含明确 CTA 与询盘引导",
  },
  {
    id: "event-buzz",
    label: "活动传播",
    jobType: "cover",
    aspect: "16:9",
    locale: "zh",
    intent: "为活动生成一张传播主视觉封面，突出活动主题与时间地点",
  },
];

const ASPECT_OPTIONS = [
  { value: "9:16", label: "9:16 竖版" },
  { value: "1:1", label: "1:1 方形" },
  { value: "16:9", label: "16:9 横版" },
] as const;

const LOCALE_OPTIONS = [
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
] as const;

const NONE = "none";

/** 9 态 Campaign 状态展示文案（与 campaign-service CAMPAIGN_STATUSES 对齐） */
const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草案",
  PLANNED: "已计划",
  IN_PRODUCTION: "生产中",
  REVIEW: "审核中",
  READY_TO_PUBLISH: "待发布",
  PUBLISHED: "已发布",
  MEASURING: "衡量中",
  REVIEWED: "已复盘",
  ARCHIVED: "已归档",
};

export default function FactoryHomeClient() {
  const { jobs, loading: jobsLoading, enqueue } = useGenerationJobs();

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [hotReferences, setHotReferences] = useState<HotReferenceListItem[]>([]);

  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [jobType, setJobType] = useState<GenerationJobTypeOption>("video");
  const [intentText, setIntentText] = useState("");
  const [campaignId, setCampaignId] = useState(NONE);
  const [productId, setProductId] = useState(NONE);
  const [aspect, setAspect] = useState("9:16");
  const [locale, setLocale] = useState("zh");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastEnqueued, setLastEnqueued] = useState<{ id: string; replay: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void contentFactoryFetch<{ campaigns: Campaign[] }>("/api/growth/campaigns")
      .then((d) => {
        if (!cancelled) setCampaigns(d.campaigns);
      })
      .catch(() => undefined);
    void contentFactoryFetch<Product[]>("/api/content-factory/products")
      .then((rows) => {
        if (!cancelled) setProducts(rows);
      })
      .catch(() => undefined);
    void contentFactoryFetch<{ items: HotReferenceListItem[] }>(
      "/api/growth/factory/library?pageSize=8&sort=trendScore",
    )
      .then((d) => {
        if (!cancelled) setHotReferences(d.items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const recentJobs = useMemo(() => jobs.slice(0, 5), [jobs]);
  const recentCampaigns = useMemo(() => campaigns.slice(0, 4), [campaigns]);

  const applyPreset = useCallback((preset: TaskPreset) => {
    setActivePresetId(preset.id);
    setJobType(preset.jobType);
    setAspect(preset.aspect);
    setLocale(preset.locale);
    setIntentText((prev) => (prev.trim() ? prev : preset.intent));
  }, []);

  const handleSubmit = useCallback(async () => {
    const intent = intentText.trim();
    if (!intent || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    setLastEnqueued(null);
    try {
      const providerOptions: Record<string, unknown> = { aspect, locale };
      if (productId !== NONE) providerOptions.productId = productId;
      const { job, idempotentReplay } = await enqueue({
        jobType,
        prompt: intent,
        ...(campaignId !== NONE ? { campaignId } : {}),
        providerOptions,
        idempotencyKey: makeGenerationIdempotencyKey("factory-home"),
      });
      setLastEnqueued({ id: job.id, replay: idempotentReplay });
      setIntentText("");
    } catch (err) {
      setSubmitError(
        humanizeGenerationJobError(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setSubmitting(false);
    }
  }, [aspect, campaignId, enqueue, intentText, jobType, locale, productId, submitting]);

  const jobTypeLabel = (value: string) =>
    GENERATION_JOB_TYPE_LABELS[value as GenerationJobTypeOption] ?? value;

  const outputCount = (job: GenerationJobRow) =>
    Array.isArray(job.outputAssetIds) ? job.outputAssetIds.length : 0;

  const promptOf = (job: GenerationJobRow): string | null => {
    const snapshot: unknown = job.inputSnapshot;
    if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
      const prompt = (snapshot as Record<string, unknown>).prompt;
      return typeof prompt === "string" && prompt.length > 0 ? prompt : null;
    }
    return null;
  };

  const selectedCampaignName =
    campaignId === NONE ? null : (campaigns.find((c) => c.id === campaignId)?.name ?? null);
  const selectedProductName =
    productId === NONE ? null : (products.find((p) => p.id === productId)?.name ?? null);
  const aspectLabel = ASPECT_OPTIONS.find((option) => option.value === aspect)?.label ?? aspect;
  const localeLabel = LOCALE_OPTIONS.find((option) => option.value === locale)?.label ?? locale;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 md:px-6 md:py-10">
      {/* Hero 任务式标题 */}
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">今天要产出什么内容？</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          描述意图、选择上下文，一键创建服务端生成任务；进度与产物在下方「最近任务」自动更新。
        </p>
      </header>

      {/* 六任务预设 chips */}
      <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="任务预设">
        {TASK_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => applyPreset(preset)}
            className={cn(
              "rounded-full border border-border px-3.5 py-1.5 text-sm text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground",
              activePresetId === preset.id && "border-foreground bg-secondary text-foreground",
            )}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Command Bar */}
      <section
        aria-label="任务发起"
        className="mt-4 rounded-lg border border-border bg-card p-4 shadow-sm"
      >
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="任务类型">
          {GENERATION_JOB_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setJobType(type)}
              className={cn(
                "rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground",
                jobType === type && "border-foreground bg-secondary text-foreground",
              )}
            >
              {GENERATION_JOB_TYPE_LABELS[type]}
            </button>
          ))}
        </div>

        <Textarea
          value={intentText}
          onChange={(e) => setIntentText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void handleSubmit();
          }}
          placeholder="描述本次生成意图，例如：为无绳跳绳生成一条 30 秒竖版上新短视频，突出居家燃脂场景…"
          rows={3}
          className="mt-3 resize-none border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0"
        />

        <div className="mt-3 flex flex-wrap items-end gap-3 border-t border-border pt-3">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">任务类型</Label>
            <Select value={jobType} onValueChange={(v) => setJobType(v as GenerationJobTypeOption)}>
              <SelectTrigger aria-label="选择任务类型" className="h-8 w-[120px] text-xs">
                <SelectValue>{GENERATION_JOB_TYPE_LABELS[jobType]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {GENERATION_JOB_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {GENERATION_JOB_TYPE_LABELS[type]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Campaign</Label>
            <Select value={campaignId} onValueChange={(v) => setCampaignId(v ?? NONE)}>
              <SelectTrigger aria-label="选择 Campaign" className="h-8 w-[150px] text-xs">
                <SelectValue>{selectedCampaignName ?? "不关联"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>不关联</SelectItem>
                {campaigns.map((campaign) => (
                  <SelectItem key={campaign.id} value={campaign.id}>
                    {campaign.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">选择产品</Label>
            <Select value={productId} onValueChange={(v) => setProductId(v ?? NONE)}>
              <SelectTrigger aria-label="选择产品" className="h-8 w-[150px] text-xs">
                <SelectValue>{selectedProductName ?? "不指定"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>不指定</SelectItem>
                {products.map((product) => (
                  <SelectItem key={product.id} value={product.id}>
                    {product.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">比例</Label>
            <Select value={aspect} onValueChange={(v) => setAspect(v ?? "9:16")}>
              <SelectTrigger aria-label="选择比例" className="h-8 w-[110px] text-xs">
                <SelectValue>{aspectLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {ASPECT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">语言</Label>
            <Select value={locale} onValueChange={(v) => setLocale(v ?? "zh")}>
              <SelectTrigger aria-label="选择语言" className="h-8 w-[100px] text-xs">
                <SelectValue>{localeLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {LOCALE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            type="button"
            variant="brand"
            disabled={submitting || intentText.trim().length === 0}
            onClick={() => void handleSubmit()}
            className="ml-auto"
          >
            {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
            发起生成
          </Button>
        </div>

        <p className="mt-2 text-xs text-muted-foreground">
          发起即创建服务端任务；比例/语言/产品作为生成选项随任务快照落库。
        </p>
      </section>

      {/* 提交反馈 */}
      {submitError && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {submitError}
        </p>
      )}
      {lastEnqueued && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {lastEnqueued.replay
            ? `幂等重放：任务 ${lastEnqueued.id.slice(-8)} 已存在，未重复创建。`
            : `任务已入队：${lastEnqueued.id.slice(-8)}，可在下方「最近任务」或生成队列查看进度。`}
        </p>
      )}

      {/* 最近任务 */}
      <section aria-label="最近任务" className="mt-10">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">最近任务</h2>
          <Link
            href="/growth/generation-jobs"
            className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            生成队列 <ArrowRight className="size-3" />
          </Link>
        </div>
        {jobsLoading && recentJobs.length === 0 ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> 加载中…
          </p>
        ) : recentJobs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">还没有生成任务，从上方发起第一个。</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {recentJobs.map((job) => {
              const meta = GENERATION_STATUS_META[job.status];
              return (
                <li
                  key={job.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm"
                >
                  <Badge
                    variant="outline"
                    className={cn("text-[11px]", meta?.className)}
                  >
                    {meta?.label ?? job.status}
                  </Badge>
                  <span className="font-medium">{jobTypeLabel(job.jobType)}</span>
                  <span className="truncate text-muted-foreground" title={promptOf(job) ?? undefined}>
                    {promptOf(job) ?? (job.scriptId ? `脚本 ${job.scriptId}` : "—")}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {formatDateTime(job.createdAt)}
                    {job.status === "SUCCEEDED" ? ` · 产物 ${outputCount(job)}` : ""}
                    {job.status === "FAILED" && job.errorMessage ? " · 失败" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 最近战役 */}
      {recentCampaigns.length > 0 && (
        <section aria-label="最近战役" className="mt-8">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">最近战役</h2>
            <Link
              href="/growth/campaigns"
              className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              战役工作台 <ArrowRight className="size-3" />
            </Link>
          </div>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {recentCampaigns.map((campaign) => (
              <li key={campaign.id} className="rounded-lg border border-border bg-card p-3.5">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium" title={campaign.name}>
                    {campaign.name}
                  </span>
                  <Badge variant="outline" className="ml-auto shrink-0 text-[11px]">
                    {CAMPAIGN_STATUS_LABELS[campaign.status] ?? campaign.status}
                  </Badge>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {formatDateTime(campaign.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 爆款样片带（悬浮播放，失败容忍隐藏） */}
      {hotReferences.length > 0 && (
        <section aria-label="爆款参考" className="mt-8">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">爆款参考</h2>
            <Link
              href="/growth/library"
              className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              爆款参考库 <ArrowRight className="size-3" />
            </Link>
          </div>
          <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
            {hotReferences.map((item) => (
              <div key={item.id} className="w-36 shrink-0">
                <HotReferenceVideoCard item={item} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
