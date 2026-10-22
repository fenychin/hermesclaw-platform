/**
 * 营销工作室（Studio）前端 API 封装层
 *
 * - 复用 contentFactoryFetch（x-workspace-id 头 + json.data 解包）
 * - 类型与后端 studio-run-service 契约对齐（StudioRunResult / StudioGenerateResult）
 * - R1：前端零编排，仅调 API；R4：整体审批在「生成」键（服务端），发布走 PUBLISH_REVIEW 异人审批
 */
import { contentFactoryFetch } from "@/components/content-factory/client";

/** 复刻上下文回显（「调整重现」闭环：结果面板带上下文重开复刻弹窗） */
export interface StudioTemplateRunContext {
  mode: "template";
  templateId: string;
  productId: string;
  avatarAssetId?: string;
  description?: string;
}

/** 与后端 studio-run-service.StudioRunResult 对齐 */
export interface StudioRunResult {
  campaignId: string;
  campaignStatus: string;
  briefId: string;
  briefAngle: string;
  scriptId: string;
  scriptStatus: string;
  shotCount: number;
  generatable: boolean;
  blockers: Array<{ code: string; message: string; details?: unknown }>;
  alternativeBriefs: Array<{ id: string; briefNo: number; creativeAngle: string; hook: string }>;
  runContext?: StudioTemplateRunContext;
  /** 直生成任务清单（prompt 模式）：统一结果对话框按 jobIds 轮询 */
  jobs?: Array<{ id: string; status: string }>;
  /** 媒介形态（生成前成本预估选单价用） */
  jobType?: "image" | "video";
}

/** 与后端 studio-run-service.StudioGenerateResult 对齐 */
export interface StudioGenerateResult {
  scriptId: string;
  jobType: string;
  jobs: Array<{ id: string; shotId: string; status: string; idempotencyKey: string }>;
}

/** 与后端 studioRunCreateSchema（z.discriminatedUnion("mode", ...)）对齐 */
export type StudioAspectRatio = "9:16" | "1:1" | "16:9" | "3:4" | "4:3";

export interface StudioTemplateRunInput {
  mode: "template";
  templateId: string;
  productId: string;
  avatarAssetId?: string;
  description?: string;
  aspectRatio?: StudioAspectRatio;
  /** 出图模型（Command Bar 模型选择器）：须在 lib/studio-models 目录内 */
  modelId?: string;
  /** 每镜头出图数量（1-4） */
  imageCount?: number;
  /** 分辨率质量档（1K/2K/4K） */
  resolution?: "1K" | "2K" | "4K";
  /** 风格（素材库 styles 目录名） */
  styleName?: string;
  /** 单条成片时长（秒，5-60） */
  durationSec?: number;
}

/** Command Bar「开始」直生成：prompt + 模型/风格/分辨率/数量，直接出图/出视频 */
export interface StudioPromptRunInput {
  mode: "prompt";
  description: string;
  /** image=图像 tab / video=视频 tab */
  jobType: "image" | "video";
  modelId?: string;
  imageCount?: number;
  resolution?: "1K" | "2K" | "4K";
  styleName?: string;
  durationSec?: number;
  aspectRatio?: StudioAspectRatio;
}

/** 图3：粘贴病毒式广告（标题可选 / 内容必需 ≤2000 / 口播稿可选 ≤5000） */
export interface StudioViralRunInput {
  mode: "viral";
  productId: string;
  viralAd: {
    title?: string;
    summary: string;
    transcript?: string;
  };
  description?: string;
  aspectRatio?: StudioAspectRatio;
  /** 视频模型（Command Bar 视频模型选择器）：须在 lib/studio-models 视频目录内 */
  modelId?: string;
}

/** 图4：产品链接一键视频（链接先按 productUrl 匹配既有产品，未命中自动创建轻量产品） */
export interface StudioProductLinkRunInput {
  mode: "product_link";
  productUrl: string;
  description?: string;
  aspectRatio?: StudioAspectRatio;
  /** 视频模型（Command Bar 视频模型选择器）：须在 lib/studio-models 视频目录内 */
  modelId?: string;
}

