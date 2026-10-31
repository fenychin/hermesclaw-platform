/**
 * 营销工作室 · 图像模型目录与积分制（共享常量，前后端同源）
 *
 * 积分制规则：以各模型官方指导价（USD / 张，标准档）为基准，
 * 1 积分 = $0.01，creditsPerImage = round(officialPriceUsd × 100)。
 * 官方调价时只需更新本表 officialPriceUsd，积分自动重算。
 * 预计积分 = creditsPerImage × 数量 ×（分镜数，由生成编排按脚本决定）。
 */

export interface StudioImageModel {
  id: string;
  name: string;
  vendor: string;
  /** 官方指导价（USD / 张，标准档）——积分制唯一基准 */
  officialPriceUsd: number;
  /** 派生积分（积分/张）= round(officialPriceUsd × 100) */
  creditsPerImage: number;
  /** 定位说明（选择面板副行） */
  description: string;
}

const toCredits = (usd: number): number => Math.round(usd * 100);

function defineModel(
  id: string,
  name: string,
  vendor: string,
  officialPriceUsd: number,
  description: string,
): StudioImageModel {
  return { id, name, vendor, officialPriceUsd, creditsPerImage: toCredits(officialPriceUsd), description };
}

/** 图像模型目录（顺序即选择面板展示序，首个为默认模型） */
export const STUDIO_IMAGE_MODELS: StudioImageModel[] = [
  defineModel(
    "gpt-image-2-5-sunburst",
    "GPT Image 2.5 Sunburst",
    "OpenAI",
    0.19,
    "旗舰画质 · 复杂构图与文字渲染最强",
  ),
  defineModel(
    "gpt-image-2-5-flare",
    "GPT Image 2.5 Flare",
    "OpenAI",
    0.11,
    "高速中档 · 质量与速度均衡",
  ),
  defineModel("gpt-image-2", "GPT Image 2", "OpenAI", 0.05, "轻量主力 · 日常产品图"),
  defineModel(
    "nano-banana-pro",
    "Nano Banana Pro",
    "Google",
    0.14,
    "角色一致性 · 人像与品牌形象首选",
  ),
  defineModel("nano-banana-2", "Nano Banana 2", "Google", 0.04, "均衡多面手 · 种草图主力"),
  defineModel("nano-banana-2-lite", "Nano Banana 2 Lite", "Google", 0.02, "极速草稿 · 批量初筛"),
  defineModel(
    "seedream-5-0-pro",
    "Seedream 5.0 Pro",
    "ByteDance",
    0.06,
    "中文语境优化 · 电商详情页适配",
  ),
  defineModel("seedream-5-0-lite", "Seedream 5.0 Lite", "ByteDance", 0.03, "经济实惠 · 高频投放图"),
];

export const DEFAULT_STUDIO_IMAGE_MODEL_ID = STUDIO_IMAGE_MODELS[0]?.id ?? "gpt-image-2-5-sunburst";

const MODEL_ID_SET = new Set(STUDIO_IMAGE_MODELS.map((m) => m.id));

/** 后端校验用：modelId 是否在目录内（未知名一律拒绝，防止自由字符串） */
export function isStudioImageModelId(modelId: string): boolean {
  return MODEL_ID_SET.has(modelId);
}

export function findStudioImageModel(modelId: string): StudioImageModel | undefined {
  return STUDIO_IMAGE_MODELS.find((m) => m.id === modelId);
}

/** 预计积分 = 单张积分 × 数量（每镜头；总分镜数由脚本决定，此处按「每镜头」口径展示） */
export function estimateCredits(modelId: string, count: number): number {
  const model = findStudioImageModel(modelId);
  const per = model?.creditsPerImage ?? 0;
  return per * Math.max(1, Math.min(4, count));
}

/** 生成数量可选档（1-4 张 / 镜头） */
export const STUDIO_IMAGE_COUNT_OPTIONS = [1, 2, 3, 4] as const;

