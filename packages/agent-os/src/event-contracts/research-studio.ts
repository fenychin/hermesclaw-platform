import { z } from "zod"
import {
  IdSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"

/**
 * Research Studio 4 阶段交互契约
 *
 * 背景（2026-08-29）：把单端点深度研究升级为 Gemini Deep Research 形态的端到端 4 阶段流程：
 *   Stage 1 Clarify  → Stage 2 Plan → Stage 3 Stream (SSE) → Stage 4 Preview
 *
 * 三域边界：
 * - Hermes 路由薄壳（apps/web/src/app/api/search/research/*）消费本契约
 * - Python research-service 通过 SSE 推送的 Progress 事件也按本契约的 ResearchStreamEvent 子集序列化
 * - 前端 Zustand store + 4 Stage 组件消费
 *
 * 严格遵守 CLAUDE.md §2.2 Contract-First、§7 Schema 设计规则、§10.3 禁止反向依赖：
 * - 本文件禁止 import 任何 server / kernel / adapter 代码
 * - 所有版本号写入 event.version 字段（§7.2）
 */

// ─── 版本 ────────────────────────────────────────────────────────────

export const RESEARCH_STUDIO_VERSION = "1.0.0"
export const CLARIFY_RESPONSE_VERSION = "1.0.0"
export const PLAN_RESPONSE_VERSION = "1.0.0"
export const RENDER_HTML_VERSION = "1.2.0"
export const RESEARCH_STREAM_EVENT_VERSION = "1.0.0"

// ─── Stage 1: Clarify（问题盘问） ────────────────────────────────────

/**
 * 单个选项。
 * - label：业务语言（CLAUDE.md §14.2），避免暴露技术栈
 * - hint：可选的 1 句话解释，帮助用户决策
 */
export const ClarifyOptionSchema = z.object({
  /** 选项 ID（在同一 question 内唯一） */
  id: IdSchema,
  /** 选项显示文本（业务语言） */
  label: z.string().min(1).max(120),
  /** 1 句话补充说明 */
  hint: z.string().max(200).optional(),
})
export type ClarifyOption = z.infer<typeof ClarifyOptionSchema>

/**
 * 单个选择题。
 * - multiSelect：默认 false（单选）；某些维度题（如"哪些行业需覆盖"）可多选
 */
export const ClarifyQuestionSchema = z.object({
  id: IdSchema,
  /** 问题文本（业务语言，避免"intent/routing"等技术术语） */
  text: z.string().min(1).max(280),
  /** 选项列表（2-4 个） */
  options: z.array(ClarifyOptionSchema).min(2).max(4),
  /** true=多选；false=单选 */
  multiSelect: z.boolean().default(false),
  /** 默认推荐选项 ID（用户可改） */
  suggestedOptionId: z.string().optional(),
})
export type ClarifyQuestion = z.infer<typeof ClarifyQuestionSchema>

/** Clarify 请求体 */
export const ClarifyRequestSchema = z.object({
  /** 研究主题（用户原始输入） */
  topic: z.string().trim().min(1).max(500),
  /** 对话 ID（可选，用于上下文追溯） */
  conversationId: z.string().optional(),
  /** 行业 ID（可选，决定 LLM 提示词行业包） */
  industryId: z.string().optional(),
  /** 语言（可选，默认跟随 topic） */
  language: z.string().max(10).optional(),
  /** 前端选中的模型 ID（透传给后端 LLM，保证遵循前端选择） */
  model: z.string().max(64).optional(),
})
export type ClarifyRequest = z.infer<typeof ClarifyRequestSchema>

/** Clarify 响应体 */
export const ClarifyResponseSchema = z.object({
  /** 3 个选择题（2026-08-30 用户要求：3题 + 1 自定义补充） */
  questions: z.array(ClarifyQuestionSchema).min(3).max(3),
  /** 一句话研究主题重构（让用户确认 AI 理解正确） */
  summary: z.string().min(1).max(280),
  /** 是否已有足够信息进入下一步（默认 false） */
  readyToPlan: z.boolean().default(false),
  /** 协议版本（CLAUDE.md §7.2） */
  version: VersionSchema,
  /** 生成时间戳 */
  generatedAt: TimestampSchema,
})
export type ClarifyResponse = z.infer<typeof ClarifyResponseSchema>

// ─── Stage 1 → 2: 用户答案 ──────────────────────────────────────────

/** 单个问题的答案 */
export const ClarifyAnswerSchema = z.object({
  questionId: z.string(),
  /** 选中的 option id 列表（单选也用数组，方便多选场景复用） */
  selectedOptionIds: z.array(z.string().min(1)).min(1).max(4),
  /** 用户在末尾文本框补充的自由文本（每题补充，保留兼容） */
  freeText: z.string().max(500).optional(),
  /** 全局自定义补充（3 题之外的"自定义问题"输入框，2026-08-30） */
  customText: z.string().max(1000).optional(),
})
export type ClarifyAnswer = z.infer<typeof ClarifyAnswerSchema>

// ─── Stage 2: Plan（方案拟定） ───────────────────────────────────────

/** 方案请求 */
export const PlanRequestSchema = z.object({
  topic: z.string().trim().min(1).max(500),
  answers: z.array(ClarifyAnswerSchema).default([]),
  /** 详细程度：standard（默认）/ detailed */
  planMode: z.enum(["standard", "detailed"]).default("standard"),
  /** 行业 ID */
  industryId: z.string().optional(),
  /** 语言 */
  language: z.string().max(10).optional(),
  /** 前端选中的模型 ID（透传给后端 LLM，保证遵循前端选择） */
  model: z.string().max(64).optional(),
})
export type PlanRequest = z.infer<typeof PlanRequestSchema>

/** 方案大纲中的章节 */
export const PlanOutlineItemSchema = z.object({
  sectionId: IdSchema,
  /** 章节标题 */
  title: z.string().min(1).max(120),
  /** 章节要点（每条 1 句话） */
  bullets: z.array(z.string().min(1).max(200)).min(1).max(6),
})
export type PlanOutlineItem = z.infer<typeof PlanOutlineItemSchema>

/** 候选来源（用于方案拟定阶段展示拟研究站点） */
export const PlanSourceSchema = z.object({
  /** 来源 URL */
  url: z.string().url(),
  /** 站点/文章标题 */
  title: z.string().min(1).max(280),
  /** 简短摘要 */
  snippet: z.string().max(500),
  /** 来源分类（如 "official" / "research" / "news" / "industry"） */
  category: z.enum(["official", "research", "news", "industry", "market_data"]).default("industry"),
})
export type PlanSource = z.infer<typeof PlanSourceSchema>

/** 方案响应 */
export const PlanResponseSchema = z.object({
  /** 方案唯一 ID（前端用于关联后续研究） */
  planId: IdSchema,
  /** 一句话方案总结 */
  summary: z.string().min(1).max(280),
  /** 完整大纲章节 */
  outline: z.array(PlanOutlineItemSchema).min(3).max(8),
  /** 拟研究站点列表（前端展示"研究网站"卡片） */
  candidateSources: z.array(PlanSourceSchema).min(3).max(12),
  /** 预计耗时（秒） */
  estimatedDurationSeconds: z.number().int().min(30).max(600),
  /** 协议版本 */
  version: VersionSchema,
  /** 生成时间戳 */
  generatedAt: TimestampSchema,
})
export type PlanResponse = z.infer<typeof PlanResponseSchema>

// ─── Stage 3: Stream SSE 事件 ────────────────────────────────────────

/**
 * 事件：Planner 完成，子问题列表就绪
 */
export const PlanReadyEventSchema = z.object({
  event: z.literal("plan_ready"),
  /** 拆解出的子问题列表 */
  subQueries: z.array(z.string().min(1)).min(1).max(5),
  /** 事件时间戳 */
  timestamp: TimestampSchema,
})
export type PlanReadyEvent = z.infer<typeof PlanReadyEventSchema>

/**
 * 事件：单个来源被发现（execution agent 完成一条搜索 + 抓取 + 摘要）
 *
 * 这是用户截图所示"已检索来源卡片"逐条进入的载体
 */
export const SourceFoundEventSchema = z.object({
  event: z.literal("source_found"),
  /** 来源 URL */
  url: z.string().url(),
  /** 站点/文章标题 */
  title: z.string().min(1).max(280),
  /** 摘要（LLM 针对子问题的相关性摘要） */
  summary: z.string().min(1).max(1000),
  /** 关联的子问题 */
  subQuery: z.string().min(1),
  /** 域名（前端展示 favicon 用） */
  domain: z.string(),
  /** 时间戳 */
  timestamp: TimestampSchema,
})
export type SourceFoundEvent = z.infer<typeof SourceFoundEventSchema>

/**
 * 事件：单个子问题完成
 */
export const SubQueryDoneEventSchema = z.object({
  event: z.literal("sub_query_done"),
  /** 子问题文本 */
  subQuery: z.string().min(1),
  /** 该子问题累计发现的来源数 */
  sourcesCount: z.number().int().min(0),
  /** 该子问题耗时 ms */
  durationMs: z.number().int().min(0),
  timestamp: TimestampSchema,
})
export type SubQueryDoneEvent = z.infer<typeof SubQueryDoneEventSchema>

/**
 * 事件：Aggregator 完成，synthesis 就绪
 *
 * 注：aggregator 仍同步返回完整 Markdown（用户决策：不流式 aggregator）。
 * 此事件携带合成报告全文 + 来源 URL 列表。
 */
export const AggregatorDoneEventSchema = z.object({
  event: z.literal("aggregator_done"),
  /** 完整 Markdown 研究报告 */
  synthesis: z.string().min(1),
  /** 来源 URL 列表（去重） */
  sourceUrls: z.array(z.string().url()),
  /** 总耗时 ms */
  totalDurationMs: z.number().int().min(0),
  /** 执行模式（planner / multi-search / tavily / duckduckgo） */
  mode: z.string(),
  /** 是否降级 */
  degraded: z.boolean().default(false),
  timestamp: TimestampSchema,
})
export type AggregatorDoneEvent = z.infer<typeof AggregatorDoneEventSchema>

/**
 * 事件：流正常结束
 */
export const DoneEventSchema = z.object({
  event: z.literal("done"),
  status: z.enum(["ok", "cancelled"]).default("ok"),
  timestamp: TimestampSchema,
})
export type DoneEvent = z.infer<typeof DoneEventSchema>

/**
 * 事件：错误中断
 */
export const ErrorEventSchema = z.object({
  event: z.literal("error"),
  /** 错误码（语义化，不暴露堆栈） */
  code: z.enum([
    "PLAN_FAILED",
    "EXECUTION_FAILED",
    "AGGREGATOR_FAILED",
    "TIMEOUT",
    "LLM_UNAVAILABLE",
    "SEARCH_UNAVAILABLE",
    "CONNECT",
    "INTERNAL",
  ]),
  /** 业务语言描述的错误（CLAUDE.md §14.4） */
  message: z.string().min(1).max(500),
  /** 可选：建议的下一步 */
  nextStep: z.string().max(280).optional(),
  timestamp: TimestampSchema,
})
export type ErrorEvent = z.infer<typeof ErrorEventSchema>

/**
 * 研究流事件 discriminatedUnion
 *
 * SSE 协议层会把 event: <name> 解析后用本 schema 校验 data: <json>
 * 前端 EventSource 订阅时按 event 字段做 switch 分发
 */
export const ResearchStreamEventSchema = z.discriminatedUnion("event", [
  PlanReadyEventSchema,
  SourceFoundEventSchema,
  SubQueryDoneEventSchema,
  AggregatorDoneEventSchema,
  DoneEventSchema,
  ErrorEventSchema,
])
export type ResearchStreamEvent = z.infer<typeof ResearchStreamEventSchema>

// ─── Stage 4: Preview（HTML 渲染） ────────────────────────────────────

/**
 * KPI 指标卡（图1/图2 顶部的 4 张小卡）
 */
export const KpiMetricSchema = z.object({
  /** KPI 标签（如"市场集中度"、"装机量"） */
  label: z.string().min(1).max(60),
  /** KPI 值（已格式化字符串，如"61.26%"） */
  value: z.string().min(1).max(40),
  /** 变化量（如"↓ 较历史高点回调"） */
  delta: z.string().max(80).optional(),
  /** 情感倾向（用于配色：positive=绿 / negative=红 / neutral=灰） */
  sentiment: z.enum(["positive", "negative", "neutral"]).default("neutral"),
})
export type KpiMetric = z.infer<typeof KpiMetricSchema>

/**
 * 柱状图数据点（纯 CSS 渲染，value 为 0-100 相对比例）
 */
export const HtmlBarItemSchema = z.object({
  /** 柱条标签（如企业名） */
  label: z.string().min(1).max(60),
  /** 相对比例 0-100（决定柱条宽度） */
  value: z.number().min(0).max(100),
  /** 展示文本（如 "42.33%"） */
  display: z.string().min(1).max(40),
})
export type HtmlBarItem = z.infer<typeof HtmlBarItemSchema>

/**
 * 表格数据（GFM 风格，header + rows）
 */
export const HtmlTableSchema = z.object({
  headers: z.array(z.string().min(1).max(60)).min(1).max(8),
  rows: z.array(z.array(z.string().min(1).max(200)).min(1).max(8)).min(1).max(30),
})
export type HtmlTable = z.infer<typeof HtmlTableSchema>

/**
 * 时间轴数据点（2026-09-01 增强）：欧盟法规、技术里程碑、风险事件等。
 */
export const HtmlTimelineItemSchema = z.object({
  /** 日期/时间点（如 "2026年8月18日"） */
  date: z.string().min(1).max(40),
  /** 事件标题 */
  title: z.string().min(1).max(120),
  /** 事件描述 */
  description: z.string().min(1).max(280),
  /** 事件类型：milestone=里程碑(蓝) / regulation=监管(橙) / risk=风险(红) / default=中性(绿) */
  type: z.enum(["milestone", "regulation", "risk", "default"]).default("default"),
})
export type HtmlTimelineItem = z.infer<typeof HtmlTimelineItemSchema>

/**
 * 热力图（2026-09-01 增强）：rows × columns 的强度矩阵，纯 CSS 单元格着色。
 */
export const HtmlHeatmapSchema = z.object({
  /** 列标题（如指标：成本 / 性能 / 安全 / 环保） */
  columns: z.array(z.string().min(1).max(40)).min(1).max(8),
  /** 行标题（如企业 / 地区） */
  rows: z.array(z.string().min(1).max(40)).min(1).max(8),
  /** 单元格强度矩阵：data[i] 对应 rows[i]，每行长度 = columns.length，值 0-100 */
  data: z.array(z.array(z.number().min(0).max(100)).min(1).max(8)).min(1).max(8),
  /** 是否越高越好（true 时高分为暖色，false 时低分为暖色），默认 true */
  higherIsBetter: z.boolean().default(true),
})
export type HtmlHeatmap = z.infer<typeof HtmlHeatmapSchema>

/**
 * 五维/多维能力雷达（2026-09-01 增强）：3-8 个维度评分，纯 SVG 雷达。
 */
export const HtmlRadarAxisSchema = z.object({
  /** 维度名称（如"国内市占率"） */
  axis: z.string().min(1).max(40),
  /** 评分 0-100 */
  value: z.number().min(0).max(100),
})
export type HtmlRadarAxis = z.infer<typeof HtmlRadarAxisSchema>

export const HtmlRadarSchema = z.object({
  /** 雷达主体名称（如"宁德时代"） */
  name: z.string().min(1).max(60),
  /** 维度评分（3-8 个） */
  axes: z.array(HtmlRadarAxisSchema).min(3).max(8),
})
export type HtmlRadar = z.infer<typeof HtmlRadarSchema>

/**
 * 图表类型：bar=横向柱状（对比） / donut=甜甜圈（部分-整体）
 * timeline=时间轴 / heatmap=热力图 / radar=雷达（五维能力分析）。
 */
export const HtmlChartTypeSchema = z
  .enum(["bar", "donut", "timeline", "heatmap", "radar"])
  .default("bar")
export type HtmlChartType = z.infer<typeof HtmlChartTypeSchema>

/**
 * 单个 Tab 的结构化内容（前端模板组装成 HTML）。
 * 2026-08-30：LLM 只输出结构化数据（避免单次生成超长 HTML 超时），前端用模板渲染。
 * 2026-08-30 增强：chartType 区分柱状/甜甜圈；statCards 提供 Tab 内迷你指标卡。
 * 2026-09-01 增强：新增 timeline/heatmap/radar 三种分析图谱对应的结构化数据。
 */
export const HtmlSectionSchema = z.object({
  /** Tab id（前端 CSS :target 切换用） */
  id: z.string().min(1).max(40),
  /** Tab 标题（行业格局 / 龙头经营 / 技术路线 / 全球化 / 决策矩阵） */
  title: z.string().min(1).max(60),
  /** 该 Tab 一句话摘要 */
  summary: z.string().min(1).max(280),
  /** 要点列表 */
  bullets: z.array(z.string().min(1).max(280)).default([]),
  /** 图表类型（默认 bar=柱状对比；donut=甜甜圈部分-整体；timeline/heatmap/radar 见对应字段） */
  chartType: HtmlChartTypeSchema.optional(),
  /** Tab 内迷你指标卡（≤4 个，2026-08-30 增强） */
  statCards: z.array(KpiMetricSchema).max(4).optional(),
  /** 柱状图数据（可选） */
  barChart: z.array(HtmlBarItemSchema).max(12).optional(),
  /** 时间轴数据（可选，chartType=timeline） */
  timeline: z.array(HtmlTimelineItemSchema).max(14).optional(),
  /** 热力图数据（可选，chartType=heatmap） */
  heatmap: HtmlHeatmapSchema.optional(),
  /** 雷达图数据（可选，chartType=radar） */
  radar: HtmlRadarSchema.optional(),
  /** 表格数据（可选） */
  table: z.array(HtmlTableSchema).max(3).optional(),
})
export type HtmlSection = z.infer<typeof HtmlSectionSchema>

/** 渲染 HTML 请求 */
export const RenderHtmlRequestSchema = z.object({
  /** Markdown 合成报告 */
  synthesis: z.string().min(1).max(120_000),
  /** 研究主题 */
  topic: z.string().min(1).max(280),
  /** 来源 URL 列表 */
  sourceUrls: z.array(z.string().url()).max(200),
  /** KPI 数据（可选，由后端从 synthesis 抽取） */
  kpiMetrics: z.array(KpiMetricSchema).max(8).optional(),
  /** 行业 ID */
  industryId: z.string().optional(),
  /** 语言 */
  language: z.string().max(10).optional(),
  /** 前端选中的模型 ID（透传给后端 LLM，保证遵循前端选择） */
  model: z.string().max(64).optional(),
})
export type RenderHtmlRequest = z.infer<typeof RenderHtmlRequestSchema>

/** 渲染 HTML 响应（结构化 sections，前端模板组装成 HTML） */
export const RenderHtmlResponseSchema = z.object({
  /** 研究主题 */
  topic: z.string().min(1).max(280),
  /** 报告主标题（2026-09-04 增强：结论式标题，区别于 topic 搜索词；缺失时前端回退 topic） */
  reportTitle: z.string().max(120).optional(),
  /** 执行摘要（2026-09-04 增强：150~300 字核心结论 + 关键数字，Hero 区展示） */
  executiveSummary: z.string().max(600).optional(),
  /** 顶部 KPI 卡 */
  kpiMetrics: z.array(KpiMetricSchema).max(8),
  /** 结构化 Tab 内容（前端用模板组装成 HTML 交互大屏） */
  sections: z.array(HtmlSectionSchema).min(1).max(6),
  /** 警告信息 */
  warnings: z.array(z.string().max(280)).default([]),
  /** 报告脚注（来源清单 / 免责声明，≤500 字，2026-08-30 增强） */
  footnote: z.string().max(500).optional(),
  /** 协议版本 */
  version: VersionSchema,
  generatedAt: TimestampSchema,
})
export type RenderHtmlResponse = z.infer<typeof RenderHtmlResponseSchema>

// ─── 异步渲染 Job 协议（2026-09-01「Failed to fetch / Z.AI 超时」根因修复） ──────────────────────
//
// 根因：render-html 原为同步 HTTP 长请求（LLM 生成最长 150~300s），任何中间代理
// （宝塔反代 / Nginx router-3000 proxy_read_timeout 默认 60s）都会掐断空闲连接 →
// 浏览器 "Failed to fetch"；Z.AI 偶发超 150s 预算则整体硬失败。
// 修复：POST 启动后台 Job 立即返回（缓存命中直接 done），GET 短轮询查状态。
// 结果仍持久化在 ResearchRenderCache，Job 注册表为进程内存（去重 + 状态）。

/** sha256 十六进制缓存键（64 字符） */
export const RenderHtmlCacheKeySchema = z.string().regex(/^[a-f0-9]{64}$/, "cacheKey 必须是 sha256 十六进制")
export type RenderHtmlCacheKey = z.infer<typeof RenderHtmlCacheKeySchema>

/** POST /api/search/research/render-html 响应：缓存命中 done，否则已启动后台 Job */
export const RenderHtmlStartResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), data: RenderHtmlResponseSchema }),
  z.object({ status: z.literal("running"), cacheKey: RenderHtmlCacheKeySchema }),
])
export type RenderHtmlStartResponse = z.infer<typeof RenderHtmlStartResponseSchema>

