import { z } from "zod"
import {
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"
import { ApprovalStatusSchema } from "./human-approval-checkpoint"

/** 搜索统一契约版本（per-object versioning）。 */
export const SEARCH_CONTRACT_VERSION = "1.0.0"

/**
 * 搜索引擎类型。
 * - general：通用搜索引擎（Google / Bing / DuckDuckGo 等）
 * - academic：学术搜索
 * - news：新闻搜索
 * - social：社交媒体搜索
 * - internal：企业内部知识库搜索
 */
export const SearchEngineTypeSchema = z.enum([
  "general",
  "academic",
  "news",
  "social",
  "internal",
])
export type SearchEngineType = z.infer<typeof SearchEngineTypeSchema>

/**
 * 搜索前端一级 mode（信号由 UI / CommandBox 传入）。
 * 体现"用户意图的颗粒度"，与 SearchIntentType（业务域具体意图）正交。
 *
 * - search: 单次联网检索（默认）
 * - deep_research: 多源扩展深度研究
 * - model_committee: 多模型协作（premium 路径，policy 自动升级风险等级并强制审批）
 * - step_by_step: 顺序分步讲解
 */
export const SearchFrontendPrimarySchema = z.enum([
  "search",
  "deep_research",
  "model_committee",
  "step_by_step",
])
export type SearchFrontendPrimary = z.infer<typeof SearchFrontendPrimarySchema>

/**
 * 搜索风险等级。
 * Hermes 与 OpenClaw 在边界处使用统一风险语义，避免两套 RiskLevel 混用。
 */
export const SearchRiskLevelSchema = z.enum([
  "L1_low",
  "L2_medium",
  "L3_high",
  "L4_critical",
])
export type SearchRiskLevel = z.infer<typeof SearchRiskLevelSchema>

/**
 * 搜索失败原因。
 * 所有失败必须落到具体原因，禁止用泛化的 "unknown" 逃避。
 *
 * SEARCH-P2-#101：CF / Captcha / 浏览器进程失败 单独字面（不混入 parse_failed），
 *   让前端可以做差异化提示 + 触发 L3 接管流程。
 */
export const SearchFailureReasonSchema = z.enum([
  "engine_unavailable",
  "rate_limited",
  "authentication_failed",
  "query_rejected",
  "timeout",
  "parse_failed",
  "browser_session_lost",
  "screenshot_failed",
  "approval_denied",
  "cancelled_by_user",
  "network_error",
  "content_policy_violation",
  // SEARCH-P2-#101：CF "Just a moment…" challenge 页面（HTTP 200 + JS challenge）
  "cloudflare_challenge",
  // SEARCH-P2-#101：通用 captcha（reCAPTCHA / hCaptcha / turnstile）
  "captcha_required",
  // SEARCH-P2-#101：L1/L2 拉起 playwright/patchright BrowserContext 失败
  "browser_session_failed",
  // P2-2.1 修复(2026-07-17)：非阻塞人工接管 — onHandoff 立即返回此原因,
  // 表示任务已进入 handoff_pending 状态等待用户在 resolve 端点完成接管。
  // 不是真实"失败",而是 pending 信号; execute-search-task 据此保留 handoff_pending 状态不被覆盖为 failed。
  "handoff_pending",
])
export type SearchFailureReason = z.infer<typeof SearchFailureReasonSchema>

/**
 * 搜索访问模式（SEARCH-V3-#C1）。
 * 区分「已抓取页面正文」与「搜索引擎索引摘要」与「官方 API」与「人工回灌」，
 * 避免 LLM 把索引摘要当作已验证网页全文（AGENTS.md C3/C7 要求）。
 *
 * - public-page：L0/L1/L2 抓取的公开页面正文
 * - indexed-snippet：搜索引擎索引摘要（Tavily/DuckDuckGo 结果）
 * - official-api：官方 API 返回（经 ConnectorLease + scope 校验）
 * - human-handoff：人工接管回灌的 captured content
 * - unavailable：平台不支持自动化访问
 */
export const SearchAccessModeSchema = z.enum([
  "public-page",
  "indexed-snippet",
  "official-api",
  "human-handoff",
  "unavailable",
])
export type SearchAccessMode = z.infer<typeof SearchAccessModeSchema>

/**
 * 搜索证据来源类型（SEARCH-V3-#C1）。
 * 与 SearchAccessMode 正交：accessMode 描述「怎么拿到」，sourceKind 描述「拿到的是什么」。
 */
export const SearchSourceKindSchema = z.enum([
  "page-content",
  "indexed-snippet",
  "official-api",
  "human-captured",
])
export type SearchSourceKind = z.infer<typeof SearchSourceKindSchema>

/**
 * 内容质量指标（SEARCH-V3-#C2）。
 * L0 静态抓取后必须计算，用于判断是否需要降级到 L1 浏览器引擎。
 * - contentChars：原始 HTML 字符数
 * - readableChars：正文文本字符数（去导航/页脚/脚本后）
 * - boilerplateRatio：(contentChars - readableChars) / contentChars，越低越好
 * - titlePresent：是否存在 <title> 或 <h1>
 * - contentHash：正文内容的 SHA-256 hash，用于去重与缓存校验
 * - isLikelyBlockedPage：是否识别为 Cloudflare/CAPTCHA/登录墙挑战页
 */
export const ContentQualitySchema = z.object({
  contentChars: z.number().int().nonnegative(),
  readableChars: z.number().int().nonnegative(),
  boilerplateRatio: z.number().min(0).max(1),
  titlePresent: z.boolean(),
  language: z.string().optional(),
  contentHash: z.string().min(1),
  isLikelyBlockedPage: z.boolean(),
})
export type ContentQuality = z.infer<typeof ContentQualitySchema>

/**
 * 研究预算（SEARCH-V3-#C5）。
 * Hermes 决策、OpenClaw 执行的边界对象。
 * 所有字段必须为正整数（deadlineMs 除外，允许任意正数）。
 * 预算耗尽时必须产生 partial/degraded summary，禁止超预算继续。
 */
export const ResearchBudgetSchema = z.object({
  /** 最大迭代轮数（0=单次搜索，4=高复杂研究上限） */
  maxRounds: z.number().int().nonnegative().max(4),
  /** 每轮最大查询数 */
  maxQueriesPerRound: z.number().int().positive().max(5),
  /** 每个查询最大结果数 */
  maxResultsPerQuery: z.number().int().positive().max(10),
  /** 每条结果 snippet 最大字符数（代码侧压缩） */
  maxSnippetChars: z.number().int().positive(),
  /** 每轮 LLM 决策最大 token */
  maxDecisionTokens: z.number().int().positive(),
  /** 综合 LLM synthesis 最大 token */
  maxSynthesisTokens: z.number().int().positive(),
  /** 整个研究总 LLM token 上限 */
  maxTotalLlmTokens: z.number().int().positive(),
  /** 连接器调用总次数上限 */
  maxConnectorCalls: z.number().int().positive(),
  /** 研究整体超时（毫秒） */
  deadlineMs: z.number().int().positive(),
  /** 缓存模式 */
  cacheMode: z.enum(["prefer-cache", "network-only", "cache-only"]),
})
export type ResearchBudget = z.infer<typeof ResearchBudgetSchema>

/**
 * 引擎尝试记录（SEARCH-V3-#C2）。
 * 每次 L0/L1/L2/索引摘要尝试都生成一条，写入 receipt 与 summary。
 */
export const EngineAttemptSchema = z.object({
  /** 引擎标识（static / playwright-stealth / patchright / tavily-index 等） */
  engineId: z.string().min(1),
  /** 引擎类型 */
  engineType: SearchEngineTypeSchema,
  /** 尝试序号（从 1 开始） */
  attempt: z.number().int().positive(),
  /** 结果 */
  outcome: z.enum(["success", "failure"]),
  /** 访问模式 */
  accessMode: SearchAccessModeSchema,
  /** 是否缓存命中 */
  cacheHit: z.boolean(),
  /** 失败原因（outcome=failure 时必填） */
  failureReason: SearchFailureReasonSchema.optional(),
  /** 耗时（毫秒） */
  durationMs: z.number().int().nonnegative(),
  /** 内容质量（outcome=success 且 accessMode=public-page 时提供） */
  contentQuality: ContentQualitySchema.optional(),
})
export type EngineAttempt = z.infer<typeof EngineAttemptSchema>

/**
 * 搜索目标 —— 描述一次搜索要回答什么问题、查什么实体。
 */
export const SearchTargetSchema = z.object({
  /** 自然语言查询意图。 */
  query: z.string().min(1),
  /** 搜索期望返回的语言代码，如 zh-CN、en-US。 */
  locale: z.string().optional(),
  /** 目标域名白名单（可选）。 */
  allowedDomains: z.array(z.string()).optional(),
  /** 目标域名黑名单（可选）。 */
  blockedDomains: z.array(z.string()).optional(),
  /** 期望结果数量上限。 */
  maxResults: z.number().int().nonnegative().optional(),
  /** 搜索深度：quick / standard / deep。 */
  depth: z.enum(["quick", "standard", "deep"]).optional(),
})
export type SearchTarget = z.infer<typeof SearchTargetSchema>

/**
 * 搜索执行计划 —— Hermes 生成，OpenClaw 按 plan 执行。
 */
export const SearchExecutionPlanSchema = z.object({
  /** 计划步骤 ID 列表。 */
  stepIds: z.array(IdSchema),
  /** 计划使用的搜索引擎顺序（主引擎优先）。 */
  enginePriority: z.array(SearchEngineTypeSchema),
  /** 是否需要浏览器渲染（截图/HTML 快照）。 */
  requiresBrowser: z.boolean(),
  /** 是否需要人工审批后才执行。 */
  requiresApproval: z.boolean(),
  /** 总超时时间（毫秒）。 */
  timeoutMs: z.number().int().positive(),
  /** 是否允许引擎降级。 */
  allowFallback: z.boolean(),
})
export type SearchExecutionPlan = z.infer<typeof SearchExecutionPlanSchema>

/**
 * 浏览器会话画像 —— 仅当 requiresBrowser=true 时提供。
 * 包含会话隔离、Cookie 策略、User-Agent 等安全相关配置。
 */
export const BrowserSessionProfileSchema = z.object({
  /** 会话唯一 ID。 */
  sessionId: IdSchema,
  /** 是否使用隔离上下文（禁止复用主会话）。 */
  isolated: z.boolean(),
  /** 是否允许 JavaScript 执行。 */
  javaScriptEnabled: z.boolean(),
  /** 允许的 Cookie 作用域（空数组表示禁止 Cookie）。 */
  allowedCookieDomains: z.array(z.string()),
  /** 使用的 User-Agent 标识。 */
  userAgent: z.string().optional(),
  /** 视口尺寸。 */
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }).optional(),
})
export type BrowserSessionProfile = z.infer<typeof BrowserSessionProfileSchema>

