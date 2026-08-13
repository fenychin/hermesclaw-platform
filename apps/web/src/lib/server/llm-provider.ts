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

// ---- LLM Token 使用统计（Phase 2.5.3）----

/**
 * P3-3.3 修复(2026-07-17): 单次 LLM 调用的 token 使用明细。
 * 由 callDeepSeekText / callDeepSeekJson 解析 OpenAI 兼容 usage 字段后回传给调用方,
 * 供 deep-research-engine 等需要按调用累计真实 token 的场景使用。
 */
export interface LlmTokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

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
 */
export function recordLlmUsage(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
): void {
  llmUsageStats.totalCalls++
  llmUsageStats.totalInputTokens += inputTokens
  llmUsageStats.totalOutputTokens += outputTokens
  llmUsageStats.totalTokens += inputTokens + outputTokens
  llmUsageStats.callsByProvider[provider] = (llmUsageStats.callsByProvider[provider] || 0) + 1
  llmUsageStats.callsByModel[model] = (llmUsageStats.callsByModel[model] || 0) + 1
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

/** LLM Provider 标识（M11.2 #11 扩展 openai/gemini 占位） */
export type LlmProvider = "anthropic" | "deepseek" | "openai" | "gemini"

// 校验 LlmProvider 必须可被赋值给 ModelProvider (Assignable)
const _assert: LlmProvider extends ModelProvider ? true : never = true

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
  /** 模型 ID，默认 deepseek-chat */
  model?: string
  /** 最大 token 数，默认 4096 */
  maxTokens?: number
  /** 采样温度，默认 0.4 */
  temperature?: number
  /**
   * P3-3.3 修复(2026-07-17): 单次调用 token 使用回调。
   * DeepSeek API 返回 usage 字段时触发, 供调用方累计真实 token 消耗
   * (替代 deep-research-engine 旧版用 maxTokens 估算的做法)。
   * 未传则不回调, 不影响现有调用方。
   */
  onUsage?: (usage: LlmTokenUsage) => void
}

/** Anthropic 文本调用参数 */
export interface AnthropicTextOptions {
  systemPrompt: string
  userPrompt: string
  /** 模型 ID，默认 claude-sonnet-4-6 */
  model?: string
  /** 最大 token 数，默认 4096 */
  maxTokens?: number
}

// ---- Provider 选择 ----

export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6"
export const DEFAULT_DEEPSEEK_MODEL = "deepseek-chat"

/** DeepSeek Chat API 端点（OpenAI 兼容） */
const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/v1/chat/completions"

/**
 * 某个 Provider 的 API Key 是否已配置。
 * 统一 key 可用性判定，供 resolveLlmProvider / model-router 等复用，
 * 避免在多处重复 process.env 检查。
 */
export function isProviderAvailable(provider: LlmProvider): boolean {
  if (provider === "anthropic") return Boolean(process.env.ANTHROPIC_API_KEY?.trim())
  if (provider === "deepseek") return Boolean(process.env.DEEPSEEK_API_KEY?.trim())
  // M11.2 #11: openai / gemini 占位——返回 env 配置状态即可，实际调用路径尚未接入。
  if (provider === "openai") return Boolean(process.env.OPENAI_API_KEY?.trim())
  if (provider === "gemini") return Boolean(process.env.GEMINI_API_KEY?.trim())
  return false
}

/** 各 Provider 默认模型 ID 映射 */
const DEFAULT_MODEL: Record<LlmProvider, string> = {
  anthropic: DEFAULT_ANTHROPIC_MODEL,
  deepseek: DEFAULT_DEEPSEEK_MODEL,
  openai: "gpt-4o-mini",
  gemini: "gemini-1.5-flash",
}

/** 各 Provider 最大上下文窗口（tokens，估算）。openai/gemini 占位值参考文档。 */
const MAX_CONTEXT: Record<LlmProvider, number> = {
  anthropic: 200_000,
  deepseek: 64_000,
  openai: 128_000,
  gemini: 1_000_000,
}

/**
 * 返回所有 Provider 元数据列表（供 /api/models 路由展示）。
 *
 * 不抛异常；openai/gemini 标记为 stub（status="stub"），调用方应据此降级。
 */
