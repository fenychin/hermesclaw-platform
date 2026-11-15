/**
 * LLM Provider 共享工具层
 *
 * 提取项目中多处重复的 Provider 选择逻辑、DeepSeek/Anthropic 调用模板，
 * 供 WorkflowGenerator、Harness 评估、Spec 生成等模块复用。
 *
 * ⚠️ 仅在服务端调用，切勿在客户端引入（包含 API Key）。
 */
import { randomUUID } from "crypto"
import anthropic from "../anthropic"
import { parseJsonLoose } from "./harness-llm"
import type { ModelProvider } from "../../types/chat"
import { storeReceipt } from "@/lib/server/receipt-store"
import { recordModelUsage } from "./model-usage"
import { getLlmUsageContext } from "./llm-usage-context"
import { SELECTABLE_MODELS } from "@/config/models"
import { logger } from "@/lib/logger"

// ---- LLM Token 使用统计（Phase 2.5.3）----

interface LlmUsageStats {
  totalCalls: number
  totalInputTokens: number
  totalOutputTokens: number
  totalTokens: number
  callsByProvider: Record<string, number>
  callsByModel: Record<string, number>
}

let llmUsageStats: LlmUsageStats = {
  totalCalls: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalTokens: 0,
  callsByProvider: {},
  callsByModel: {},
}

/**
 * 记录 LLM 调用的 token 使用情况
 *
 * 双轨持久化：
 * 1. 内存统计（getLlmUsageStats，测试/监控用）
 * 2. ModelUsageRecord 表（经 AsyncLocalStorage 上下文归属工作区/用户，
 *    fire-and-forget 不阻塞对话主链路）
 */
export function recordLlmUsage(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  latencyMs?: number,
): void {
  llmUsageStats.totalCalls++
  llmUsageStats.totalInputTokens += inputTokens
  llmUsageStats.totalOutputTokens += outputTokens
  llmUsageStats.totalTokens += inputTokens + outputTokens
  llmUsageStats.callsByProvider[provider] = (llmUsageStats.callsByProvider[provider] || 0) + 1
  llmUsageStats.callsByModel[model] = (llmUsageStats.callsByModel[model] || 0) + 1

  // 无上下文（评估脚本等内部调用）只记内存，不落库
  const usageContext = getLlmUsageContext()
  if (!usageContext?.workspaceId) return

  recordModelUsage({
    workspaceId: usageContext.workspaceId,
    userId: usageContext.userId,
    provider,
    model,
    inputTokens,
    outputTokens,
    product: usageContext.product,
    source: usageContext.sourceLabel,
    ...(usageContext.campaignId ? { campaignId: usageContext.campaignId } : {}),
    ...(usageContext.bindingId ? { bindingId: usageContext.bindingId } : {}),
    ...(typeof latencyMs === "number" ? { latencyMs } : {}),
  })
}

/**
 * 获取 LLM token 使用统计
 */
export function getLlmUsageStats(): LlmUsageStats {
  return { ...llmUsageStats }
}

/**
 * 重置 LLM token 使用统计（仅用于测试）
 */
export function resetLlmUsageStats(): void {
  llmUsageStats = {
    totalCalls: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    callsByProvider: {},
    callsByModel: {},
  }
}

// ---- 类型 ----

/** LLM Provider 标识（M11.2 #11 扩展 openai/gemini 占位；MiniMax 已接入；zai/moonshot 国内模型新增） */
export type LlmProvider = "anthropic" | "deepseek" | "openai" | "gemini" | "minimax" | "zai" | "moonshot"

// 校验 LlmProvider 必须可被赋值给 ModelProvider (Assignable)
const _assert: LlmProvider extends ModelProvider ? true : never = true
const _assert2: ModelProvider extends LlmProvider ? true : never = true

/** Provider 选择结果 */
export interface LlmProviderSelection {
  provider: LlmProvider
  /** 使用的模型 ID */
  model: string
}

/** Provider 元数据（供 /api/models 路由展示） */
export interface LlmProviderMeta {
  id: LlmProvider
  displayName: string
  available: boolean
  /** 最大上下文窗口（tokens）；占位 Provider 返回 0 */
  maxContextWindow: number
  defaultModel: string
  /** 实施状态：active=已有真实调用，stub=占位（抛出"not yet implemented"） */
  status: "active" | "stub"
}

/** DeepSeek JSON 模式调用参数 */
export interface DeepSeekJsonOptions {
  systemPrompt: string
  userPrompt: string
  /** 模型 ID，默认 DeepSeek-V4-Flash-Vision-Exp */
  model?: string
  /** 最大 token 数，默认 4096 */
  maxTokens?: number
  /** 采样温度，默认 0.4 */
  temperature?: number
  /** 超时毫秒，默认 60_000；深研 plan/render-html 用 V4 Pro 生成内容大，需放宽 */
  timeoutMs?: number
  /** 外部中止信号（callLlmJson 总预算 deadline / 调用方取消） */
  signal?: AbortSignal
}

/** Anthropic 文本调用参数 */
export interface AnthropicTextOptions {
  systemPrompt: string
  userPrompt: string
  /** 模型 ID，默认 claude-sonnet-4-6 */
  model?: string
  /** 最大 token 数，默认 4096 */
  maxTokens?: number
  /** 超时毫秒，默认不限制（SDK 默认 10 分钟）。callLlmJson 回退链接入时必传 */
  timeoutMs?: number
  /** 外部中止信号（总预算 deadline / 调用方取消） */
  signal?: AbortSignal
}

// ---- Provider 选择 ----

export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6"
// 2026-08-27 四家国内 Provider 官方 API 上线新版模型（均为 1M 上下文）：
// - DeepSeek 默认 deepseek-flash（多模态），另配 deepseek-v4-pro
// - Z.AI 默认 glm-5.3-flash（多模态），另配 glm-5.3
// - Moonshot kimi-k3（1M 上下文）
// - MiniMax-M3（多模态，1M 上下文）
// 注意：DeepSeek 端点只接受小写 API ID（deepseek-flash / deepseek-v4-pro）。
//       2026-10-19 官方统一命名为 deepseek-flash（旧名 deepseek-v4-flash-vision-exp
//       成为兼容别名，端点响应 model 字段已固定回 deepseek-flash）。
//       deepseek-chat / deepseek-reasoner 已于 2026-07-24 退役，
//       带大小写或版本后缀的 "DeepSeek-V4-*" 会在端点触发 400 Invalid Model。
export const DEFAULT_DEEPSEEK_MODEL = "deepseek-flash"
// deepseek-v4-pro：高能力长时推理（1M 上下文）
export const DEEPSEEK_PRO_MODEL = "deepseek-v4-pro"

/**
 * 归一化 DeepSeek 上游模型 ID 为官方小写 API ID。
 *
 * DeepSeek 端点自 2026-10-19 起官方统一名为 deepseek-flash（多模态 + 1M 上下文）；
 * deepseek-v4-pro 仍为独立档位。历史别名 deepseek-chat / deepseek-reasoner
 * （2026-07-24 退役）与统一前旧名 deepseek-v4-flash / deepseek-v4-flash-vision-exp
 * 均归一到 deepseek-flash —— 陈旧 DB 默认值与旧客户端请求因此无需清洗即可继续工作。
 *
 * 本函数在所有发起 DeepSeek fetch 的边界作为最后一道兜底，确保即便上游传入
 * 陈旧 DB 默认值（deepseek-chat）或错误大小写名称，也不会把非法 model 发给上游。
 */
export function toDeepSeekApiModel(modelId: string): string {
  const lower = modelId.trim().toLowerCase()
  // 官方统一名幂等透传
  if (lower === "deepseek-flash") {
    return "deepseek-flash"
  }
  // 历史退役别名 + 统一前旧名（deepseek-v4-flash / deepseek-v4-flash-vision-exp）→ deepseek-flash
  if (
    lower === "deepseek-chat" ||
    lower === "deepseek-reasoner" ||
    lower.startsWith("deepseek-v4-flash")
  ) {
    return "deepseek-flash"
  }
  // 其余 deepseek-v4（pro / 版本后缀等）→ pro
  if (lower.startsWith("deepseek-v4")) {
    return "deepseek-v4-pro"
  }
  // 无法识别的模型名保持原样返回，让上游错误信息仍具诊断价值
  return modelId
}
// Z.AI GLM-5.3-Flash：多模态 + 1M 上下文（默认）
export const DEFAULT_ZAI_MODEL = "glm-5.3-flash"
// Z.AI GLM-5.3：标准版（1M 上下文）
export const ZAI_STANDARD_MODEL = "glm-5.3"
// Moonshot Kimi-K3：1M 上下文
// 注意：Moonshot 端点只接受小写 API ID（kimi-k3）；kimi-K3（大写 K3）会返回 404 model not found。
export const DEFAULT_MOONSHOT_MODEL = "kimi-k3"
// MiniMax-M3：多模态模型，支持图片/视频理解。
// 动态浏览器场景下 AI 需要真正"看见"页面截图，必须使用多模态模型。
export const DEFAULT_MINIMAX_MODEL = "MiniMax-M3"

/** DeepSeek Chat API 端点（OpenAI 兼容） */
export const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/v1/chat/completions"

/** MiniMax Chat API 端点（OpenAI 兼容） */
export const MINIMAX_CHAT_URL = "https://api.minimax.chat/v1/chat/completions"

/**
 * 智谱 GLM Chat API 端点（OpenAI 兼容）。
 * 默认通用 API 端点 https://open.bigmodel.cn/api/paas/v4；
 * 若使用 GLM Coding Plan 专属端点（https://open.bigmodel.cn/api/coding/paas/v4），
 * 通过环境变量 ZHIPU_BASE_URL 覆盖（如 https://open.bigmodel.cn/api/coding/paas/v4）。
 */
export const ZHIPU_CHAT_URL = `${process.env.ZHIPU_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4"}/chat/completions`

/**
 * Moonshot Kimi Chat API 端点（OpenAI 兼容，temperature 必须为 1）。
 * 国内版默认 api.moonshot.cn；若 key 属于国际版（platform.kimi.ai / api.moonshot.ai），
 * 通过环境变量 MOONSHOT_BASE_URL 覆盖（如 https://api.moonshot.ai/v1）。
 */
export const MOONSHOT_CHAT_URL = `${process.env.MOONSHOT_BASE_URL ?? "https://api.moonshot.cn/v1"}/chat/completions`

/**
 * Moonshot 可用模型优先级（按能力从高到低）。账户 /v1/models 中实际可用者优先。
 * 说明：不同账号/区域开放模型不同（如某些国内账号含 kimi-k2.6/kimi-k2.5 但未开放 kimi-k3），
 * 故在调用前按账户模型列表做一次解析，避免硬编码模型名导致 404。
 */
const MOONSHOT_MODEL_PRIORITY = [
  "kimi-k3",
  "kimi-k2.6",
  "kimi-k2.5",
  "kimi-k2-0711",
  "moonshot-v1-8k",
] as const

/** 账户模型列表缓存：避免每次请求都打 /v1/models */
let moonshotModelCache: { ids: string[]; at: number } | null = null
const MOONSHOT_MODEL_CACHE_TTL_MS = 5 * 60_000

/**
 * 查询当前 Moonshot 账户可用的模型 ID 列表（GET /v1/models，缓存 5 分钟）。
 * 账户无 key / key 占位 / 网络失败时返回空数组，调用方应回退到配置模型。
 */