/**
 * SearchTaskEnvelope —— 联网搜索任务包（Hermes → OpenClaw）。
 *
 * 所有跨域搜索数据结构必须从此契约派生，禁止在 apps/web 或 openclaw-adapter 中重复定义。
 */
export const SearchTaskEnvelopeSchema = z.object({
  /** 任务 ID。 */
  taskId: IdSchema,
  /** 所属工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 分布式追踪 ID。 */
  traceId: IdSchema,
  /** 幂等键（P1 #6）：客户端生成，dispatch 路由用于去重；
   *  同一 workspace 内同一 idempotencyKey 多次派发仅落一次 SearchTask。 */
  idempotencyKey: IdSchema.optional(),
  /** 前端一级 mode（SEARCH-P2-#100）：UI 域传入的颗粒度信号。
   *  - 与 SearchIntentType 正交：SearchIntentType 是"搜什么业务实体"，frontendPrimary 是"用多大力度搜"
   *  - 缺省视作 "search"，后端不应感知差异
   *  - model_committee 会驱动 policy 升 riskLevel 一档并强制审批 */
  frontendPrimary: SearchFrontendPrimarySchema.optional(),
  /** 搜索目标。 */
  target: SearchTargetSchema,
  /** 搜索执行计划。 */
  plan: SearchExecutionPlanSchema,
  /** 浏览器会话画像（可选）。 */
  browserSessionProfile: BrowserSessionProfileSchema.optional(),
  /** 审批状态。 */
  approvalStatus: ApprovalStatusSchema,
  /** 搜索风险等级。 */
  riskLevel: SearchRiskLevelSchema,
  /** 首选搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 研究预算（SEARCH-V3-#C5，可选；deep_research 模式下由 Hermes 注入）。 */
  budget: ResearchBudgetSchema.optional(),
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchTaskEnvelope = z.infer<typeof SearchTaskEnvelopeSchema>

/**
 * 搜索动作回执 —— OpenClaw 执行搜索后返回的单步回执。
 */
export const SearchActionReceiptSchema = z.object({
  /** 回执 ID。 */
  receiptId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 实际使用的搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 回执结果。 */
  outcome: z.enum(["success", "failure"]),
  /** 执行时刻。 */
  executedAt: TimestampSchema,
  /** 来源 URL 列表。 */
  sourceUrls: z.array(z.string().url()),
  /** 页面截图（base64 编码，可选）。 */
  screenshot: z.string().optional(),
  /** HTML 快照（可选，用于审计与重放）。 */
  htmlSnapshot: z.string().optional(),
  /** 失败原因（outcome=failure 时必填）。 */
  failureReason: SearchFailureReasonSchema.optional(),
  /** 人类可读的错误描述。 */
  errorMessage: z.string().optional(),
  /** 执行耗时（毫秒）。 */
  durationMs: z.number().int().nonnegative().optional(),
  /** 访问模式（SEARCH-V3-#C1，可选；旧 receipt 不携带，向后兼容）。 */
  accessMode: SearchAccessModeSchema.optional(),
  /** 是否缓存命中（SEARCH-V3-#C6，可选；cacheHit=true 时仍生成 receipt 但不重复网络请求）。 */
  cacheHit: z.boolean().optional(),
  /** 内容质量（SEARCH-V3-#C2，可选；public-page 成功时提供）。 */
  contentQuality: ContentQualitySchema.optional(),
  /** 尝试序号（SEARCH-V3-#C2，可选；从 1 开始，标识降级链中的第几次尝试）。 */
  attempt: z.number().int().positive().optional(),
  /** 引擎标识（SEARCH-V3-#C2，可选；如 static / playwright-stealth / patchright / tavily-index）。 */
  engineId: z.string().optional(),
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchActionReceipt = z.infer<typeof SearchActionReceiptSchema>

/**
 * 搜索证据包 —— 汇总一次搜索任务的完整证据。
 */
export const SearchEvidencePackSchema = z.object({
  /** 证据包 ID。 */
  evidencePackId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 所有来源 URL（去重后）。 */
  sourceUrls: z.array(z.string().url()),
  /** 截图集合：URL → base64。 */
  screenshots: z.record(z.string(), z.string()).optional(),
  /** HTML 快照集合：URL → HTML 文本。 */
  htmlSnapshots: z.record(z.string(), z.string()).optional(),
  /** 原始搜索结果摘要。 */
  resultSnippets: z.array(z.object({
    url: z.string().url(),
    title: z.string(),
    snippet: z.string(),
    /** 证据来源类型（SEARCH-V3-#C1，可选；区分 page-content 与 indexed-snippet）。 */
    sourceKind: SearchSourceKindSchema.optional(),
    /** 访问模式（SEARCH-V3-#C1，可选）。 */
    accessMode: SearchAccessModeSchema.optional(),
    /** 相关性评分 0-1（SEARCH-V3-#C5，可选；代码侧计算，用于 top-k 筛选）。 */
    relevanceScore: z.number().min(0).max(1).optional(),
  })),
  /** 证据包生成时刻。 */
  generatedAt: TimestampSchema,
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchEvidencePack = z.infer<typeof SearchEvidencePackSchema>

/**
 * 搜索执行摘要 —— OpenClaw → Hermes 的最终结果。
 */
export const SearchExecutionSummarySchema = z.object({
  /** 摘要 ID。 */
  summaryId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 追踪 ID。 */
  traceId: IdSchema,
  /** 最终状态。 */
  status: z.enum(["success", "partial", "failed", "cancelled"]),
  /** 最终使用的搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 来源 URL 列表。 */
  sourceUrls: z.array(z.string().url()),
  /** 失败原因（status 为 failed/cancelled 时提供）。 */
  failureReason: SearchFailureReasonSchema.optional(),
  /** 人类可读结果摘要。 */
  message: z.string(),
  /** 关联证据包 ID。 */
  evidencePackId: IdSchema.optional(),
  /** 执行开始时刻。 */
  startedAt: TimestampSchema,
  /** 执行结束时刻。 */
  completedAt: TimestampSchema,
  /** 预算消耗（SEARCH-V3-#C5，可选；deep_research 模式提供）。 */
  budget: z.object({
    plannedTokens: z.number().int().nonnegative(),
    actualTokens: z.number().int().nonnegative().optional(),
    connectorCalls: z.number().int().nonnegative(),
    cacheHits: z.number().int().nonnegative(),
  }).optional(),
  /** 引擎尝试记录（SEARCH-V3-#C2，可选；降级链每步一条）。 */
  engineAttempts: z.array(EngineAttemptSchema).optional(),
  /** 是否降级模式（SEARCH-V3-#C5，可选；LLM 不可用/budget 耗尽时 true）。 */
  degraded: z.boolean().optional(),
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchExecutionSummary = z.infer<typeof SearchExecutionSummarySchema>

/**
 * 验证码 / Bot 挑战 证据包 —— L3 人工接管后由用户回灌
 * （SEARCH-P2-#101）。用于 handoff resolve 端点接收 captured content。
 *
 * - capturedHtmlBase64 / capturedScreenshotBase64：用户手动通过接管窗口完成
 *   验证后，从浏览器 DevTools/页面源/截图提取的内容
 * - note：用户简短备注（如"已通过 Perplexity Pro 账号登录"）
 * - finalUrl：CF 跳转后真实落地的 URL（与原 URL 不同）
 */
export const CaptchaEvidenceSchema = z.object({
  capturedHtmlBase64: z.string().max(2_000_000).optional(),
  capturedScreenshotBase64: z.string().max(2_000_000).optional(),
  note: z.string().max(500).optional(),
  finalUrl: z.string().url().optional(),
})
export type CaptchaEvidence = z.infer<typeof CaptchaEvidenceSchema>

/**
 * 深度研究报告 JSON body 契约（SEARCH-P2-#102）。
 *
 * 前端通过 <!-- REPORT_JSON: { ... } --> 注释块解析，渲染成
 * ResearchReportCard 卡片（含 chapters/insights/sources/收藏按钮）。
 *
 * 仅 LLM 深度研究输出使用；与 SearchExecutionSummary 完全不同。
 */
export const SearchReportBodySchema = z.object({
  /** 研究报告标题（≤ 80 字） */
  title: z.string().min(1).max(80),
  /** 一句话结论（≤ 280 字） */
  summary: z.string().min(1).max(280),
  /** 结构化章节（≥ 1 个，≤ 20 个） */
  sections: z.array(z.object({
    heading: z.string().min(1).max(80),
    body: z.string().min(1).max(5_000),
  })).min(1).max(20),
  /** 独到见解（≥ 1 个，≤ 10 个）。必须是行业非共识/反直觉/可执行的观察，不是事实复述。*/
  insights: z.array(z.string().min(1).max(300)).min(1).max(10),
  /** 来源（≥ 1 个，≤ 50 个） */
  sources: z.array(z.object({
    url: z.string().url(),
    title: z.string().min(1).max(200),
    snippet: z.string().max(500).optional(),
  })).min(1).max(50),
})
export type SearchReportBody = z.infer<typeof SearchReportBodySchema>

/**
 * SEARCH-P2-#102：从 LLM 流内容中提取研究报告 JSON。
 * 前端 conversation-area.tsx 用这个正则匹配 <!-- REPORT_JSON: {...} --> 注释。
 */
export const SEARCH_REPORT_MARKER_REGEX = /<!--\s*REPORT_JSON:\s*(\{[\s\S]*?\})\s*-->/

// =============================================================================
// ResearchReportV2（v3.6 / PR-1：研究报告版本化契约）
//
// 与 V1（SearchReportBodySchema）共存：
// - marker 文本：<!-- RESEARCH_REPORT_V2:{...} -->，调用方先粗定位，再走 extractTopLevelJson
//   做嵌套 JSON 提取（避免 non-greedy regex 截断嵌套数组 / 对象 / 字符串转义）
// - schemaVersion 必须为字面量 "2.0"；producer 升级见 industry-packs/<id>/prompts/deep-research.md
// - 本 PR 不引入新 producer（不改造搜索执行工作流）；仅定义契约 + 持久化兼容
// =============================================================================

export const RESEARCH_REPORT_V2_VERSION = "2.0" as const

/** V2 marker regex（粗定位）—— 仅用于探测 marker 是否存在 + 抓出首尾索引区间，
 * 真正的 JSON 提取由 extractTopLevelJson 完成。 */
export const RESEARCH_REPORT_V2_MARKER_REGEX = /<!--\s*RESEARCH_REPORT_V2:\s*[{\s]/g

/** 字符级 brace matcher：从 startIdx 起扫描，匹配第一个完整顶层 JSON 对象。
 * 处理：
 *  - 字符串内的 `{` / `}` 不计入深度
 *  - 支持 `\"` / `\\` / `\n` 等转义
 *  - 顶层不是 `{` 时直接返回 null
 *  返回原始字符串（或 null），由调用方 JSON.parse */
export function extractTopLevelJson(text: string, startIdx: number): string | null {
  // 跳过空白
  let i = startIdx
  while (i < text.length && /\s/.test(text[i]!)) i++
  if (text[i] !== "{") return null
  let depth = 0
  let inString = false
  let escape = false
  const start = i
  for (; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escape) {
        escape = false
        continue
      }
      if (ch === "\\") {
        escape = true
        continue
      }
      if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === "{") {
      depth++
      continue
    }
    if (ch === "}") {
      depth--
      if (depth === 0) {
        return text.slice(start, i + 1)
      }
      continue
    }
  }
  return null
}

/** URL 校验：标准 http/https + 拒绝 javascript: / data: scheme（防 XSS / 防 schema 注入） */
const SafeHttpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (u) => {
      const trimmed = u.trim().toLowerCase()
      return (
        trimmed.startsWith("http://") ||
        trimmed.startsWith("https://")
      )
    },
    { message: "URL 仅允许 http/https" },
  )

const NoRawHtmlSchema = z
  .string()
  .max(20_000)
  .refine(
    (s) => !/<(script|iframe|object|embed|svg|img|video|audio|source)\b[^>]*>/i.test(s),
    { message: "内容禁止包含原始 HTML 标签（script/iframe/img 等）" },
  )
  .refine(
    (s) => !/\bon\w+\s*=/i.test(s),
    { message: "内容禁止包含内联事件属性" },
  )

const FiniteNumberSchema = z
  .number()
  .refine((n) => Number.isFinite(n), { message: "必须是 finite number" })

const EvidenceRefSchema = z.object({
  evidenceId: z.string().min(1).max(128),
  sourceId: z.string().min(1).max(128),
  relevance: z.number().min(0).max(1),
  quote: z.string().max(500).optional(),
})
export type ResearchReportV2EvidenceRef = z.infer<typeof EvidenceRefSchema>

const SourceSchema = z.object({
  sourceId: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  url: SafeHttpUrlSchema,
  publisher: z.string().max(200).optional(),
  publishedAt: z.string().max(64).optional(),
  credibility: z.number().min(0).max(1),
})
export type ResearchReportV2Source = z.infer<typeof SourceSchema>

const FindingSchema = z
  .object({
    id: z.string().min(1).max(64),
    kind: z.enum(["fact", "inference", "recommendation", "limitation"]),
    claim: z.string().min(1).max(500),
    implication: z.string().min(1).max(500),
    confidence: z.enum(["high", "medium", "low"]),
    evidenceRefs: z.array(EvidenceRefSchema).max(20),
  })
  .refine(
    (f) =>
      (f.kind !== "fact" && f.kind !== "inference") || f.evidenceRefs.length >= 1,
    { message: "fact / inference 类型 finding 必须至少含 1 个 evidenceRef", path: ["evidenceRefs"] },
  )
export type ResearchReportV2Finding = z.infer<typeof FindingSchema>

const SectionSchema = z.object({
  id: z.string().min(1).max(64),
  heading: z.string().min(1).max(120),
  purpose: z.string().min(1).max(280),
  takeaways: z
    .array(z.string().min(1).max(300))
    .min(1)
    .max(3),
  bodyMarkdown: NoRawHtmlSchema,
  evidenceRefs: z.array(EvidenceRefSchema).max(20),
  defaultExpanded: z.boolean(),
})
export type ResearchReportV2Section = z.infer<typeof SectionSchema>

const ComparisonSchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    columns: z.array(z.string().min(1).max(80)).min(1).max(12),
    rows: z.array(z.array(z.string().max(500)).max(12)),
    interpretation: z.string().min(1).max(1000),
    evidenceRefs: z.array(EvidenceRefSchema).max(20),
  })
  .refine(
    (c) => c.rows.every((r) => r.length === c.columns.length),
    { message: "comparison 每行 cell 数必须等于 columns 数", path: ["rows"] },
  )
export type ResearchReportV2Comparison = z.infer<typeof ComparisonSchema>

const ChartSeriesSchema = z.object({
  name: z.string().min(1).max(80),
  values: z.array(FiniteNumberSchema).max(200),
})
export type ResearchReportV2ChartSeries = z.infer<typeof ChartSeriesSchema>

const ChartSchema = z
  .object({
    id: z.string().min(1).max(64),
    type: z.enum(["bar", "line", "timeline", "matrix"]),
    title: z.string().min(1).max(120),
    questionAnswered: z.string().min(1).max(280),
    metricDefinition: z.string().min(1).max(500),
    labels: z.array(z.string().min(1).max(80)).min(1).max(50),
    series: z.array(ChartSeriesSchema).min(1).max(8),
    sourceRefs: z.array(EvidenceRefSchema).min(1).max(20),
    insight: z.string().min(1).max(1000),
  })
  .refine(
    (c) => c.series.every((s) => s.values.length === c.labels.length),
    { message: "chart series.values.length 必须等于 labels.length", path: ["series"] },
  )
export type ResearchReportV2Chart = z.infer<typeof ChartSchema>

const RecommendationSchema = z.object({
  id: z.string().min(1).max(64),
  priority: z.enum(["P0", "P1", "P2"]),
  action: z.string().min(1).max(500),
  rationale: z.string().min(1).max(1000),
  expectedImpact: z.string().min(1).max(500),
  prerequisite: z.string().min(1).max(500),
  confidence: z.enum(["high", "medium", "low"]),
  evidenceRefs: z.array(EvidenceRefSchema).max(20),
})
export type ResearchReportV2Recommendation = z.infer<typeof RecommendationSchema>

const QualitySchema = z.object({
  status: z.enum(["pending", "passed", "needs-rewrite", "needs-review", "degraded"]),
  score: z.number().min(0).max(1),
  issues: z.array(
    z.object({
      code: z.string().min(1).max(64),
      severity: z.enum(["low", "medium", "high"]),
      detail: z.string().min(1).max(500),
      targetId: z.string().max(64).optional(),
    }),
  ),
})
export type ResearchReportV2Quality = z.infer<typeof QualitySchema>

/** V2 报告 body 契约（schemaVersion 必须为字面量 "2.0"）。 */
export const ResearchReportBodyV2Schema = z
  .object({
    schemaVersion: z.literal(RESEARCH_REPORT_V2_VERSION),
    reportId: z.string().min(1).max(128),
    taskId: z.string().min(1).max(128),
    workflowRunId: z.string().min(1).max(128).optional(),
    traceId: z.string().min(1).max(128).optional(),

    title: z.string().min(1).max(120),
    directAnswer: z.string().min(1).max(1000),
    scope: z.string().min(1).max(500),
    confidence: z.enum(["high", "medium", "low"]),
    limitations: z.array(z.string().min(1).max(500)).max(20),

    keyFindings: z.array(FindingSchema).min(3).max(5),
    sections: z.array(SectionSchema).min(2).max(6),
    comparisons: z.array(ComparisonSchema).max(10),
    charts: z.array(ChartSchema).max(20),
    recommendations: z.array(RecommendationSchema).max(20),

    sources: z.array(SourceSchema).min(1).max(50),

    quality: QualitySchema,

    generatedAt: z.string().min(1).max(64),
  })
  .strict()
export type ResearchReportBodyV2 = z.infer<typeof ResearchReportBodyV2Schema>

/** V2 解析结果（不抛异常） */
export type ParseResearchReportV2Result =
  | { ok: true; report: ResearchReportBodyV2; rawJson: string }
  | {
      ok: false
      reason: string
      rawMarkerPreview: string
      issues: ReadonlyArray<{ path: string; message: string }>
    }

/** 单次解析入口：marker 探测 → 提取 JSON → Zod 校验。 */
export function parseResearchReportV2(content: string): ParseResearchReportV2Result | null {
  if (typeof content !== "string" || content.length === 0) return null

  // 探测 marker 起点（允许多个 / 全局扫描）
  const markerRe = /<!--\s*RESEARCH_REPORT_V2:\s*/g
  let match: RegExpExecArray | null
  let lastCandidate: { start: number; end: number; rawJson: string } | null = null
  while ((match = markerRe.exec(content)) !== null) {
    const jsonStart = match.index + match[0].length
    const rawJson = extractTopLevelJson(content, jsonStart)
    if (rawJson == null) continue
    lastCandidate = { start: jsonStart, end: jsonStart + rawJson.length, rawJson }
    // 取第一个成功的即可；但允许多 marker 时也只取首个（确定性）
    break
  }
  if (lastCandidate == null) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(lastCandidate.rawJson)
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "JSON.parse 失败",
      rawMarkerPreview: lastCandidate.rawJson.slice(0, 240),
      issues: [{ path: "(root)", message: "JSON.parse 失败" }],
    }
  }

  const validated = ResearchReportBodyV2Schema.safeParse(parsed)
  if (validated.success) {
    return { ok: true, report: validated.data, rawJson: lastCandidate.rawJson }
  }
  return {
    ok: false,
    reason: validated.error.issues.map((i) => i.message).join("; "),
    rawMarkerPreview: lastCandidate.rawJson.slice(0, 240),
    issues: validated.error.issues.map((i) => ({
      path: i.path.join(".") || "(root)",
      message: i.message,
    })),
  }
}

/** DB 持久化辅助 metadata（前端 POST 时透传，服务端合并入 SearchReport） */
export const ResearchReportV2MetadataSchema = z.object({
  schemaVersion: z.literal(RESEARCH_REPORT_V2_VERSION).optional(),
  workflowRunId: z.string().min(1).max(128).optional(),
  traceId: z.string().min(1).max(128).optional(),
  reportRevision: z.string().min(1).max(64).optional(),
  promptVersion: z.string().min(1).max(64).optional(),
  quality: QualitySchema.optional(),
  presentationStatus: z
    .enum(["draft", "published", "degraded", "withdrawn"])
    .optional(),
  previousRevisionId: z.string().min(1).max(128).optional(),
})
export type ResearchReportV2Metadata = z.infer<typeof ResearchReportV2MetadataSchema>