/** GET 轮询响应：running（生成中）/ done（含结果）/ failed（含错误）/ not_found（进程重启等，客户端应重新 POST） */
export const RenderHtmlPollResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("running") }),
  z.object({ status: z.literal("done"), data: RenderHtmlResponseSchema }),
  z.object({ status: z.literal("failed"), error: z.string().min(1).max(300) }),
  z.object({ status: z.literal("not_found") }),
])
export type RenderHtmlPollResponse = z.infer<typeof RenderHtmlPollResponseSchema>

// ─── 校验工具：HTML 安全（CLAUDE.md §14 红线） ──────────────────────

/**
 * 检测 HTML 是否包含 sandbox="" 不允许的元素。
 *
 * 用于 render-html 路由后置校验：LLM 偶发输出 <script> / <canvas> / onclick 时降级处理。
 * 命中规则：<script> / <canvas> / on*= event handler（onclick/onerror/onload 等）
 * 注意：on*= 正则在 zod refine 中转义使用，避免被 IDE 误识别为自定义元素。
 */
const FORBIDDEN_HTML_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /<script[\s>]/i, label: "<script>" },
  { pattern: /<canvas[\s>]/i, label: "<canvas>" },
  { pattern: /<iframe[\s>]/i, label: "<iframe>" },
  { pattern: /\son[a-z]+\s*=/i, label: "on*= event handler" },
]

/**
 * 返回违规标签列表；空数组表示安全。
 * 后端 render-html 路由用此函数过滤 LLM 输出。
 */
export function detectUnsafeHtml(html: string): string[] {
  const violations: string[] = []
  for (const { pattern, label } of FORBIDDEN_HTML_PATTERNS) {
    if (pattern.test(html)) violations.push(label)
  }
  return violations
}