async function listMoonshotModels(): Promise<string[]> {
  const apiKey = process.env.MOONSHOT_API_KEY
  if (isPlaceholderKey(apiKey)) return []
  const now = Date.now()
  if (moonshotModelCache && now - moonshotModelCache.at < MOONSHOT_MODEL_CACHE_TTL_MS) {
    return moonshotModelCache.ids
  }
  // MOONSHOT_CHAT_URL 形如 {base}/chat/completions，取其 base 拼接 /models
  const base = MOONSHOT_CHAT_URL.replace(/\/chat\/completions$/, "")
  try {
    const res = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return []
    const data = (await res.json()) as { data?: Array<{ id?: string }> }
    const ids = (data.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string" && id.length > 0)
    moonshotModelCache = { ids, at: now }
    return ids
  } catch {
    return []
  }
}

/**
 * 解析当前 Moonshot 账户实际可用的模型 ID。
 * 优先级：调用方指定且账户可用 > MOONSHOT_MODEL_PRIORITY 首个可用 > 调用方指定原值 > DEFAULT_MOONSHOT_MODEL。
 * 通过环境变量 MOONSHOT_MODEL 可强制指定（例如账户只开放了 kimi-k2.6）。
 */
export async function resolveMoonshotModel(preferred?: string): Promise<string> {
  const forced = process.env.MOONSHOT_MODEL
  if (forced) return forced
  const ids = await listMoonshotModels()
  if (preferred && ids.includes(preferred)) return preferred
  for (const m of MOONSHOT_MODEL_PRIORITY) {
    if (ids.includes(m)) return m
  }
  return preferred ?? DEFAULT_MOONSHOT_MODEL
}

/** */
const ALL_PROVIDER_DEFAULTS: Record<string, { model: string; maxTokens: number; temperature: number }> = {
  deepseek: { model: DEFAULT_DEEPSEEK_MODEL, maxTokens: 2048, temperature: 0.4 },
  minimax: { model: DEFAULT_MINIMAX_MODEL, maxTokens: 2048, temperature: 0.4 },
  zai: { model: DEFAULT_ZAI_MODEL, maxTokens: 2048, temperature: 0.4 },
  moonshot: { model: DEFAULT_MOONSHOT_MODEL, maxTokens: 2048, temperature: 1.0 },
}

/**
 * 密钥轮换后的占位符标记（D-P0-1 修复引入）。
 * Stage 1 密钥轮换后将 .env.local 中的真实密钥替换为此占位符，
 * isProviderAvailable 必须识别占位符并视为"未配置"，否则会被误判为可用，
 * 导致实际调用时返回 401 并向用户暴露密钥未配置的内部细节。
 */
const PLACEHOLDER_MARKERS = ["REPLACE_ME_AFTER_ROTATION", "REPLACE_ME", "placeholder", "your-api-key", "xxx"]

/** 检查 key 值是否为占位符（轮换后未填入真实密钥） */
function isPlaceholderKey(key: string | undefined): boolean {
  if (!key || !key.trim()) return true
  const normalized = key.trim().toLowerCase()
  return PLACEHOLDER_MARKERS.some((marker) => normalized.includes(marker.toLowerCase()))
}

/**
 * 某个 Provider 的 API Key 是否已配置（且非占位符）。
 * 统一 key 可用性判定，供 resolveLlmProvider / model-router 等复用，
 * 避免在多处重复 process.env 检查。
 */
export function isProviderAvailable(provider: LlmProvider): boolean {
  if (provider === "anthropic") return !isPlaceholderKey(process.env.ANTHROPIC_API_KEY)
  if (provider === "deepseek") return !isPlaceholderKey(process.env.DEEPSEEK_API_KEY)
  if (provider === "minimax") return !isPlaceholderKey(process.env.MINIMAX_API_KEY)
  if (provider === "zai") return !isPlaceholderKey(process.env.ZHIPU_API_KEY)
  if (provider === "moonshot") return !isPlaceholderKey(process.env.MOONSHOT_API_KEY)
  // M11.2 #11: openai / gemini 占位——返回 env 配置状态即可，实际调用路径尚未接入。
  if (provider === "openai") return !isPlaceholderKey(process.env.OPENAI_API_KEY)
  if (provider === "gemini") return !isPlaceholderKey(process.env.GEMINI_API_KEY)
  return false
}

/** 各 Provider 默认模型 ID 映射 */
const DEFAULT_MODEL: Record<LlmProvider, string> = {
  anthropic: DEFAULT_ANTHROPIC_MODEL,
  deepseek: DEFAULT_DEEPSEEK_MODEL,
  minimax: DEFAULT_MINIMAX_MODEL,
  openai: "gpt-4o-mini",
  gemini: "gemini-1.5-flash",
  zai: DEFAULT_ZAI_MODEL,
  moonshot: DEFAULT_MOONSHOT_MODEL,
}

/** 各 Provider 最大上下文窗口（tokens）。2026-08-27：四家国内 Provider 均为 1M。openai/gemini 占位值参考文档。 */
const MAX_CONTEXT: Record<LlmProvider, number> = {
  anthropic: 200_000,
  deepseek: 1_000_000,
  minimax: 1_000_000,
  openai: 128_000,
  gemini: 1_000_000,
  zai: 1_000_000,
  moonshot: 1_000_000,
}

/**
 * 返回所有 Provider 元数据列表（供 /api/models 路由展示）。
 *
 * 不抛异常；openai/gemini 标记为 stub（status="stub"），调用方应据此降级。
 */
export function listLlmProviders(): LlmProviderMeta[] {
  return (["anthropic", "deepseek", "minimax", "openai", "gemini", "zai", "moonshot"] as LlmProvider[]).map((id) => ({
    id,
    displayName:
      id === "anthropic" ? "Anthropic Claude"
      : id === "deepseek" ? "DeepSeek"
      : id === "minimax" ? "MiniMax"
      : id === "openai" ? "OpenAI"
      : id === "zai" ? "Z.AI GLM"
      : id === "moonshot" ? "Moonshot Kimi"
      : "Google Gemini",
    available: isProviderAvailable(id),
    maxContextWindow: MAX_CONTEXT[id],
    defaultModel: DEFAULT_MODEL[id],
    status: id === "anthropic" || id === "deepseek" || id === "minimax" || id === "zai" || id === "moonshot" ? "active" : "stub",
  }))
}

/**
 * 统一 LLM Provider 选择逻辑（与 harness-llm.ts 策略一致）
 *
 * 优先级：
 *   1. HARNESS_LLM_PROVIDER 环境变量显式覆盖
 *   2. MINIMAX_API_KEY 已配置 → MiniMax（用户首选）
 *   3. ANTHROPIC_API_KEY 已配置 → Anthropic
 *   4. DEEPSEEK_API_KEY 已配置 → DeepSeek 回退
 *   5. ZHIPU_API_KEY 已配置 → Z.AI GLM 回退
 *   6. MOONSHOT_API_KEY 已配置 → Moonshot Kimi 回退
 *   7. 都未配置 → 抛出错误
 */
export function resolveLlmProvider(
  preferredModel?: string,
): LlmProviderSelection {
  const override = process.env.HARNESS_LLM_PROVIDER?.toLowerCase().trim()
  const hasMiniMax = isProviderAvailable("minimax")
  const hasAnthropic = isProviderAvailable("anthropic")
  const hasDeepSeek = isProviderAvailable("deepseek")
  const hasZai = isProviderAvailable("zai")
  const hasMoonshot = isProviderAvailable("moonshot")

  if (override === "deepseek") {
    if (!hasDeepSeek) {
      throw new Error("HARNESS_LLM_PROVIDER=deepseek 但未配置 DEEPSEEK_API_KEY")
    }
    return { provider: "deepseek", model: preferredModel ?? DEFAULT_DEEPSEEK_MODEL }
  }
  if (override === "anthropic") {
    if (!hasAnthropic) {
      throw new Error("HARNESS_LLM_PROVIDER=anthropic 但未配置 ANTHROPIC_API_KEY")
    }
    return { provider: "anthropic", model: preferredModel ?? DEFAULT_ANTHROPIC_MODEL }
  }
  if (override === "minimax") {
    if (!hasMiniMax) {
      throw new Error("HARNESS_LLM_PROVIDER=minimax 但未配置 MINIMAX_API_KEY")
    }
    return { provider: "minimax", model: preferredModel ?? DEFAULT_MINIMAX_MODEL }
  }
  if (override === "zai") {
    if (!hasZai) {
      throw new Error("HARNESS_LLM_PROVIDER=zai 但未配置 ZHIPU_API_KEY")
    }
    return { provider: "zai", model: preferredModel ?? DEFAULT_MODEL.zai }
  }
  if (override === "moonshot") {
    if (!hasMoonshot) {
      throw new Error("HARNESS_LLM_PROVIDER=moonshot 但未配置 MOONSHOT_API_KEY")
    }
    return { provider: "moonshot", model: preferredModel ?? DEFAULT_MODEL.moonshot }
  }

  // 用户首选 MiniMax
  if (hasMiniMax) {
    return { provider: "minimax", model: preferredModel ?? DEFAULT_MINIMAX_MODEL }
  }
  if (hasAnthropic) {
    return { provider: "anthropic", model: preferredModel ?? DEFAULT_ANTHROPIC_MODEL }
  }
  if (hasDeepSeek) {
    return { provider: "deepseek", model: preferredModel ?? DEFAULT_DEEPSEEK_MODEL }
  }
  if (hasZai) {
    return { provider: "zai", model: preferredModel ?? DEFAULT_MODEL.zai }
  }
  if (hasMoonshot) {
    return { provider: "moonshot", model: preferredModel ?? DEFAULT_MODEL.moonshot }
  }

  throw new Error(
    "未配置可用 LLM 密钥（MINIMAX_API_KEY / ANTHROPIC_API_KEY / DEEPSEEK_API_KEY / ZHIPU_API_KEY / MOONSHOT_API_KEY），无法调用 LLM",
  )
}

// ---- 通用 LLM 非流式文本调用 ----

/** 通用非流式文本调用参数 */
export interface CallLlmTextOptions {
  provider: LlmProvider
  model: string
  systemPrompt: string
  userPrompt: string
  maxTokens?: number
  signal?: AbortSignal
  /** P0-11 修复：可选治理留痕字段（传入则写 Receipt） */
  workspaceId?: string
  traceId?: string
  taskId?: string
}

/**
 * 通用 LLM 非流式文本调用 —— 按 Provider 分派。
 * 消除路由层内联的 callLlmText / callDeepSeekText 重复代码。
 *
 * M11.2 #11：openai/gemini 为 stub 占位，调用即抛"not yet implemented"。
 *            调用方应先通过 listLlmProviders() 检查 status。
 */
export async function callLlmText(options: CallLlmTextOptions): Promise<string> {
  const { provider, model, systemPrompt, userPrompt, maxTokens = 2048, signal } = options
  let result: string
  if (provider === "anthropic") {
    result = await callAnthropicText({ systemPrompt, userPrompt, model, maxTokens })
  } else if (provider === "deepseek") {
    result = await callDeepSeekText({ systemPrompt, userPrompt, model, maxTokens, signal })
  } else if (provider === "minimax") {
    result = await callMiniMaxText({ systemPrompt, userPrompt, model, maxTokens, signal })
  } else if (provider === "zai") {
    result = await callOpenAICompatText({ endpoint: ZHIPU_CHAT_URL, apiKey: process.env.ZHIPU_API_KEY!, providerName: "Z.AI", systemPrompt, userPrompt, model, maxTokens, temperature: 0.4, signal })
  } else if (provider === "moonshot") {
    result = await callOpenAICompatText({ endpoint: MOONSHOT_CHAT_URL, apiKey: process.env.MOONSHOT_API_KEY!, providerName: "Moonshot", systemPrompt, userPrompt, model: await resolveMoonshotModel(model), maxTokens, temperature: 1.0, signal })
  } else {
    // M11.2 stub providers
    throw new Error(
      `Provider "${provider}" 尚未实现 callLlmText 调用路径（M11.2 占位）。` +
      `请使用 listLlmProviders() 检查 status=active 的 Provider 后重试。`,
    )
  }
  // P0-11 修复：可选 Receipt 写入（仅在调用方传入 workspaceId 时生效）
  if (options.workspaceId) {
    const resolvedTraceId = options.traceId ?? `trace-llm-${randomUUID()}`
    const resolvedTaskId = options.taskId ?? `task-llm-${randomUUID()}`
    void storeReceipt({
      receiptId: `rcpt-llm-${randomUUID()}`,
      taskId: resolvedTaskId,
      workflowRunId: resolvedTaskId,
      connectorId: `llm.${options.provider}`,
      idempotencyKey: `idem-llm-${resolvedTraceId}`,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: { model: options.model, provider: options.provider, resultLength: result.length },
      workspaceId: options.workspaceId,
      traceId: resolvedTraceId,
      compensationStrategy: "none",
    }).catch(() => {})
  }
  return result
}

/** DeepSeek 纯文本调用参数 */
export interface CallDeepSeekTextOptions {
  systemPrompt: string
  userPrompt: string
  model?: string
  maxTokens?: number
  signal?: AbortSignal
}

/**
 * 调用 DeepSeek Chat API（纯文本，无 JSON 模式）。
 * 提取自 route.ts 的内联实现，消除各处重复的 fetch 模板。
 */
export async function callDeepSeekText(options: CallDeepSeekTextOptions): Promise<string> {
  const { systemPrompt, userPrompt, model = DEFAULT_DEEPSEEK_MODEL, maxTokens = 2048, signal } = options
  const apiModel = toDeepSeekApiModel(model)
  const apiKey = process.env.DEEPSEEK_API_KEY
  if (isPlaceholderKey(apiKey)) {
    throw new Error("DEEPSEEK_API_KEY 未配置或为占位符（请将 .env.local 中的 REPLACE_ME_AFTER_ROTATION 替换为真实密钥）")
  }

  // P0 修复：默认 120s 超时防止无限挂起，调用方 signal 优先
  const effectiveSignal = signal ?? AbortSignal.timeout(120_000)

  const res = await fetch(DEEPSEEK_CHAT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: apiModel,
      max_tokens: maxTokens,
      temperature: 0.4,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: effectiveSignal,
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    const classified = classifyUpstreamError(res.status)
    throw Object.assign(
      new Error(`DeepSeek 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
      { upstreamStatus: res.status, classified },
    )
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error("DeepSeek 未返回文本内容")

  // P0 截断检测（2026-09-10）：finish_reason=length 意味着输出在 max_tokens 处被
  // API 硬切断。此前静默放行，半截文本被当作完整结果入库并推送飞书
  // （事故：定时简报在「《88 小时，AI」处拦腰截断）。现追加显式截断标记，
  // 让下游与用户能识别不完整输出；调用方应通过提高 maxTokens 避免触发此标记。
  const finishReason = data.choices?.[0]?.finish_reason
  if (finishReason === "length") {
    logger.warn("[llm-provider] DeepSeek 输出因 max_tokens 上限被截断", {
      model: apiModel,
      completionTokens: data.usage?.completion_tokens,
      contentLength: content.length,
    })
    return `${content}\n\n…（输出已达长度上限被截断，内容不完整）`
  }

  // Phase 2.5.3: 记录 token 使用统计
  if (data.usage) {
    recordLlmUsage(
      "deepseek",
      apiModel,
      data.usage.prompt_tokens ?? 0,
      data.usage.completion_tokens ?? 0,
    )
  }

  return content
}

/**
 * 调用 MiniMax Chat API（纯文本，OpenAI 兼容协议）。
 * 逻辑与 callDeepSeekText 一致，仅 endpoint / apiKey / model 不同。
 */
export async function callMiniMaxText(options: CallDeepSeekTextOptions): Promise<string> {
  const { systemPrompt, userPrompt, model = DEFAULT_MINIMAX_MODEL, maxTokens = 2048, signal } = options
  const apiKey = process.env.MINIMAX_API_KEY
  if (isPlaceholderKey(apiKey)) {
    throw new Error("MINIMAX_API_KEY 未配置或为占位符（请将 .env.local 中的 REPLACE_ME_AFTER_ROTATION 替换为真实密钥）")
  }

  // P0 修复：默认 120s 超时防止无限挂起
  const effectiveSignal = signal ?? AbortSignal.timeout(120_000)

  const res = await fetch(MINIMAX_CHAT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: 0.4,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: effectiveSignal,
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    const classified = classifyUpstreamError(res.status)
    throw Object.assign(
      new Error(`MiniMax 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
      { upstreamStatus: res.status, classified },
    )
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error("MiniMax 未返回文本内容")

  if (data.usage) {
    recordLlmUsage(
      "minimax",
      model,
      data.usage.prompt_tokens ?? 0,
      data.usage.completion_tokens ?? 0,
    )
  }

  return content
}

/** MiniMax 视觉调用参数（图片以 base64 data URI 传入） */
export interface CallMiniMaxVisionOptions {
  systemPrompt: string
  userPrompt: string
  /** 图片 base64 data URI，如 data:image/png;base64,xxxx */
  imageDataUri: string
  model?: string
  maxTokens?: number
  signal?: AbortSignal
}

/**
 * 调用 MiniMax-M3 多模态 API 理解单张图片（非流式）。
 * —— 图像识别插件层的兜底路径：OCR sidecar 不可用或图片无文字时，
 *    由多模态模型生成语义描述。
 */
export async function callMiniMaxVision(options: CallMiniMaxVisionOptions): Promise<string> {
  const { systemPrompt, userPrompt, imageDataUri, model = DEFAULT_MINIMAX_MODEL, maxTokens = 1024, signal } = options
  const apiKey = process.env.MINIMAX_API_KEY
  if (isPlaceholderKey(apiKey)) {
    throw new Error("MINIMAX_API_KEY 未配置或为占位符")
  }

  const effectiveSignal = signal ?? AbortSignal.timeout(120_000)

  const res = await fetch(MINIMAX_CHAT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: 0.4,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          // OpenAI 兼容多模态格式：text + image_url parts
          content: [
            { type: "text", text: userPrompt },
            { type: "image_url", image_url: { url: imageDataUri } },
          ],
        },
      ],
    }),
    signal: effectiveSignal,
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    const classified = classifyUpstreamError(res.status)
    throw Object.assign(
      new Error(`MiniMax Vision 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
      { upstreamStatus: res.status, classified },
    )
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error("MiniMax Vision 未返回文本内容")

  if (data.usage) {
    recordLlmUsage(
      "minimax",
      model,
      data.usage.prompt_tokens ?? 0,
      data.usage.completion_tokens ?? 0,
    )
  }

  return content
}async function callOpenAICompatText(options: {
  endpoint: string
  apiKey: string
  providerName: string
  systemPrompt: string
  userPrompt: string
  model: string
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
}): Promise<string> {
  const { endpoint, apiKey, providerName, systemPrompt, userPrompt, model, maxTokens = 2048, temperature = 0.4, signal } = options
  if (isPlaceholderKey(apiKey)) {
    throw new Error(`${providerName} API Key 未配置或为占位符`)
  }

  // P0 修复：默认 120s 超时防止无限挂起
  const effectiveSignal = signal ?? AbortSignal.timeout(120_000)

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
    signal: effectiveSignal,
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    const classified = classifyUpstreamError(res.status)
    throw Object.assign(
      new Error(`${providerName} 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
      { upstreamStatus: res.status, classified },
    )
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error(`${providerName} 未返回文本内容`)

  if (data.usage) {
    recordLlmUsage(
      providerName.toLowerCase(),
      model,
      data.usage.prompt_tokens ?? 0,
      data.usage.completion_tokens ?? 0,
    )
  }

  return content
}

// ---- DeepSeek JSON 模式调用 ----

/**
 * 将外部 signal（callLlmJson 总预算 deadline / 调用方取消）链接到单次请求的
 * 内部 AbortController：外部中止时同步 abort 内部 controller，使 fetch 立即中断。
 * 返回清理函数（移除监听器），每次请求尝试结束后必须调用，防监听器泄漏。
 */
function linkAbortSignal(
  external: AbortSignal | undefined,
  controller: AbortController,
): () => void {
  if (!external) return () => {}
  if (external.aborted) {
    controller.abort()
    return () => {}
  }
  const onAbort = () => controller.abort()
  external.addEventListener("abort", onAbort, { once: true })
  return () => external.removeEventListener("abort", onAbort)
}

/**
 * 调用 DeepSeek Chat API（JSON 模式），返回解析后的 JSON 对象。
 */
export async function callDeepSeekJson(
  options: DeepSeekJsonOptions,
): Promise<unknown> {
  const {
    systemPrompt,
    userPrompt,
    model = DEFAULT_DEEPSEEK_MODEL,
    maxTokens = 4096,
    temperature = 0.4,
    timeoutMs = 60_000,
    signal,
  } = options
  const apiModel = toDeepSeekApiModel(model)

  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY 未配置")
  }

  // 修复（2026-08-30）：深研 plan/render-html 用 V4 Pro 生成内容大，偶发超时/空 content/5xx。
  // 增加一次重试，大幅降低"AI 助手调用失败"的偶发率（V4 Pro 推理抖动/瞬间超时）。
  const MAX_ATTEMPTS = 2

  let lastErr: unknown
  // 把单次请求体提取为内层函数，便于重试复用（避免重复拼装 body）
  const requestBody = JSON.stringify({
    model: apiModel,
    max_tokens: maxTokens,
    temperature,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  })

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController()
    const cleanupSignal = linkAbortSignal(signal, controller)
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(DEEPSEEK_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: requestBody,
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timeoutId)
      cleanupSignal()
      const isAbort = err instanceof Error && err.name === "AbortError"
      // 2026-09-01 修复：超时是确定性故障——同样输入+同样预算再试一次必然再超时，
      // 同 Provider 重试只会双倍烧时间且把跨 Provider 回退压到几乎不可能成功。
      // abort 立即抛出（文案翻译为中文），交给 callLlmJson 回退链换 Provider 接管。
      if (isAbort) {
        throw new Error(`DeepSeek 请求超时（${Math.round(timeoutMs / 1000)} 秒未响应）`)
      }
      if (attempt < MAX_ATTEMPTS - 1 && err instanceof TypeError) {
        lastErr = new Error("DeepSeek 网络错误")
        continue
      }
      throw err
    }
    clearTimeout(timeoutId)
    cleanupSignal()

    // 修复（2026-08-31，5xx 漏判）：旧条件 `!res.ok && attempt < MAX_ATTEMPTS - 1`
    // 会把「最后一次尝试的 5xx」漏进正常解析分支——错误体被当响应 JSON 解析，
    // 抛出非瞬时错误的"DeepSeek 未返回内容"，导致 callLlmJson 的回退链完全不触发。
    // 现在统一处理：5xx 无论第几次尝试都抛"请求失败 (5xx)"文案（isTransientUpstreamError
    // 可识别 → 触发跨 Provider 回退）；4xx 参数/鉴权类不重试直接抛。
    if (!res.ok) {
      const errBody = await res.text().catch(() => "")
      const errMsg = `DeepSeek 请求失败 (${res.status})：${errBody.slice(0, 200)}`
      if (res.status >= 500 && attempt < MAX_ATTEMPTS - 1) {
        lastErr = new Error(errMsg)
        continue
      }
      throw new Error(errMsg)
    }

    const data = (await res.json()) as {
      choices?: {
        finish_reason?: string
        message?: { content?: string; reasoning_content?: string }
      }[]
    }
    // 修复（2026-08-30）：DeepSeek 为推理模型，token 会先消耗在 reasoning_content；
    // 若 max_tokens 被推理阶段占满，则 content 为空但 reasoning_content 非空。
    // 此时绝不能把推理文本降级当作 JSON 输出（会导致 parseJsonLoose 抛 SyntaxError），
    // 而是应作为"输出超长/未返回内容"重试或抛出，交由上层提示用户。
    const content = data.choices?.[0]?.message?.content
    if (!content) {
      const finishReason = data.choices?.[0]?.finish_reason
      const errMsg =
        finishReason === "length"
          ? "DeepSeek 输出超长（max_tokens 被推理阶段耗尽）"
          : "DeepSeek 未返回内容"
      if (attempt < MAX_ATTEMPTS - 1) {
        lastErr = new Error(errMsg)
        continue
      }
      throw new Error(errMsg)
    }

    // 复用 harness-llm.ts 的 JSON 解析器（静态导入）
    return parseJsonLoose(content)
  }

  throw lastErr instanceof Error ? lastErr : new Error("DeepSeek 调用失败")
}

