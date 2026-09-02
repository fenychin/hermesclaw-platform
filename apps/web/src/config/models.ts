/**
 * 模型配置 —— 可选模型列表与默认模型（单一数据源）
 *
 * 供 CommandBox ModelSelectorInline、useModelPreference Hook
 * 以及 /api/chat 策略路由统一引用。
 *
 * 字段约定：
 * - id: 业务唯一 ID（用于持久化偏好）
 * - provider: 服务提供方（按图1 顺序：Anthropic / Google / OpenAI / Z.AI / DeepSeek / Minimax）
 * - version: 用户可见的版本名（图1 显示原样，如 "Sonnet 5"、"Gemini 3.1 Pro"）
 * - feature: 业务语义描述（§14.2：禁止技术术语直露给用户）
 * - color: 标识点（按 provider 配色，参考图1）
 * - modelId: 传给 /api/chat 的实际模型名
 * - apiModelId: 真实上游 API 模型名（产品展示名 → 厂商 API 实际名）。
 *   与 chat-handler.resolveClientModelId 的映射语义一致（如 deepseek-v4-flash → deepseek-v4-flash-vision-exp、
 *   minimax-m3 → MiniMax-M3、kimi-k3 → kimi-k3），供设置页/对话框以同一口径展示，杜绝两套命名漂移
 * - available: 是否对当前工作区开放（false = 需付费 / 尚未解锁）
 * - badge: 可选徽章（NEW = 新上线 / 锁 = 需付费）
 * - tier: 成本档（用户可见，low 快速任务 / mid 日常 / high 复杂推理）
 */

export type ModelProvider =
  | "anthropic"
  | "google"
  | "openai"
  | "zai"
  | "moonshot"
  | "deepseek"
  | "minimax";

export type ModelTier = "low" | "mid" | "high";

export type ModelBadge = "new" | "locked" | null;

export interface SelectableModel {
  id: string;
  provider: ModelProvider;
  label: string;
  version: string;
  feature: string;
  color: string;
  modelId: string;
  /** 真实上游 API 模型名（产品名映射后；与 chat-handler.resolveClientModelId 语义一致） */
  apiModelId: string;
  available: boolean;
  tier: ModelTier;
  badge: ModelBadge;
}