/** 分辨率质量档（1K/2K/4K） */
export const STUDIO_RESOLUTIONS = ["1K", "2K", "4K"] as const;
export type StudioResolution = (typeof STUDIO_RESOLUTIONS)[number];

/* ────────────────────────── 视频模型目录 ────────────────────────── */

/** 视频模型（积分规则与图像一致：1 积分 = $0.01，官方指导价 USD / 条 · 5 秒 1080p 标准档） */
export interface StudioVideoModel {
  id: string;
  name: string;
  vendor: string;
  officialPriceUsd: number;
  creditsPerVideo: number;
  description: string;
}

const toVideoCredits = (usd: number): number => Math.round(usd * 100);

function defineVideoModel(
  id: string,
  name: string,
  vendor: string,
  officialPriceUsd: number,
  description: string,
): StudioVideoModel {
  return {
    id,
    name,
    vendor,
    officialPriceUsd,
    creditsPerVideo: toVideoCredits(officialPriceUsd),
    description,
  };
}

/** 视频模型目录（顺序即选择面板展示序，首个为默认模型） */
export const STUDIO_VIDEO_MODELS: StudioVideoModel[] = [
  defineVideoModel(
    "seedance-2-5",
    "Seedance 2.5",
    "ByteDance",
    0.6,
    "旗舰成片 · 多镜头叙事与运镜最强",
  ),
  defineVideoModel(
    "seedance-2-5-edit",
    "Seedance 2.5 Edit",
    "ByteDance",
    0.35,
    "成片精修 · 局部重绘与改写",
  ),
  defineVideoModel(
    "seedance-2-0",
    "Seedance 2.0",
    "ByteDance",
    0.22,
    "均衡主力 · 日常短视频投放",
  ),
  defineVideoModel(
    "seedance-2-0-fast",
    "Seedance 2.0 Fast",
    "ByteDance",
    0.12,
    "极速草稿 · 快速验证脚本",
  ),
  defineVideoModel("minimax-h3", "MiniMax H3", "MiniMax", 0.28, "人物表演 · 口播与情绪表达"),
  defineVideoModel(
    "minimax-h3-max",
    "MiniMax H3 Max",
    "MiniMax",
    0.48,
    "表演增强 · 高保真动作与神态",
  ),
  defineVideoModel(
    "gemini-omni-flash-1-1",
    "Gemini Omni Flash 1.1",
    "Google",
    0.18,
    "轻量多模态 · 快速成片初稿",
  ),
];

export const DEFAULT_STUDIO_VIDEO_MODEL_ID = STUDIO_VIDEO_MODELS[0]?.id ?? "seedance-2-5";

const VIDEO_MODEL_ID_SET = new Set(STUDIO_VIDEO_MODELS.map((m) => m.id));

/** 后端校验用：videoModelId 是否在视频目录内 */
export function isStudioVideoModelId(modelId: string): boolean {
  return VIDEO_MODEL_ID_SET.has(modelId);
}

export function findStudioVideoModel(modelId: string): StudioVideoModel | undefined {
  return STUDIO_VIDEO_MODELS.find((m) => m.id === modelId);
}

/** 图像或视频目录内的合法模型（run-create / generate 校验用） */
export function isKnownStudioModelId(modelId: string): boolean {
  return MODEL_ID_SET.has(modelId) || VIDEO_MODEL_ID_SET.has(modelId);
}

/** 视频时长档（秒，单条成片；滑杆连续可调 5-30s，此为常用档位提示） */
export const STUDIO_VIDEO_DURATION_OPTIONS = [5, 10, 15, 30] as const;

/** 预计积分（视频）= 单条积分 × 条数 */
export function estimateVideoCredits(modelId: string, count: number): number {
  const model = findStudioVideoModel(modelId);
  return (model?.creditsPerVideo ?? 0) * Math.max(1, count);
}