// ---- MiniMax JSON 调用 ----

export interface MiniMaxJsonOptions {
  systemPrompt: string
  userPrompt: string
  model?: string
  maxTokens?: number
  temperature?: number
  /** 超时毫秒，默认 60_000；深研 render-html 用大输出模型需放宽 */
  timeoutMs?: number
  /** 外部中止信号（callLlmJson 总预算 deadline / 调用方取消） */
  signal?: AbortSignal
}

/**
 * 调用 MiniMax Chat API（JSON 模式，OpenAI 兼容协议），返回解析后的 JSON 对象。
 * 用于 Answer Composition Service 的 executeLlmCall minimax 分支。
 * 逻辑与 callDeepSeekJson 一致，仅 endpoint / apiKey / model 不同。
 */
export async function callMiniMaxJson(
  options: MiniMaxJsonOptions,
): Promise<unknown> {
  const {
    systemPrompt,
    userPrompt,
    model = DEFAULT_MINIMAX_MODEL,
    maxTokens = 4096,
    temperature = 0.4,
    timeoutMs = 60_000,
    signal,
  } = options

  const apiKey = process.env.MINIMAX_API_KEY
  if (isPlaceholderKey(apiKey)) {
    throw new Error("MINIMAX_API_KEY 未配置或为占位符")
  }

  // 2026-08-31 网络容错：与 callDeepSeekJson 对齐，转瞬失败（超时/5xx/网络）重试一次。
  // 环境默认 Provider 为 MiniMax，单次网络抖动即失败会导致"AI 助手调用失败"。
  const MAX_ATTEMPTS = 2

  const requestBody = JSON.stringify({
    model,
    max_tokens: maxTokens,
    temperature,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  })

  let lastErr: unknown
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController()
    const cleanupSignal = linkAbortSignal(signal, controller)
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(MINIMAX_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: requestBody,
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timeoutId)
      cleanupSignal()
      const isAbort = err instanceof Error && err.name === "AbortError"
      // 2026-09-01 修复：与 callDeepSeekJson 对齐——abort 是确定性故障，不同 Provider
      // 重试，立即抛出中文超时文案，交给跨 Provider 回退链。
      if (isAbort) {
        throw new Error(`MiniMax 请求超时（${Math.round(timeoutMs / 1000)} 秒未响应）`)
      }
      if (attempt < MAX_ATTEMPTS - 1 && err instanceof TypeError) {
        lastErr = new Error("MiniMax 网络错误")
        continue
      }
      throw err
    }
    clearTimeout(timeoutId)
    cleanupSignal()

    if (!res.ok) {
      const errBody = await res.text().catch(() => "")
      if (res.status >= 500 && attempt < MAX_ATTEMPTS - 1) {
        lastErr = new Error(`MiniMax 请求失败 (${res.status})：${errBody.slice(0, 200)}`)
        continue
      }
      throw new Error(`MiniMax 请求失败 (${res.status})：${errBody.slice(0, 200)}`)
    }

    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[]
    }
    const content = data.choices?.[0]?.message?.content
    if (!content) {
      throw new Error("MiniMax 未返回内容")
    }

    return parseJsonLoose(content)
  }

  throw lastErr instanceof Error ? lastErr : new Error("MiniMax 调用失败")
}