export type StudioRunCreateInput =
  | StudioTemplateRunInput
  | StudioViralRunInput
  | StudioProductLinkRunInput
  | StudioPromptRunInput;

/** 创建营销工作室 Run（三模式统一入口）：template 复刻 / viral 病毒改编 / product_link 链接视频；服务端自动编排 Campaign → Brief 选优 → Script → 分镜填充 → 镜头自动批准 */
export async function createStudioRun(input: StudioRunCreateInput): Promise<StudioRunResult> {
  const data = await contentFactoryFetch<{ run: StudioRunResult }>("/api/growth/studio/runs", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.run;
}

/** 「生成」键：脚本整体审批（R4）+ 全镜头（× N 变体）入队（幂等键 studio:{scriptId}:{shotId}[:vN]） */
export async function studioGenerate(
  scriptId: string,
  options?: { modelId?: string; imageCount?: number; resolution?: string; styleName?: string; durationSec?: number; aspectRatio?: StudioAspectRatio },
): Promise<StudioGenerateResult> {
  const data = await contentFactoryFetch<{ result: StudioGenerateResult }>(
    `/api/growth/studio/runs/${encodeURIComponent(scriptId)}/generate`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(options?.modelId ? { modelId: options.modelId } : {}),
        ...(options?.imageCount ? { imageCount: options.imageCount } : {}),
        ...(options?.resolution ? { resolution: options.resolution } : {}),
        ...(options?.styleName ? { styleName: options.styleName } : {}),
        ...(options?.durationSec ? { durationSec: options.durationSec } : {}),
        ...(options?.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
      }),
    },
  );
  return data.result;
}

/** 「采纳」键：战役 IN_PRODUCTION → REVIEW（内容定稿送审，严格线性状态机唯一前进路径） */
export async function adoptCampaign(campaignId: string): Promise<{ id: string; status: string }> {
  const data = await contentFactoryFetch<{ campaign: { id: string; status: string } }>(
    `/api/growth/campaigns/${encodeURIComponent(campaignId)}/transition`,
    { method: "POST", body: JSON.stringify({ toStatus: "REVIEW" }) },
  );
  return data.campaign;
}

/** 模板类别 → 命令栏 tab / 展示标签（与后端 CATEGORY_JOB_TYPE 派生口径一致） */
export const TEMPLATE_CATEGORY_META: Record<
  string,
  { label: string; tab: "image" | "video" }
> = {
  product_shot: { label: "产品拍摄", tab: "image" },
  ad_image: { label: "广告图", tab: "image" },
  ugc_video: { label: "UGC 视频", tab: "video" },
  founder_ip: { label: "数字人IP", tab: "video" },
};

export const TEMPLATE_CATEGORIES = Object.keys(TEMPLATE_CATEGORY_META);

export function categoryLabel(category: string): string {
  return TEMPLATE_CATEGORY_META[category]?.label ?? category;
}

export function categoryTab(category: string): "image" | "video" {
  return TEMPLATE_CATEGORY_META[category]?.tab ?? "video";
}

/**
 * 模板 → 命令栏 tab 精准配对：以 outputContract.deliverables 的媒介形态为准
 * （声明 video_* 交付物 → 视频 tab；声明 image_* → 图像 tab），
 * 交付物缺失/非法时回退 category 映射。
 * 背景：category 是营销内容类型语义（如 product_shot 的「产品展示短视频」实为视频交付），
 * 不能直接等同于媒介形态。
 */
export function templateTab(input: {
  category: string;
  outputContract?: unknown;
}): "image" | "video" {
  const contract =
    input.outputContract && typeof input.outputContract === "object"
      ? (input.outputContract as Record<string, unknown>)
      : null;
  const deliverables = Array.isArray(contract?.deliverables)
    ? contract.deliverables.filter((d): d is string => typeof d === "string")
    : [];
  if (deliverables.length > 0) {
    if (deliverables.some((d) => d.startsWith("video"))) return "video";
    if (deliverables.some((d) => d.startsWith("image"))) return "image";
  }
  return categoryTab(input.category);
}
