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
])
export type SearchFailureReason = z.infer<typeof SearchFailureReasonSchema>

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