// ---- 通用 OpenAI 兼容 JSON 调用 ----

export interface CallOpenAICompatJsonOptions {
  /** API 端点（如 https://api.moonshot.cn/v1/chat/completions） */
  endpoint: string
  /** API Key */
  apiKey: string
  /** Provider 名称（用于错误消息） */
  providerName: string
  systemPrompt: string
  userPrompt: string
  model: string
  maxTokens?: number
  temperature?: number
  /** 超时毫秒，默认 60_000 */
  timeoutMs?: number
  /** 外部中止信号（callLlmJson 总预算 deadline / 调用方取消） */
  signal?: AbortSignal
}

/**
 * 通用 OpenAI 兼容结构化 JSON 调用（Moonshot / Z.AI / 其他 OpenAI 兼容提供商共用）。
 * 与 callDeepSeekJson / callMiniMaxJson 一致，使用 response_format: json_object 并要求模型
 * 只输出 JSON，随后经 parseJsonLoose 解析。供 Answer Composition 等需要结构化输出的路径使用。
 */
export async function callOpenAICompatJson(options: CallOpenAICompatJsonOptions): Promise<unknown> {
  const {
    endpoint,
    apiKey,
    providerName,
    systemPrompt,
    userPrompt,
    model,
    maxTokens = 4096,
    temperature = 0.4,
    timeoutMs = 60_000,
    signal,
  } = options

  if (isPlaceholderKey(apiKey)) {
    throw new Error(`${providerName} API Key 未配置或为占位符`)
  }

  // 2026-08-31 网络容错：与 callDeepSeekJson 对齐，转瞬失败（超时/5xx/网络）重试一次。
  // zai（GLM）/ moonshot 均走此路径，render-html 强制 GLM，单次抖动即失败会导致"AI 助手调用失败"。
  const MAX_ATTEMPTS = 2

  const requestBody = JSON.stringify({
    model,
    max_tokens: maxTokens,
    temperature,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  })

  let lastErr: unknown
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController()
    const cleanupSignal = linkAbortSignal(signal, controller)
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: requestBody,
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timeoutId)
      cleanupSignal()
      const isAbort = err instanceof Error && err.name === "AbortError"
      // 2026-09-01 修复（render-html "This operation was aborted" 事故）：与
      // callDeepSeekJson 对齐——abort 是确定性故障，不同 Provider 重试，立即抛出
      // 中文超时文案，交给跨 Provider 回退链换 Provider 接管。
      if (isAbort) {
        throw new Error(
          `${providerName} 请求超时（${Math.round(timeoutMs / 1000)} 秒未响应）`,
        )
      }
      if (attempt < MAX_ATTEMPTS - 1 && err instanceof TypeError) {
        lastErr = new Error(`${providerName} 网络错误`)
        continue
      }
      throw err
    }
    clearTimeout(timeoutId)
    cleanupSignal()

    if (!res.ok) {
      const errBody = await res.text().catch(() => "")
      if (res.status >= 500 && attempt < MAX_ATTEMPTS - 1) {
        lastErr = Object.assign(
          new Error(`${providerName} 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
          { upstreamStatus: res.status, classified: classifyUpstreamError(res.status) },
        )
        continue
      }
      const classified = classifyUpstreamError(res.status)
      throw Object.assign(
        new Error(`${providerName} 请求失败 (${res.status})：${errBody.slice(0, 200)}`),
        { upstreamStatus: res.status, classified },
      )
    }

    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[]
    }
    const content = data.choices?.[0]?.message?.content
    if (!content) {
      throw new Error(`${providerName} 未返回内容`)
    }

    return parseJsonLoose(content)
  }

  throw lastErr instanceof Error ? lastErr : new Error(`${providerName} 调用失败`)
}

// ---- 统一结构化 JSON 分发（按所选模型路由 Provider）----

/** 统一结构化 JSON 调用参数 */
export interface CallLlmJsonOptions {
  systemPrompt: string
  userPrompt: string
  /** 前端选择的模型 ID（product modelId，如 deepseek-flash / minimax-m3 / kimi-k3） */
  model?: string
  maxTokens?: number
  temperature?: number
  /** 单次 Provider 调用超时毫秒，默认 60_000（深研 plan/render-html 等大输出调用方需显式放宽） */
  timeoutMs?: number
  /**
   * 主调用 + 全部回退候选共享的总预算毫秒（2026-09-01 回退链总预算）：
   * 默认 timeoutMs × 2。到点后中止在途请求、不再发起新候选，立即抛中文超时。
   * 防 render-html 这类「150s × 3 候选」最坏 ~600s 的无界串行等待。
   */
  totalTimeoutMs?: number
  /**
   * 外部中止信号（调用方取消）。中止后立即中断在途请求且不触发回退，
   * 抛出非瞬时的「请求已中止」。
   */
  signal?: AbortSignal
  /**
   * 调用阶段（2026-08-31 阶段感知回退）：
   * - "html"：HTML 渲染等需要结构化长输出的阶段，回退候选排除推理模型
   *   （minimax / deepseek 的 reasoning_content 会抢占 max_tokens，输出必然截断，
   *   回退到推理模型等于注定失败——如"选了 DeepSeek 却调 Z.AI 超时后切 MiniMax"）。
   * - "general"（默认）：研究报告/clarify/plan 等阶段，保留完整回退链。
   */
  stage?: "html" | "general"
}

/** 推理模型 Provider：JSON 结构化输出会被 reasoning_content 抢占 token，不适合回退承接 HTML 长输出 */
const REASONING_PROVIDERS: ReadonlySet<LlmProvider> = new Set(["minimax", "deepseek"])

/**
 * 根据前端所选模型 ID 解析对应 Provider。
 *
 * 先在 SELECTABLE_MODELS 中按 id / modelId / apiModelId 精确匹配，得到真实上游 Provider 与 API 模型名；
 * 无法识别（含 google/openai 占位）时回退到环境驱动选择 resolveLlmProvider()。
 */
function resolveProviderForModel(modelId?: string): LlmProviderSelection {
  const input = modelId?.trim()
  if (input) {
    const lower = input.toLowerCase()
    const match = SELECTABLE_MODELS.find(
      (m) =>
        m.id.toLowerCase() === lower ||
        m.modelId.toLowerCase() === lower ||
        m.apiModelId.toLowerCase() === lower,
    )
    if (match) {
      const rawProvider = match.provider
      // google / openai 为占位（stub），不在此分发，交给环境驱动选择兜底
      if (rawProvider !== "google" && rawProvider !== "openai") {
        return { provider: rawProvider as LlmProvider, model: match.apiModelId }
      }
    }
  }
  return resolveLlmProvider()
}

/**
 * 严格匹配前端所选模型 → 对应 Provider（不做环境兜底）。
 * 无法识别（google/openai 占位、未知 ID）时返回 null，由调用方决定回退策略。
 * 2026-08-31 模型路由修复：用于确保"前端选了 DeepSeek 就走 DeepSeek"，不再被
 * resolveLlmProvider() 的 MiniMax 优先策略覆盖。
 */
function resolveProviderForModelStrict(modelId: string): LlmProviderSelection | null {
  const lower = modelId.trim().toLowerCase()
  const match = SELECTABLE_MODELS.find(
    (m) =>
      m.id.toLowerCase() === lower ||
      m.modelId.toLowerCase() === lower ||
      m.apiModelId.toLowerCase() === lower,
  )
  if (!match) return null
  const rawProvider = match.provider
  if (rawProvider === "google" || rawProvider === "openai") return null
  return { provider: rawProvider as LlmProvider, model: match.apiModelId }
}

/**
 * 严格匹配前端所选模型 → 对应 Provider（不做环境兜底）的对外包装。
 * 供 render-html 等调用方在发起请求前校验「硬编码模型 ID 是否仍可解析」，
 * 防 models.ts 改名后常量未同步导致静默掉进环境兜底（推理模型）。
 */
export function resolveModelRouteStrict(modelId: string): LlmProviderSelection | null {
  return resolveProviderForModelStrict(modelId)
}

/** 返回 Provider 对应的环境变量名（用于报错提示）。 */
function envKeyForProvider(provider: LlmProvider): string {
  switch (provider) {
    case "deepseek":
      return "DEEPSEEK_API_KEY"
    case "minimax":
      return "MINIMAX_API_KEY"
    case "anthropic":
      return "ANTHROPIC_API_KEY"
    case "zai":
      return "ZHIPU_API_KEY"
    case "moonshot":
      return "MOONSHOT_API_KEY"
    case "openai":
      return "OPENAI_API_KEY"
    case "gemini":
      return "GEMINI_API_KEY"
    default:
      return "UNKNOWN_API_KEY"
  }
}

/**
 * 按已解析的 Provider 分发结构化 JSON 调用（callLlmJson 的内层分发器）。
 * 2026-08-31 跨 Provider 回退：从 callLlmJson 中抽出，供主调用与回退重试共用。
 */
async function dispatchLlmJsonCall(
  provider: LlmProvider,
  resolvedModel: string,
  options: CallLlmJsonOptions,
): Promise<unknown> {
  const { systemPrompt, userPrompt, maxTokens, temperature, timeoutMs, signal } = options
  switch (provider) {
    case "deepseek":
      return callDeepSeekJson({
        systemPrompt,
        userPrompt,
        model: resolvedModel,
        maxTokens,
        temperature,
        timeoutMs,
        signal,
      })
    case "minimax":
      return callMiniMaxJson({
        systemPrompt,
        userPrompt,
        model: resolvedModel,
        maxTokens,
        temperature,
        timeoutMs,
        signal,
      })
    case "anthropic": {
      // 2026-09-01 修复 anthropic 死候选：回退链第 2 槽位此前必然抛「暂不支持」，
      // 仅配 ANTHROPIC key 时 callLlmJson 更是直接不可用。现接入 callAnthropicText +
      // parseJsonLoose（callLlmJson 为 prompt 型 JSON，无 schema，不能走 callAnthropicStructured）。
      const text = await callAnthropicText({
        systemPrompt,
        userPrompt,
        model: resolvedModel,
        maxTokens,
        timeoutMs,
        signal,
      })
      return parseJsonLoose(text)
    }
    case "zai":
      return callOpenAICompatJson({
        endpoint: ZHIPU_CHAT_URL,
        apiKey: process.env.ZHIPU_API_KEY ?? "",
        providerName: "Z.AI",
        systemPrompt,
        userPrompt,
        model: resolvedModel,
        maxTokens,
        temperature,
        timeoutMs,
        signal,
      })
    case "moonshot":
      // 修复（2026-08-31）：Moonshot 端点在非 1 的 temperature 下会返回 400，
      // 而 render-html 传 0.3 → 被上游拒绝 → 500 "AI 助手调用失败"。此处强制修正为 1。
      return callOpenAICompatJson({
        endpoint: MOONSHOT_CHAT_URL,
        apiKey: process.env.MOONSHOT_API_KEY ?? "",
        providerName: "Moonshot",
        systemPrompt,
        userPrompt,
        model: await resolveMoonshotModel(resolvedModel),
        maxTokens,
        temperature: 1,
        timeoutMs,
        signal,
      })
    default:
      throw new Error(`Provider "${provider}" 暂不支持结构化 JSON 调用路径`)
  }
}

/**
 * 瞬时上游错误判定（跨 Provider 回退的触发条件）：
 * - HTTP 5xx（上游服务端故障，如 Z.AI 偶发 500 "操作失败"）
 * - 请求超时（"请求超时"）
 * - 网络层错误（fetch failed / ECONNREFUSED 等 TypeError）
 * 4xx（参数/鉴权类）不回退：换 Provider 无法解决，且静默切换会掩盖配置错误。
 */
function isTransientUpstreamError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === "AbortError" || err.name === "TimeoutError") return true
  const upstreamStatus = (err as { upstreamStatus?: number }).upstreamStatus
  if (typeof upstreamStatus === "number" && upstreamStatus >= 500) return true
  const msg = err.message
  if (msg.includes("请求超时")) return true
  if (msg.includes("fetch failed") || msg.includes("ECONNREFUSED") || msg.includes("ENOTFOUND")) return true
  // callDeepSeekJson / callMiniMaxJson 未挂 upstreamStatus，兜底匹配 5xx 文案
  if (/请求失败 \((5\d\d)\)/.test(msg)) return true
  return false
}

/**
 * 回退候选 Provider 有序表：与 resolveLlmProvider 环境优先级一致
 * （MiniMax → Anthropic → DeepSeek → Z.AI → Moonshot），过滤掉指定 Provider 与 key 未配置者。
 * stage="html" 时额外排除推理模型（minimax / deepseek）——其 reasoning_content
 * 抢占 max_tokens 会导致结构化长输出必然截断（2026-08-31 生产 bug：Z.AI 超时切 MiniMax 后
 * JSON 解析失败）。宁可无候选可回退，也不切到注定失败的推理模型。
 * 注意（2026-09-02）：render-html 主模型已切回 deepseek 正式版（RENDER_HTML_MODEL_ID），
 * 主调用经严格路由直接分发、不受本排除限制；本排除仅约束 HTML 阶段的回退候选。
 */
function fallbackProviderCandidates(
  excludeProvider: LlmProvider,
  stage: "html" | "general" = "general",
): { provider: LlmProvider; model: string }[] {
  const ordered: LlmProvider[] = ["minimax", "anthropic", "deepseek", "zai", "moonshot"]
  return ordered
    .filter((p) => p !== excludeProvider && !(stage === "html" && REASONING_PROVIDERS.has(p)))
    .filter((p) => isProviderAvailable(p))
    .map((p) => ({ provider: p, model: DEFAULT_MODEL[p] ?? "" }))
    .filter((c) => c.model !== "")
}

/**
 * 「输出形态缺陷」类错误：JSON 解析失败 / 空返回 / 输出超长。
 * 这类错误与 Provider 健康度无关（换 Provider 无意义，stage="html" 回退链还会排除
 * 推理模型），但同配置重新生成一次往往可解——LLM 输出具有随机性，推理 token 波动
 * 是截断/解析失败的主要来源（2026-09-04 render-html 高频失败根因）。
 */
function isOutputShapeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return (
    err.message.includes("无法从模型输出中解析出 JSON") ||
    err.message.includes("未返回内容") ||
    err.message.includes("输出超长")
  )
}

/**
 * 统一结构化 JSON 调用 —— 按所选模型的 Provider 分发到 callDeepSeekJson /
 * callMiniMaxJson / callOpenAICompatJson（zai / moonshot）。
 *
 * 修复（2026-08-30）：深研 clarify/plan/render-html 原先硬编码 callDeepSeekJson，
 * 但把前端所选模型（如 MiniMax-M3）直传 DeepSeek 端点，触发 400 Invalid Model，
 * 表现为"AI 助手调用失败"。本函数改为按模型路由到正确 Provider 端点。
 *
 * 若选中 Provider 的 API Key 未配置，自动回退到系统可用 Provider，避免 500。
 *
 * 2026-08-31 跨 Provider 回退保护：显式模型 Provider 命中瞬时故障
 * （HTTP 5xx / 超时 / 网络错误）时，按环境可用优先级自动换 Provider 重试一次，
 * 并以 [llm-fallback] 日志留痕。4xx 参数/鉴权类错误不回退（换 Provider 无法解决）。
 *
 * 2026-09-04 输出形态缺陷同配置重试：JSON 解析失败/空返回/输出超长时同配置
 * 重新生成一次（换 Provider 无意义）。仅当总预算剩余过半（首次尝试耗时 < 一半）
 * 才重试，避免与外层 Job 级重试叠加成无界等待。
 */
export async function callLlmJson(options: CallLlmJsonOptions): Promise<unknown> {
  const { model, signal: externalSignal } = options

  // 2026-08-31 模型路由修复：前端显式选择了模型时，必须走该模型对应的 Provider。
  // 之前的逻辑在"选中 Provider 未配置 Key"时静默回退到 resolveLlmProvider()，
  // 而 resolveLlmProvider() 以 MiniMax 为最高优先级，导致"选了 DeepSeek 却走 MiniMax 并超时"。
  // 现在显式模型 → 严格匹配；仅当未显式选择或模型无法识别时才环境兜底。
  let resolved: LlmProviderSelection
  const input = model?.trim()
  if (input) {
    const strict = resolveProviderForModelStrict(input)
    if (strict) {
      if (!isProviderAvailable(strict.provider)) {
        throw new Error(
          `所选模型 "${input}" 对应的 Provider "${strict.provider}" 未配置 API Key，无法调用（请检查 ${envKeyForProvider(strict.provider)}）`,
        )
      }
      resolved = strict
    } else {
      resolved = resolveLlmProvider()
    }
  } else {
    resolved = resolveLlmProvider()
  }

  const { provider, model: resolvedModel } = resolved

  // 2026-09-01 回退链总预算：主调用与全部回退候选共享一个 deadline（默认 timeoutMs × 2，
  // 可用 totalTimeoutMs 覆盖）。到点后通过 signal 中止在途请求、不再发起新候选，
  // 防 render-html 这类「150s × N 候选」最坏 ~600s 的无界串行等待。
  // 外部取消（signal）同样经此闸门传递：中止在途请求且不触发回退。
  const totalBudget = options.totalTimeoutMs ?? (options.timeoutMs ?? 60_000) * 2
  const callStartedAt = Date.now()
  const deadlineController = new AbortController()
  const deadlineId = setTimeout(() => deadlineController.abort(), totalBudget)
  const onExternalAbort = () => deadlineController.abort()
  if (externalSignal) {
    if (externalSignal.aborted) deadlineController.abort()
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true })
  }
  const dispatchOptions: CallLlmJsonOptions = { ...options, signal: deadlineController.signal }

  try {
    try {
      return await dispatchLlmJsonCall(provider, resolvedModel, dispatchOptions)
    } catch (primaryErr) {
      if (externalSignal?.aborted) throw new Error("请求已中止")
      // 输出形态缺陷：同配置重试一次（预算剩余过半才重试，防与 Job 级重试叠加）
      if (
        isOutputShapeError(primaryErr) &&
        !deadlineController.signal.aborted &&
        Date.now() - callStartedAt < totalBudget / 2
      ) {
        logger.warn("[llm-json] 输出形态缺陷（解析失败/空返回/超长），同配置重试一次", {
          provider,
          model: resolvedModel,
          stage: options.stage ?? "general",
          error: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        })
        return await dispatchLlmJsonCall(provider, resolvedModel, dispatchOptions)
      }
      throw primaryErr
    }
  } catch (primaryErr) {
    if (externalSignal?.aborted) throw new Error("请求已中止")
    // 2026-08-31 修复：移除「未显式选模型不回退」的限制。
    // 环境默认 Provider（resolveLlmProvider 的 MiniMax 优先）同样是单点——网络抖动时不会
    // 自动切到下一优先级的 DeepSeek/GLM，导致"AI 助手调用失败"。现统一启用跨 Provider 回退。
    if (!isTransientUpstreamError(primaryErr)) throw primaryErr
    // 2026-08-31 修复（单点回退）：旧逻辑只试 candidates[0]，首个回退候选也失败时
    // 直接抛主错误。现遍历全部候选直到成功，全部失败才抛主错误。
    const candidates = fallbackProviderCandidates(provider, options.stage ?? "general")
    if (candidates.length === 0) throw primaryErr

    let lastFallbackErr: unknown
    for (const fallback of candidates) {
      if (externalSignal?.aborted) throw new Error("请求已中止")
      // 总预算耗尽：不再发起新候选。在途候选被 deadline 中止时已抛出中文超时文案，
      // 直接沿用最后一个超时错误（比笼统的"总预算超时"更可定位）。
      if (deadlineController.signal.aborted) throw lastFallbackErr ?? primaryErr
      logger.warn(
        `[llm-fallback] Provider "${provider}" 瞬时故障，切换到 "${fallback.provider}" 重试`,
        {
          primaryProvider: provider,
          primaryModel: resolvedModel,
          fallbackProvider: fallback.provider,
          fallbackModel: fallback.model,
          stage: options.stage ?? "general",
          primaryError: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        },
      )
      try {
        return await dispatchLlmJsonCall(fallback.provider, fallback.model, dispatchOptions)
      } catch (fallbackErr) {
        lastFallbackErr = fallbackErr
        logger.error("[llm-fallback] 回退 Provider 失败，尝试下一候选", {
          fallbackProvider: fallback.provider,
          err: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
        })
      }
    }
    // 全部候选失败：保留 lastFallbackErr 便于后续排查扩展，当前与旧行为一致抛主错误
    void lastFallbackErr
    throw primaryErr
  } finally {
    clearTimeout(deadlineId)
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort)
  }
}

// ---- Anthropic 文本调用 ----

/**
 * 调用 Anthropic Messages API，返回模型输出的纯文本。
 */
export async function callAnthropicText(
  options: AnthropicTextOptions,
): Promise<string> {
  const {
    systemPrompt,
    userPrompt,
    model = DEFAULT_ANTHROPIC_MODEL,
    maxTokens = 4096,
    timeoutMs,
    signal,
  } = options

  const response = await anthropic.messages
    .create(
      {
        model,
        max_tokens: maxTokens,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      },
      {
        // 2026-09-01 回退链接入：SDK RequestOptions 支持 timeout + signal，
        // 超时/外部中止时立即中断请求，不再无限等待（此前无任何超时保护）。
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
        ...(signal ? { signal } : {}),
      },
    )
    .catch((err: unknown) => {
      // 错误归一化：SDK 错误挂 upstreamStatus（供 isTransientUpstreamError 识别 5xx 触发回退）；
      // 超时/中止统一翻译为中文超时文案（与各 fetch 型 Provider 对齐）。
      if (err instanceof Error) {
        const status = (err as Error & { status?: number }).status
        if (typeof status === "number") {
          Object.assign(err, { upstreamStatus: status })
        }
        if (
          err.name === "AbortError" ||
          err.name === "APIConnectionTimeoutError" ||
          err.name === "APIUserAbortError" ||
          /timed? ?out|abort/i.test(err.message)
        ) {
          throw new Error(
            `Anthropic 请求超时（${timeoutMs ? Math.round(timeoutMs / 1000) + " 秒未响应" : "连接超时"}）`,
          )
        }
      }
      throw err
    })

  const textBlock = response.content.find((b) => b.type === "text")
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Anthropic 未返回文本内容")
  }

  // Phase 2.5.3: 记录 token 使用统计
  recordLlmUsage(
    "anthropic",
    model,
    response.usage.input_tokens,
    response.usage.output_tokens,
  )

  return textBlock.text
}

// ---- Anthropic 结构化输出 ----

/** Anthropic 结构化输出调用参数 */
export interface AnthropicStructuredOptions {
  systemPrompt: string
  userPrompt: string
  /** JSON Schema 定义（output_config.format.schema） */
  schema: Record<string, unknown>
  /** 模型 ID，默认 claude-sonnet-4-6 */
  model?: string
  /** 最大 token 数，默认 4096 */
  maxTokens?: number
  /** 是否启用 adaptive thinking（评估/分析类任务推荐开启） */
  thinking?: boolean
  /** 超时毫秒，默认不限制（SDK 默认 10 分钟） */
  timeoutMs?: number
  /** 外部中止信号（调用方超时 / 取消） */
  signal?: AbortSignal
}

/**
 * 调用 Anthropic Messages API 的结构化输出（JSON Schema 模式）。
 *
 * —— 统一 hermes-suggestions / harness-llm / generate-spec 等
 *    需要结构化 JSON 输出的场景，消除各处重复的 anthropic.messages.create。
 *
 * @returns 已解析的 JSON 对象（经 parseJsonLoose 处理）
 */
export async function callAnthropicStructured(
  options: AnthropicStructuredOptions,
): Promise<unknown> {
  const {
    systemPrompt,
    userPrompt,
    schema,
    model = DEFAULT_ANTHROPIC_MODEL,
    maxTokens = 4096,
    thinking = false,
    timeoutMs,
    signal,
  } = options

  const response = await anthropic.messages
    .create(
      {
        model,
        max_tokens: maxTokens,
        ...(thinking ? { thinking: { type: "adaptive" as const } } : {}),
        output_config: {
          format: {
            type: "json_schema" as const,
            schema,
          },
        },
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      },
      {
        // 2026-09-01：与 callAnthropicText 对齐——支持 timeout + signal，
        // 调用方超时/取消时真正中断请求（此前无任何超时保护）。
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
        ...(signal ? { signal } : {}),
      },
    )
    .catch((err: unknown) => {
      // 超时/中止翻译为含「超时」的中文文案（isAbortError 类调用方依赖该关键字识别）；
      // SDK 错误挂 upstreamStatus 供瞬时故障判定。
      if (err instanceof Error) {
        const status = (err as Error & { status?: number }).status
        if (typeof status === "number") {
          Object.assign(err, { upstreamStatus: status })
        }
        if (
          err.name === "AbortError" ||
          err.name === "APIConnectionTimeoutError" ||
          err.name === "APIUserAbortError" ||
          /timed? ?out|abort/i.test(err.message)
        ) {
          throw new Error("Anthropic 请求超时或被中止")
        }
      }
      throw err
    })

  const textBlock = response.content.find((b) => b.type === "text")
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Anthropic 结构化输出未返回文本内容")
  }

  return parseJsonLoose(textBlock.text)
}

// ---- 上游错误映射 ----

/** 上游 API 错误码 → 友好 HTTP 状态码与信息 */
export interface UpstreamErrorInfo {
  status: number
  message: string
}

/** DeepSeek / OpenAI 兼容上游错误分类（路由层复用，与 Anthropic 对齐友好降级） */
export function classifyUpstreamError(httpStatus: number): UpstreamErrorInfo {
  if (httpStatus === 401) {
    return { status: 503, message: "AI 服务密钥配置有误，请联系管理员" }
  }
  if (httpStatus === 429) {
    return { status: 429, message: "AI 服务暂时繁忙，请 30 秒后重试" }
  }
  if (httpStatus >= 500) {
    return { status: 503, message: "AI 上游服务故障，请稍后重试" }
  }
  return { status: 502, message: `AI 服务请求失败 (${httpStatus})` }
}

// ---- 共享流式调用 ----

/**
 * 流式对话消息。
 *
 * role 除标准 user/assistant/system 外，还支持 "tool"（OpenAI tool_calls 结果回传）。
 * content 在 tool 角色下承载工具结果 JSON 字符串。
 *
 * P0 扩展（2026-07-24）：content 支持多模态数组（OpenAI 兼容格式），
 * 用于向多模态模型（如 MiniMax-M3）传递图片。动态浏览器 screenshot 工具
 * 返回的截图通过此机制传递给 AI，使其能真正"看见"页面视觉内容。
 */
/** 多模态 content 部分（OpenAI 兼容格式） */
export type StreamMessageContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

export interface StreamMessage {
  role: string
  /** 纯文本（string）或多模态数组（图片+文本）。tool 角色下只能是 string。 */
  content: string | StreamMessageContentPart[]
  /** OpenAI 兼容：assistant 消息上承载 tool_calls 数组（回传给 LLM 时用） */
  tool_calls?: Array<{
    id: string
    type: "function"
    function: { name: string; arguments: string }
  }>
  /** OpenAI 兼容：tool 角色消息上必填，关联的 tool_call_id */
  tool_call_id?: string
  /** Anthropic 兼容：assistant 消息上承载 tool_use blocks */
  content_blocks?: Array<
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: unknown }
  >
}

/**
 * OpenAI 兼容 tool 定义（DeepSeek 使用此格式）。
 */
export interface ChatToolDefinition {
  type: "function"
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/**
 * LLM 返回的 tool_call（已累计 arguments 字符串）。
 *
 * provider=deepseek 时 id/type/function 字段对齐 OpenAI 格式；
 * provider=anthropic 时 name=input 对齐 Anthropic tool_use block。
 */
export interface ChatToolCall {
  id: string
  /** 工具名（navigate / screenshot / extract_text / click） */
  name: string
  /** 已解析的工具参数对象（JSON.parse 后） */
  arguments: Record<string, unknown>
  /** 原始 arguments 字符串（用于回传给 LLM） */
  rawArguments: string
}

/** 流式调用参数 */
export interface OpenChatStreamOptions {
  /** Provider */
  provider: LlmProvider
  /** 模型 ID */
  model: string
  /** 系统提示词 */
  system: string
  /** 对话历史 */
  messages: StreamMessage[]
  /** 最大生成 token 数，默认 2048 */
  maxTokens?: number
  /** 可选：注入 tools 定义，启用 function calling */
  tools?: ChatToolDefinition[]
  /**
   * 可选：tool_calls 完成回调。
   *
   * 当 LLM 返回 tool_calls（DeepSeek/OpenAI）或 tool_use（Anthropic）时触发。
   * 调用方应在回调内执行工具，把结果作为 role="tool" 消息追加到 messages，
   * 然后再次调用 openChatStream 形成闭环。
   *
   * 返回值：调用方返回工具执行结果字符串（用于内部审计/日志），可不返回。
   */
  onToolCall?: (toolCalls: ChatToolCall[]) => void | Promise<void | string>
  /**
   * 外部中止信号（2026-09-01）：客户端断开/点停止时中止上游流式请求，
   * 停止继续生成与计费（此前流式 fetch 无任何 signal/超时，上游挂死则永久悬挂）。
   */
  signal?: AbortSignal
}

/** 文本增量回调：每收到一个 text delta 即调用 */
export type TextDeltaCallback = (text: string, isReasoning?: boolean) => void | Promise<void>

interface MockStreamArgs {
  provider: string
  model: string
  messages: StreamMessage[]
  onDelta: TextDeltaCallback
}

async function streamMockShared({
  provider,
  model,
  messages,
  onDelta,
}: MockStreamArgs): Promise<void> {
  const lastUserMsg = messages[messages.length - 1]?.content || ""
  const mockText = `✨ **[ORRIX 开发环境 Mock 降级模式]** ✨

您好！由于系统目前没有配置 \`${provider.toUpperCase()}_API_KEY\`，为了保证您的使用体验不中断，系统已自动切换至本地虚拟智能体模式。

您刚才发送的内容是：
> "${lastUserMsg}"

**为了启用真实的大模型能力，请完成以下步骤：**
1. 在项目根目录的 \`.env\` 文件中添加密钥：
   \`\`\`env
   DEEPSEEK_API_KEY="您的 DeepSeek API 密钥"
   # 或
   ANTHROPIC_API_KEY="您的 Claude API 密钥"
   \`\`\`
2. 保存并重启开发服务后，重新发送消息即可生效。

目前我只能作为回显机器人为您提供开发调试参考，感谢您的理解！`

  const words = mockText.split("")
  for (const char of words) {
    await onDelta(char)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/**
 * 各 provider 单次输出的 max_tokens 硬上限（2026-11-03）。
 * 上游（chat-route-service 交付意图抬额 16384）可能传入超过 provider API 限制的值；
 * OpenAI 兼容端点对 max_tokens 超限直接 400（如 deepseek-chat 上限 8192），导致整次对话失败。
 * 统一在 openChatStream 入口钳制：只降不升，不影响未超限的调用。
 */
const PROVIDER_MAX_OUTPUT_TOKENS: Record<string, number> = {
  deepseek: 8192,
  anthropic: 16384,
  minimax: 16384,
  zai: 32768, // 2026-11-03：glm-5.3 常思考模型 reasoning 计入 max_tokens，交付型长文档需 32k（GLM 支持 96k 输出）
  moonshot: 16384,
  openai: 16384,
  gemini: 16384,
};

/** 按 provider 钳制输出上限（纯函数，便于单测） */
export function clampMaxTokensForProvider(provider: string, maxTokens: number): number {
  const cap = PROVIDER_MAX_OUTPUT_TOKENS[provider];
  return cap ? Math.min(maxTokens, cap) : maxTokens;
}

/**
 * 打开 LLM 流式对话，按 Provider 分流式分支，通过统一回调推送文本增量。
 * —— 将 DeepSeek SSE 透传与 Anthropic messages.stream 收敛为同一接口，
 *    供 chat / workflow-generator / 后续流式端点复用，避免重复绕过共享层。
 *
 * tools 闭环（Phase 5.7）：
 *  - 当 options.tools 非空且 LLM 返回 tool_calls 时，本函数不直接执行工具，
 *    而是通过 options.onToolCall 回调把 tool_calls 推给调用方。
 *  - 调用方（chat-handler）在回调内执行工具，把结果作为 role="tool" 消息追加，
 *    然后再次调用 openChatStream 形成闭环（最多 5 次由调用方控制）。
 *  - 本函数单次调用只处理一轮 LLM 响应（纯文本 或 tool_calls）。
 *
 * @throws 上游错误时抛出（包含 UpstreamErrorInfo 的 detail）
 */
export async function openChatStream(
  options: OpenChatStreamOptions,
  onDelta: TextDeltaCallback,
): Promise<void> {
  const { provider, model, system, messages, maxTokens = 2048, tools, onToolCall, signal } = options
  const safeMaxTokens = clampMaxTokensForProvider(provider, maxTokens)

  // 检查对应的 API Key 是否存在，若不可用则进行打字机形式 Mock 回显，防止报错导致 Failed to fetch
  if (!isProviderAvailable(provider)) {
    await streamMockShared({ provider, model, messages, onDelta })
    return
  }

  try {
    if (provider === "anthropic") {
      await streamAnthropicShared({ model, system, messages, maxTokens: safeMaxTokens, onDelta, tools, onToolCall, signal })
      return
    }

    if (provider === "minimax") {
      const minimaxKey = process.env.MINIMAX_API_KEY
      if (!minimaxKey) {
        throw new Error("MINIMAX_API_KEY 未配置")
      }
      await streamOpenAICompatShared({
        endpoint: MINIMAX_CHAT_URL,
        apiKey: minimaxKey,
        providerName: "MiniMax",
        model,
        system,
        messages,
        maxTokens: safeMaxTokens,
        onDelta,
        tools,
        onToolCall,
        signal,
      })
      return
    }

    if (provider === "zai") {
      const zhipuKey = process.env.ZHIPU_API_KEY
      if (!zhipuKey) {
        throw new Error("ZHIPU_API_KEY 未配置")
      }
      await streamOpenAICompatShared({
        endpoint: ZHIPU_CHAT_URL,
        apiKey: zhipuKey,
        providerName: "Z.AI",
        model,
        system,
        messages,
        maxTokens: safeMaxTokens,
        onDelta,
        tools,
        onToolCall,
        signal,
      })
      return
    }

    if (provider === "moonshot") {
      const moonshotKey = process.env.MOONSHOT_API_KEY
      if (!moonshotKey) {
        throw new Error("MOONSHOT_API_KEY 未配置")
      }
      await streamOpenAICompatShared({
        endpoint: MOONSHOT_CHAT_URL,
        apiKey: moonshotKey,
        providerName: "Moonshot",
        model,
        system,
        messages,
        maxTokens: safeMaxTokens,
        onDelta,
        tools,
        onToolCall,
        temperature: 1.0,
        signal,
      })
      return
    }

    // 默认 DeepSeek（OpenAI 兼容）
    const deepseekKey = process.env.DEEPSEEK_API_KEY
    if (!deepseekKey) {
      throw new Error("DEEPSEEK_API_KEY 未配置")
    }
    await streamOpenAICompatShared({
      endpoint: DEEPSEEK_CHAT_URL,
      apiKey: deepseekKey,
      providerName: "DeepSeek",
      model,
      system,
      messages,
      maxTokens: safeMaxTokens,
      onDelta,
      tools,
      onToolCall,
      signal,
    })
  } catch (err) {
    // 诊断（2026-07-23）：记录真实错误到日志，避免 Mock 降级消息误导调试
    // 关键修复（2026-07-24）：
    //   1. 改用字符串拼接，避免 Next.js 日志序列化把对象输出为 {}
    //   2. dev 模式下不再 Mock 降级（Mock 降级会掩盖真实错误，导致反复出现），
    //      而是把真实错误通过 onDelta 推给前端，让用户和开发者看到实际错误
    //   3. 只有在 isProviderAvailable 返回 false 时才走 Mock（第 750 行的检查）
    // 关键修复（2026-08-06）：
    //   4. 始终 throw err（不再在 dev 模式下吞掉错误），使调用方（chat-handler）
    //      能捕获错误并实现 provider 降级（MiniMax→DeepSeek）。
    //      chat-handler 的外层 try-catch 会把错误推给前端，用户体验不受影响。
    const errMsg = err instanceof Error ? err.message : String(err)
    const errStack = err instanceof Error ? err.stack?.split("\n").slice(0, 5).join(" | ") : undefined
    console.error(`[openChatStream] LLM 调用失败: provider=${provider}, model=${model}, error=${errMsg}` + (errStack ? `, stack=${errStack}` : ""))
    throw err
  }
}

// ---- OpenAI 兼容流式（SSE 透传，DeepSeek / MiniMax 共用） ----

interface OpenAICompatStreamArgs {
  /** API 端点（如 https://api.deepseek.com/v1/chat/completions） */
  endpoint: string
  /** API Key */
  apiKey: string
  /** Provider 名称（用于错误消息） */
  providerName: string
  model: string
  system: string
  messages: StreamMessage[]
  maxTokens: number
  onDelta: TextDeltaCallback
  tools?: ChatToolDefinition[]
  onToolCall?: (toolCalls: ChatToolCall[]) => void | Promise<void | string>
  /** 采样温度，moonshot 要求 temperature=1 */
  temperature?: number
  /**
   * 外部中止信号（客户端断开/停止 → 中止上游流）。
   * 稳定性加固（2026-09-03）：未传入时默认 10 分钟整体超时 —— 此前无 signal 时
   * 上游端点 stall 会无限占用 SSE 连接与 serverless 并发。
   */
  signal?: AbortSignal
}

/**
 * OpenAI 兼容 tool_calls delta 累积器。
 *
 * DeepSeek 流式返回 tool_calls 时，arguments 字符串会跨多个 chunk 分片到达。
 * 用 index 主键累积，流结束后统一回调 onToolCall。
 */
function accumulateDeepSeekToolCalls(
  acc: Map<number, { id: string; name: string; argumentsStr: string }>,
  deltaToolCalls: Array<{
    index: number
    id?: string
    function?: { name?: string; arguments?: string }
  }>,
): void {
  for (const tc of deltaToolCalls) {
    const idx = tc.index
    const existing = acc.get(idx) ?? { id: "", name: "", argumentsStr: "" }
    if (tc.id) existing.id = tc.id
    if (tc.function?.name) existing.name = tc.function.name
    if (tc.function?.arguments) existing.argumentsStr += tc.function.arguments
    acc.set(idx, existing)
  }
}

/**
 * 把累积后的 tool_calls 转换为 ChatToolCall[] 并触发回调。
 * 解析失败的 arguments 会保留 rawArguments，arguments 为空对象。
 */
async function flushDeepSeekToolCalls(
  acc: Map<number, { id: string; name: string; argumentsStr: string }>,
  onToolCall: (toolCalls: ChatToolCall[]) => void | Promise<void | string>,
): Promise<void> {
  if (acc.size === 0) return
  const toolCalls: ChatToolCall[] = []
  for (const item of Array.from(acc.entries()).sort((a, b) => a[0] - b[0])) {
    const { id, name, argumentsStr } = item[1]
    if (!id || !name) continue
    let parsedArgs: Record<string, unknown> = {}
    try {
      parsedArgs = argumentsStr ? JSON.parse(argumentsStr) : {}
    } catch {
      // arguments 不完整或非法时保留 raw，调用方决定是否容错
    }
    toolCalls.push({
      id,
      name,
      arguments: parsedArgs,
      rawArguments: argumentsStr,
    })
  }
  if (toolCalls.length > 0) {
    await onToolCall(toolCalls)
  }
}

async function streamOpenAICompatShared({
  endpoint,
  apiKey,
  providerName,
  model,
  system,
  messages,
  maxTokens,
  onDelta,
  tools,
  onToolCall,
  temperature: streamTemperature,
  signal,
}: OpenAICompatStreamArgs): Promise<void> {
  // 构造请求体：tools 存在时附加 tools + tool_choice=auto，
  // 并把 messages 中的 tool_calls / tool_call_id / role="tool" 透传（回传给 LLM）
  //
  // P0 防护（2026-07-24）：全面修复空 content 导致 API 校验失败问题。
  //   错误现象："messages.N.content Too small: expected string to have >=1 characters"
  //   根因：某些 OpenAI 兼容 API（MiniMax/DeepSeek）的 Zod 校验要求
  //         content 必须是 string 类型且 >=1 字符，空字符串 "" 或 null 均被拒绝。
  //   防护策略：在发送前对所有消息的 content 做非空兜底，确保永不为空。
  //
  // P0 多模态扩展（2026-07-24）：content 支持多模态数组（StreamMessageContentPart[]）。
  //   当 content 是数组时，直接透传给 API（OpenAI 兼容多模态格式），
  //   用于向 MiniMax-M3 等多模态模型传递图片（如浏览器截图）。
  //   当 content 是字符串时，做非空兜底。
  const resolveTemperature = streamTemperature ?? 0.7
  // DeepSeek 模型名归一化（最后一道兜底）：确保历史退役名 / 错误大小写不触发上游 400。
  // 仅对 DeepSeek 生效；MiniMax / Z.AI / Moonshot 沿用原 model 名。
  const apiModel = providerName.toLowerCase() === "deepseek" ? toDeepSeekApiModel(model) : model
  const ensureNonEmptyContent = (c: unknown): string => {
    if (typeof c === "string" && c.length > 0) return c
    // 空 content 占位符（不用空格 " "，避免被某些 API 的 trim 逻辑过滤）
    return "."
  }

  const body: Record<string, unknown> = {
    model: apiModel,
    max_tokens: maxTokens,
    temperature: resolveTemperature,
    stream: true,
    // 请求上游在流末尾下发真实 token 用量帧（OpenAI 兼容规范）。
    // 仅 DeepSeek / Moonshot 确认支持 stream_options.include_usage；
    // Z.AI GLM 不接受该字段（会 400），MiniMax 未确认故跳过（其末帧通常自带 usage），
    // 避免未知字段被严格校验拒绝、破坏既有流式链路。
    ...(["deepseek", "moonshot"].includes(providerName.toLowerCase())
      ? { stream_options: { include_usage: true } }
      : {}),
    // GLM-5.3 标准版修复（2026-11-03）：该模型始终思考（不支持 disabled，上游 400 code 1210），
    // 且 z.ai 将 reasoning token 计入 max_tokens——真实验证中 16384 交付预算几乎全被思考文本
    // 烧光（Style A 纯思考未落笔、Style B 刚进 HTML 即截断触发救捞）。
    // 改用最低思考档 thinking.effort=low，把预算尽量留给正文 HTML；flash 等其他 zai 模型不受影响。
    ...(providerName.toLowerCase() === "z.ai" && model === "glm-5.3"
      ? { thinking: { type: "enabled" as const, effort: "low" as const } }
      : {}),
    messages: [
      { role: "system", content: ensureNonEmptyContent(system) },
      ...messages.map((m) => {
        // role="tool" 的消息需要带 tool_call_id，content 是工具结果（string）
        if (m.role === "tool" && m.tool_call_id) {
          return { role: "tool", content: ensureNonEmptyContent(m.content), tool_call_id: m.tool_call_id }
        }
        // assistant 消息可能携带 tool_calls（上一轮 LLM 返回的，回传给 LLM 维持上下文）
        // 注意：content 不能为 null，某些 API 要求必须是 string 类型且 >=1 字符
        if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
          return { role: "assistant", content: ensureNonEmptyContent(m.content), tool_calls: m.tool_calls }
        }
        // 多模态消息：content 是数组（含 image_url），直接透传给多模态模型
        if (Array.isArray(m.content)) {
          return { role: m.role, content: m.content }
        }
        // 普通文本消息
        return { role: m.role, content: ensureNonEmptyContent(m.content) }
      }),
    ],
  }
  if (tools && tools.length > 0) {
    body.tools = tools
    body.tool_choice = "auto"
  }

  // 稳定性修复（2026-09-03）：流式请求兜底 10 分钟整体超时（流式补全可能较长，
  // 不沿用非流式路径的 120s）；调用方显式 signal（如客户端断连）优先。
  const streamSignal = signal ?? AbortSignal.timeout(600_000)

  // 稳定性修复（2026-11-04）：429/5xx 在首字节前可安全重试——限流/瞬断时自动退避重试，
  // 不再直接把 "AI 服务暂时繁忙" 抛给用户。仅重试请求阶段错误（流已开始则绝不重试）。
  // 最多 3 次重试（2026-11-07：DeepSeek 上游 500 呈间歇性，实测 3 次采样 1 次 500；
  // 2 次重试仍有约 3% 概率连续命中，用户侧表现为「已收到…→ 处理失败」）。
  // 优先尊重 Retry-After，否则指数退避 3s/6s/10s + ±20% 抖动（避免多实例同步重试）。
  const STREAM_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])
  const STREAM_MAX_RETRIES = 3
  let res: Response | null = null
  for (let attempt = 0; ; attempt++) {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: streamSignal,
    })
    if (res.ok || !STREAM_RETRYABLE_STATUSES.has(res.status) || attempt >= STREAM_MAX_RETRIES) break
    const retryAfterSec = Number(res.headers.get("retry-after"))
    const baseDelayMs = 3000 * (attempt + 1) + (attempt >= 2 ? 1000 : 0) // 3s / 6s / 10s
    const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.min(Math.max(retryAfterSec * 1000, 3000), 30_000)
      : baseDelayMs + Math.round(baseDelayMs * 0.2 * Math.random())
    console.warn(
      `[streamOpenAICompat] ${providerName} ${res.status}（第 ${attempt + 1}/${STREAM_MAX_RETRIES} 次重试，${Math.round(delayMs / 1000)}s 后）`,
    )
    // 释放挂起的响应体（防止连接泄漏），退避后重试
    await res.body?.cancel().catch(() => {})
    await new Promise((r) => setTimeout(r, delayMs))
  }
  if (!res!.ok) {
    const errRes = res!
    const errBody = await errRes.text().catch(() => "")
    console.error(`[streamOpenAICompat] ${providerName} API 错误 ${errRes.status}:`, errBody.slice(0, 1000))
    console.error(`[streamOpenAICompat] 请求消息概要:`, JSON.stringify((body.messages as Array<{ role?: string; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown }>)?.map((m) => ({ role: m.role, contentType: Array.isArray(m.content) ? `array[${m.content.length}]` : typeof m.content, hasToolCalls: !!m.tool_calls, toolCallId: m.tool_call_id }))))
    const classified = classifyUpstreamError(errRes.status)
    // 把上游原始错误体拼进消息（如 "model not exist"），便于区分模型名错/模型未开通/额度问题，
    // 避免用户只看到笼统的 "AI 服务请求失败 (404)"。
    throw Object.assign(new Error(`${providerName}: ${classified.message} (${errRes.status}) ${errBody.slice(0, 200)}`), {
      upstreamStatus: errRes.status,
      upstreamBody: errBody.slice(0, 500),
      classified,
    })
  }

  if (!res.body) {
    throw new Error(`${providerName} 响应流为空`)
  }

  // 流式真实用量跟踪（usage 帧捕获 → finally 统一落库）
  const streamStartedAt = Date.now()
  let usagePromptTokens = 0
  let usageCompletionTokens = 0
  const finalizeStreamUsage = () => {
    if (usagePromptTokens > 0 || usageCompletionTokens > 0) {
      recordLlmUsage(
        providerName.toLowerCase(),
        apiModel,
        usagePromptTokens,
        usageCompletionTokens,
        Date.now() - streamStartedAt,
      )
    }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  // 行缓冲：保留跨 chunk 的不完整行，避免 TCP 切包时 JSON.parse 失败丢失 token
  // 修复前：chunk.split("\n") 无缓冲，切包时 data: {...} 行被拆成两半，两半都 JSON.parse 失败被静默丢弃
  // 修复后：与 sse-parser.ts 一致，buffer += chunk; lines = buffer.split("\n"); buffer = lines.pop()
  let lineBuffer = ""
  // tool_calls 累积器：流式 delta 分片到达，结束后统一 flush
  const toolCallAcc = new Map<number, { id: string; name: string; argumentsStr: string }>()

  // 上游流 idle 看门狗（2026-11-05）：连续 STREAM_IDLE_TIMEOUT_MS 无任何上游帧
  // （含 reasoning delta）判定为僵死流（上游限流 stall / 连接半开），主动断开并抛错
  // —— 此前客户端连着时 signal 无超时，僵死流永久挂起（服务端无日志、前端收不到任何
  // 帧被判死连接 → 整轮重发 → 级联限流）。Fast-fail（AGENTS.md §3.5 v3.11）优于挂死。
  const STREAM_IDLE_TIMEOUT_MS = Number(process.env.LLM_STREAM_IDLE_TIMEOUT_MS ?? 120_000)
  const idleRejection = new Error(
    `${providerName} 上游流超过 ${Math.round(STREAM_IDLE_TIMEOUT_MS / 1000)}s 无任何帧（疑似上游限流 stall 或连接半开），已主动断开`,
  )

  try {
    while (true) {
      // idle 看门狗：read 与定时器竞速，超时未收到任何帧 → 抛错 fail-fast
      // （不能依赖 reader.cancel(reason)——fetch 流 cancel 后 read 以 done:true 结束，
      //  僵死会被误判成「正常完成」而静默交付半截内容）
      let idleTimer: ReturnType<typeof setTimeout> | null = null
      const idle = STREAM_IDLE_TIMEOUT_MS > 0
        ? new Promise<never>((_, reject) => {
            idleTimer = setTimeout(() => reject(idleRejection), STREAM_IDLE_TIMEOUT_MS)
          })
        : null
      const readPromise = reader.read()
      // idle 胜出时落败的 read promise 稍后以 abort/reject 结算，挂接兜底防 unhandled rejection
      readPromise.catch(() => {})
      let readResult: Awaited<typeof readPromise>
      try {
        readResult = idle
          ? await Promise.race([readPromise, idle])
          : await readPromise
      } finally {
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
      }
      const { done, value } = readResult
      if (done) break

      lineBuffer += decoder.decode(value, { stream: true })
      const lines = lineBuffer.split("\n")
      // 保留最后一个不完整行到下一轮（可能是被 TCP 切开的半行）
      lineBuffer = lines.pop() ?? ""

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || !trimmed.startsWith("data: ")) continue

        const data = trimmed.slice(6)
        if (data === "[DONE]") {
          // 流结束前 flush tool_calls
          if (onToolCall && toolCallAcc.size > 0) {
            await flushDeepSeekToolCalls(toolCallAcc, onToolCall)
          }
          return
        }

        try {
          const parsed = JSON.parse(data)
          // 捕获 usage 帧（开启 stream_options.include_usage 后上游在流尾回传真实用量）
          if (parsed.usage) {
            usagePromptTokens = parsed.usage.prompt_tokens ?? usagePromptTokens
            usageCompletionTokens = parsed.usage.completion_tokens ?? usageCompletionTokens
          }
          const choice = parsed.choices?.[0]
          const delta = choice?.delta
          if (delta) {
            if (delta.reasoning_content) {
              await onDelta(delta.reasoning_content, true)
            }
            if (delta.content) {
              await onDelta(delta.content, false)
            }
            // 累积 tool_calls 分片（不立即回调，等流结束统一 flush）
            if (delta.tool_calls && onToolCall) {
              console.log(`[streamOpenAICompat] 收到 tool_calls 分片: ${JSON.stringify(delta.tool_calls).slice(0, 200)}`)
              accumulateDeepSeekToolCalls(toolCallAcc, delta.tool_calls)
            }
          }
          // 捕获 finish_reason（MiniMax-M3 可能通过 finish_reason=tool_calls 结束，
          // 此时 delta 可能为空，必须在 if(delta) 块外检查）
          const fr = choice?.finish_reason
          if (fr === "tool_calls") {
            console.log(`[streamOpenAICompat] 收到 finish_reason=tool_calls，立即 flush（acc.size=${toolCallAcc.size}）`)
            if (onToolCall && toolCallAcc.size > 0) {
              await flushDeepSeekToolCalls(toolCallAcc, onToolCall)
            }
          }
        } catch {
          // 跳过解析失败的中间帧
        }
      }
    }

    // 处理缓冲区中剩余的最后一行（流结束时可能仍有未处理的完整行）
    const lastLine = lineBuffer.trim()
    if (lastLine.startsWith("data: ")) {
      const data = lastLine.slice(6)
      if (data !== "[DONE]") {
        try {
          const parsed = JSON.parse(data)
          // 缓冲残帧同样尝试捕获 usage（上游把用量放最后一帧时的兜底）
          if (parsed.usage) {
            usagePromptTokens = parsed.usage.prompt_tokens ?? usagePromptTokens
            usageCompletionTokens = parsed.usage.completion_tokens ?? usageCompletionTokens
          }
          const delta = parsed.choices?.[0]?.delta
          if (delta) {
            if (delta.reasoning_content) {
              await onDelta(delta.reasoning_content, true)
            }
            if (delta.content) {
              await onDelta(delta.content, false)
            }
            // 处理最后一帧中的 tool_calls 分片
            if (delta.tool_calls && onToolCall) {
              accumulateDeepSeekToolCalls(toolCallAcc, delta.tool_calls)
            }
          }
        } catch {
          // 跳过解析失败的最后一帧
        }
      }
      // 缓冲区处理完毕后 flush tool_calls
      if (onToolCall && toolCallAcc.size > 0) {
        await flushDeepSeekToolCalls(toolCallAcc, onToolCall)
      }
    }
  } finally {
    reader.releaseLock()
    finalizeStreamUsage()
  }
}