export const SELECTABLE_MODELS: SelectableModel[] = [
  // ===== Anthropic =====
  {
    id: "claude-fable-5",
    provider: "anthropic",
    label: "Claude",
    version: "Fable 5",
    feature: "高质量创作与复杂推理",
    color: "bg-warning",
    modelId: "claude-fable-5",
    apiModelId: "claude-fable-5",
    available: false,
    tier: "high",
    badge: "locked",
  },
  {
    id: "claude-sonnet-5",
    provider: "anthropic",
    label: "Claude",
    version: "Sonnet 5",
    feature: "日常编程、智能体与专业工作",
    color: "bg-warning",
    modelId: "claude-sonnet-5",
    apiModelId: "claude-sonnet-5",
    available: false,
    tier: "mid",
    badge: "locked",
  },
  // ===== Google =====
  {
    id: "gemini-3-1-pro",
    provider: "google",
    label: "Gemini",
    version: "3.1 Pro",
    feature: "跨长文档的变式推理",
    color: "bg-blue-500",
    modelId: "gemini-3.1-pro",
    apiModelId: "gemini-3.1-pro",
    available: false,
    tier: "high",
    badge: "locked",
  },
  {
    id: "gemini-3-5-flash",
    provider: "google",
    label: "Gemini",
    version: "3.5 Flash",
    feature: "快速、并发型的智能体工作",
    color: "bg-blue-500",
    modelId: "gemini-3.5-flash",
    apiModelId: "gemini-3.5-flash",
    available: false,
    tier: "low",
    badge: "locked",
  },

  // ===== OpenAI =====
  {
    id: "gpt-5-6-terra",
    provider: "openai",
    label: "GPT",
    version: "5.6 Terra",
    feature: "严谨编程与多步推理",
    color: "bg-emerald-500",
    modelId: "gpt-5.6-terra",
    apiModelId: "gpt-5.6-terra",
    available: false,
    tier: "mid",
    badge: "locked",
  },
  {
    id: "gpt-5-6-luna",
    provider: "openai",
    label: "GPT",
    version: "5.6 Luna",
    feature: "创意写作与轻量推理",
    color: "bg-emerald-500",
    modelId: "gpt-5.6-luna",
    apiModelId: "gpt-5.6-luna",
    available: false,
    tier: "low",
    badge: "locked",
  },

  // ===== Z.AI =====
  {
    id: "glm-5-3",
    provider: "zai",
    label: "GLM",
    version: "5.3",
    feature: "低预算长时智能体任务（1M 上下文）",
    color: "bg-purple-500",
    modelId: "glm-5.3",
    apiModelId: "glm-5.3",
    available: true,
    tier: "low",
    badge: "new",
  },
  {
    id: "glm-5-3-flash",
    provider: "zai",
    label: "GLM",
    version: "5.3 Flash",
    feature: "多模态快速推理（1M 上下文）",
    color: "bg-purple-500",
    modelId: "glm-5.3-flash",
    apiModelId: "glm-5.3-flash",
    available: true,
    tier: "low",
    badge: "new",
  },

  // ===== Moonshot =====
  {
    id: "kimi-k3",
    provider: "moonshot",
    label: "Kimi",
    version: "K3",
    feature: "长上下文理解与深度推理（1M 上下文）",
    color: "bg-cyan-500",
    modelId: "kimi-k3",
    apiModelId: "kimi-k3",
    available: true,
    tier: "mid",
    badge: "new",
  },

  // ===== DeepSeek =====
  {
    id: "deepseek-v4-pro",
    provider: "deepseek",
    label: "DeepSeek",
    version: "V4 Pro",
    feature: "高性价比的复杂任务（1M 上下文）",
    color: "bg-success",
    modelId: "deepseek-v4-pro",
    apiModelId: "deepseek-v4-pro",
    available: true,
    tier: "high",
    badge: null,
  },
  {
    id: "deepseek-v4-flash",
    provider: "deepseek",
    label: "DeepSeek",
    version: "V4 Flash Vision",
    feature: "多模态快速任务（1M 上下文）",
    color: "bg-success",
    modelId: "deepseek-v4-flash",
    apiModelId: "deepseek-v4-flash-vision-exp",
    available: true,
    tier: "low",
    badge: null,
  },

  // ===== Minimax（自研底座）=====
  {
    id: "minimax-m3",
    provider: "minimax",
    label: "Minimax",
    version: "M3",
    feature: "多模态底座模型，支持图片/视频理解（动态浏览器场景自动启用，1M 上下文）",
    color: "bg-foreground",
    modelId: "minimax-m3",
    apiModelId: "MiniMax-M3",
    available: true,
    tier: "mid",
    badge: null,
  },
];

/** 默认选中的模型 —— 2026-08-27 对话最佳组合：deepseek-v4-flash-vision-exp（多模态 + 1M 上下文） */
export const DEFAULT_MODEL_ID = "deepseek-v4-flash";

/**
 * HTML 报告生成（render-html）专用模型 —— 固定使用 deepseek-v4-flash（apiModelId 经
 * toDeepSeekApiModel 自动映射到官方正式版 deepseek-v4-flash-vision-exp）。
 *
 * 历史（2026-08-31 → 2026-09-02 切换）：
 * - 2026-08-31 曾因 DeepSeek reasoning_content 抢占 max_tokens 导致 finish_reason=length
 *   截断（"只出一个页面、其余 4 个为空"）而切到 glm-5-3-flash。
 * - 但实测 GLM-5.3-FLASH 为「强制思考」模型（智谱官方文档：thinking.type 默认 enabled，
 *   且 GLM-5.3/GLM-5.3-FLASH 传 disabled 直接报错、不可关闭），render-html 的长 JSON
 *   输出前必先消耗大量 reasoning tokens，延迟显著且思考内容被完全丢弃。
 * - 当初的截断前提已变化：render-html 调用预算已提升至 maxTokens 16384，且
 *   callDeepSeekJson 已有空 content / finish_reason=length 防护（2026-08-30），
 *   截断风险可控，故切回 DeepSeek 正式版以换取生成速度。
 * 回退链注意：stage="html" 的跨 Provider 回退仍排除推理模型（REASONING_PROVIDERS），
 * 该排除仅作用于回退候选，不影响本常量作为主调用（callLlmJson 严格路由直接分发）。
 */
export const RENDER_HTML_MODEL_ID = "deepseek-v4-flash";
