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
    available: false,
    tier: "low",
    badge: "locked",
  },

  // ===== Z.AI =====
  {
    id: "glm-5-2",
    provider: "zai",
    label: "GLM",
    version: "5.2",
    feature: "低预算下的长时智能体编程",
    color: "bg-purple-500",
    modelId: "glm-5.2",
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
    feature: "长上下文理解与深度推理",
    color: "bg-cyan-500",
    modelId: "kimi-k3",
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
    feature: "高性价比的复杂任务",
    color: "bg-success",
    modelId: "deepseek-v4-pro",
    available: true,
    tier: "high",
    badge: null,
  },
  {
    id: "deepseek-v4-flash",
    provider: "deepseek",
    label: "DeepSeek",
    version: "V4 Flash",
    feature: "高性价比的快速任务",
    color: "bg-success",
    modelId: "deepseek-v4-flash",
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
    feature: "多模态底座模型，支持图片/视频理解（动态浏览器场景自动启用）",
    color: "bg-foreground",
    modelId: "minimax-m3",
    available: true,
    tier: "mid",
    badge: null,
  },
];

/** 默认选中的模型 —— MiniMax 优先（用户首选，2026-07-23） */
export const DEFAULT_MODEL_ID = "minimax-m3";