// ---- Anthropic 共享流式（SDK messages.stream） ----

interface AnthropicStreamArgs {
  model: string
  system: string
  messages: StreamMessage[]
  maxTokens: number
  onDelta: TextDeltaCallback
  tools?: ChatToolDefinition[]
  onToolCall?: (toolCalls: ChatToolCall[]) => void | Promise<void | string>
  /** 外部中止信号（客户端断开/停止 → 中止上游流式请求） */
  signal?: AbortSignal
}

async function streamAnthropicShared({
  model,
  system,
  messages,
  maxTokens,
  onDelta,
  tools,
  onToolCall,
  signal,
}: AnthropicStreamArgs): Promise<void> {
  if (!isProviderAvailable("anthropic")) {
    throw new Error("ANTHROPIC_API_KEY 未配置")
  }

  // Anthropic 消息构造：支持 text + tool_use + tool_result 多块内容
  // - role="user"/"assistant" 普通消息：转 text block
  // - role="assistant" + content_blocks（上一轮 tool_use）：透传 blocks
  // - role="tool"（工具结果）：转 user 角色的 tool_result block
  const anthropicMessages = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      // 工具结果消息 → user 角色的 tool_result block
      if (m.role === "tool" && m.tool_call_id) {
        return {
          role: "user" as const,
          content: [
            {
              type: "tool_result",
              tool_use_id: m.tool_call_id,
              content: m.content,
            },
          ],
        }
      }
      // 上一轮 assistant 携带 tool_use blocks
      if (m.role === "assistant" && m.content_blocks && m.content_blocks.length > 0) {
        return {
          role: "assistant" as const,
          content: m.content_blocks,
        }
      }
      // 普通文本消息
      return {
        role: m.role as "user" | "assistant",
        content: m.content,
      }
    })

  // 构造 stream 参数
  const streamParams: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    system,
    messages: anthropicMessages,
  }
  // 注入 tools（Anthropic 格式：[{ name, description, input_schema }]）
  if (tools && tools.length > 0) {
    streamParams.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }))
  }

  const stream = anthropic.messages.stream(
    streamParams as Parameters<typeof anthropic.messages.stream>[0],
    // 2026-09-01：客户端断开/停止时中止上游流（SDK RequestOptions 支持 signal）
    ...(signal ? [{ signal }] : []),
  )

  // 累积 tool_use blocks（Anthropic 在 content_block_stop 事件给出完整 tool_use）
  const pendingToolCalls: ChatToolCall[] = []

  // 真实 token 用量捕获：message_start 给 input_tokens，message_delta 给累计 output_tokens
  const anthropicStreamStartedAt = Date.now()
  let anthropicInputTokens = 0
  let anthropicOutputTokens = 0

  for await (const event of stream) {
    if (event.type === "message_start") {
      anthropicInputTokens = event.message.usage?.input_tokens ?? 0
    } else if (event.type === "message_delta") {
      anthropicOutputTokens = Math.max(anthropicOutputTokens, event.usage.output_tokens ?? 0)
    } else if (event.type === "content_block_delta" && event.delta) {
      if (event.delta.type === "text_delta" && event.delta.text) {
        await onDelta(event.delta.text, false)
      } else if (event.delta.type === "thinking_delta") {
        const thinking = (event.delta as { thinking?: string }).thinking
        if (thinking) {
          await onDelta(thinking, true)
        }
      }
    } else if (event.type === "content_block_stop" && onToolCall) {
      // content_block_stop 时 block 已完整，检查是否为 tool_use
      const block = (event as { content_block?: { type: string; id?: string; name?: string; input?: unknown } }).content_block
      if (block?.type === "tool_use" && block.id && block.name) {
        pendingToolCalls.push({
          id: block.id,
          name: block.name,
          arguments: (block.input as Record<string, unknown>) ?? {},
          rawArguments: JSON.stringify(block.input ?? {}),
        })
      }
    }
  }

  // 流结束：落库真实用量（recordLlmUsage 内部按上下文持久化到 ModelUsageRecord）
  recordLlmUsage(
    "anthropic",
    model,
    anthropicInputTokens,
    anthropicOutputTokens,
    Date.now() - anthropicStreamStartedAt,
  )

  // 流结束后 flush tool_calls
  if (onToolCall && pendingToolCalls.length > 0) {
    await onToolCall(pendingToolCalls)
  }
}