export function listLlmProviders(): LlmProviderMeta[] {
  return (["anthropic", "deepseek", "openai", "gemini"] as LlmProvider[]).map((id) => ({
    id,
    displayName:
      id === "anthropic" ? "Anthropic Claude"
      : id === "deepseek" ? "DeepSeek"
      : id === "openai" ? "OpenAI"
      : "Google Gemini",
    available: isProviderAvailable(id),
    maxContextWindow: MAX_CONTEXT[id],
    defaultModel: DEFAULT_MODEL[id],
    status: id === "anthropic" || id === "deepseek" ? "active" : "stub",
  }))
}

/**
 * 统一 LLM Provider 选择逻辑（与 harness-llm.ts 策略一致）
 *
 * 优先级：
 *   1. HARNESS_LLM_PROVIDER 环境变量显式覆盖
 *   2. ANTHROPIC_API_KEY 已配置 → Anthropic
 *   3. DEEPSEEK_API_KEY 已配置 → DeepSeek 回退
 *   4. 都未配置 → 抛出错误
 */
export function resolveLlmProvider(
  preferredModel?: string,
): LlmProviderSelection {
  const override = process.env.HARNESS_LLM_PROVIDER?.toLowerCase().trim()
  const hasAnthropic = isProviderAvailable("anthropic")
  const hasDeepSeek = isProviderAvailable("deepseek")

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

  if (hasAnthropic) {
    return { provider: "anthropic", model: preferredModel ?? DEFAULT_ANTHROPIC_MODEL }
  }
  if (hasDeepSeek) {
    return { provider: "deepseek", model: preferredModel ?? DEFAULT_DEEPSEEK_MODEL }
  }

  throw new Error(
    "未配置 ANTHROPIC_API_KEY 或 DEEPSEEK_API_KEY，无法调用 LLM",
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
  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY 未配置")

  const res = await fetch(DEEPSEEK_CHAT_URL, {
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
    signal,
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
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) throw new Error("DeepSeek 未返回文本内容")

  // Phase 2.5.3: 记录 token 使用统计
  if (data.usage) {
    recordLlmUsage(
      "deepseek",
      model,
      data.usage.prompt_tokens ?? 0,
      data.usage.completion_tokens ?? 0,
    )
  }

  return content
}

// ---- DeepSeek JSON 模式调用 ----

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
    onUsage,
  } = options

  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY 未配置")
  }

  const res = await fetch(DEEPSEEK_CHAT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    throw new Error(
      `DeepSeek 请求失败 (${res.status})：${errBody.slice(0, 200)}`,
    )
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[]
    // P3-3.3: 解析 usage 字段 (与 callDeepSeekText 对齐)
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (!content) {
    throw new Error("DeepSeek 未返回内容")
  }

  // P3-3.3 修复(2026-07-17): 记录 token 使用统计 + 回调调用方
  // 旧版 callDeepSeekJson 完全忽略 usage 字段, 既不记入全局统计也不通知调用方,
  // 导致 deep-research-engine 只能用 maxTokens 估算 token 消耗。
  if (data.usage) {
    const promptTokens = data.usage.prompt_tokens ?? 0
    const completionTokens = data.usage.completion_tokens ?? 0
    const totalTokens = data.usage.total_tokens ?? (promptTokens + completionTokens)
    recordLlmUsage("deepseek", model, promptTokens, completionTokens)
    if (onUsage) {
      onUsage({ promptTokens, completionTokens, totalTokens })
    }
  }

  // 复用 harness-llm.ts 的 JSON 解析器（静态导入）
  return parseJsonLoose(content)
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
  } = options

  const response = await anthropic.messages.create({
    model,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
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
  } = options

  const response = await anthropic.messages.create({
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

/** 流式对话消息 */
export interface StreamMessage {
  role: string
  content: string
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
  const mockText = `✨ **[HermesClaw 开发环境 Mock 降级模式]** ✨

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
 * 打开 LLM 流式对话，按 Provider 分流式分支，通过统一回调推送文本增量。
 * —— 将 DeepSeek SSE 透传与 Anthropic messages.stream 收敛为同一接口，
 *    供 chat / workflow-generator / 后续流式端点复用，避免重复绕过共享层。
 *
 * @throws 上游错误时抛出（包含 UpstreamErrorInfo 的 detail）
 */
export async function openChatStream(
  options: OpenChatStreamOptions,
  onDelta: TextDeltaCallback,
): Promise<void> {
  const { provider, model, system, messages, maxTokens = 2048 } = options

  // 检查对应的 API Key 是否存在，若不可用则进行打字机形式 Mock 回显，防止报错导致 Failed to fetch
  if (!isProviderAvailable(provider)) {
    await streamMockShared({ provider, model, messages, onDelta })
    return
  }

  try {
    if (provider === "anthropic") {
      await streamAnthropicShared({ model, system, messages, maxTokens, onDelta })
      return
    }

    await streamDeepSeekShared({ model, system, messages, maxTokens, onDelta })
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.warn(`[openChatStream] 开发环境下上游调用失败，正在降级为 Mock 回显:`, err)
      await streamMockShared({ provider, model, messages, onDelta })
    } else {
      throw err
    }
  }
}

// ---- DeepSeek 共享流式（SSE 透传） ----

interface DeepSeekStreamArgs {
  model: string
  system: string
  messages: StreamMessage[]
  maxTokens: number
  onDelta: TextDeltaCallback
}

async function streamDeepSeekShared({
  model,
  system,
  messages,
  maxTokens,
  onDelta,
}: DeepSeekStreamArgs): Promise<void> {
  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY 未配置")
  }

  const res = await fetch(DEEPSEEK_CHAT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: 0.7,
      stream: true,
      messages: [
        { role: "system", content: system },
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ],
    }),
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    const classified = classifyUpstreamError(res.status)
    throw Object.assign(new Error(`${classified.message} (${res.status})`), {
      upstreamStatus: res.status,
      upstreamBody: errBody.slice(0, 500),
      classified,
    })
  }

  if (!res.body) {
    throw new Error("DeepSeek 响应流为空")
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  // 行缓冲：保留跨 chunk 的不完整行，避免 TCP 切包时 JSON.parse 失败丢失 token
  // 修复前：chunk.split("\n") 无缓冲，切包时 data: {...} 行被拆成两半，两半都 JSON.parse 失败被静默丢弃
  // 修复后：与 sse-parser.ts 一致，buffer += chunk; lines = buffer.split("\n"); buffer = lines.pop()
  let lineBuffer = ""

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      lineBuffer += decoder.decode(value, { stream: true })
      const lines = lineBuffer.split("\n")
      // 保留最后一个不完整行到下一轮（可能是被 TCP 切开的半行）
      lineBuffer = lines.pop() ?? ""

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || !trimmed.startsWith("data: ")) continue

        const data = trimmed.slice(6)
        if (data === "[DONE]") return

        try {
          const parsed = JSON.parse(data)
          const delta = parsed.choices?.[0]?.delta
          if (delta) {
            if (delta.reasoning_content) {
              await onDelta(delta.reasoning_content, true)
            }
            if (delta.content) {
              await onDelta(delta.content, false)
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
          const delta = parsed.choices?.[0]?.delta
          if (delta) {
            if (delta.reasoning_content) {
              await onDelta(delta.reasoning_content, true)
            }
            if (delta.content) {
              await onDelta(delta.content, false)
            }
          }
        } catch {
          // 跳过解析失败的最后一帧
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

// ---- Anthropic 共享流式（SDK messages.stream） ----

interface AnthropicStreamArgs {
  model: string
  system: string
  messages: StreamMessage[]
  maxTokens: number
  onDelta: TextDeltaCallback
}

async function streamAnthropicShared({
  model,
  system,
  messages,
  maxTokens,
  onDelta,
}: AnthropicStreamArgs): Promise<void> {
  if (!isProviderAvailable("anthropic")) {
    throw new Error("ANTHROPIC_API_KEY 未配置")
  }

  // Anthropic 仅接受 user / assistant 角色，system 单独传参
  const anthropicMessages = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }))

  const stream = anthropic.messages.stream({
    model,
    max_tokens: maxTokens,
    system,
    messages: anthropicMessages,
    // Note: To enable thinking block in streaming for Anthropic, we would need to pass thinking options here.
    // Assuming standard stream for now, but listening for thinking blocks if enabled.
  })

  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta) {
      if (event.delta.type === "text_delta" && event.delta.text) {
        await onDelta(event.delta.text, false)
      } else if (event.delta.type === "thinking_delta" && (event.delta as any).thinking) {
        await onDelta((event.delta as any).thinking, true)
      }
    }
  }
}
