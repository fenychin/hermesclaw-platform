/**
 * Deep Research Engine — 深度研究迭代工作流引擎（SEARCH-V3-#C5 预算驱动重构）
 *
 * Phase 2.3 + V3 重构：实现"搜索→阅读→再搜索→综合"的多轮迭代深度研究流程。
 *
 * SEARCH-V3-#C5 核心改进：
 * 1. 预算驱动：用 ResearchBudget + BudgetTracker 替代固定 MAX_ITERATIONS=5
 * 2. 证据驱动停止：新一轮无新增高质量来源时提前终止
 * 3. multiSearch 优先（免费），Tavily 仅作保底（费用高，用户明确要求）
 * 4. 确定性初始 query：按主题类型生成，不用通用"最新进展 2025"
 * 5. LLM 只接收 top-k 结构化证据卡，不接收整页 HTML
 * 6. LLM 不可用时返回 degraded evidence，不伪造研究报告
 * 7. token 预算/实际使用/connector call/cache hits 记入结果
 *
 * 三域原则：Hermes Control Kernel（规划/预算）+ OpenClaw Execution Runtime（执行）
 */

import { searchWebBatch, isTavilyAvailable, type TavilySearchResultItem } from "@orrix/agent-os/adapter"
import {
  createResearchBudget,
  BudgetTracker,
  resolveBudgetTier,
  type ResearchBudget,
  type BudgetTier,
  type ResearchBudgetInput,
} from "@orrix/agent-os/kernel"
import { callDeepSeekJson, callDeepSeekText, isProviderAvailable } from "../llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { logger } from "@/lib/logger"
import { searchDuckDuckGo } from "../connectors/github-connector"
import { multiSearch } from "./multi-search-engine"
import { tinyfishSearch, isTinyfishAvailable } from "./tinyfish-client"
import { fetchAuthoritativeNews } from "./authoritative-news-fetcher"
import { fanOutPrimarySources } from "./primary-sources"

// 权威全球信息源 + 即时社交媒体域名（2026-08-30 信息源扩展）
// 用于 TinyFish include_domains 定向：中文 query 也能捞到国际权威媒体与全球社媒官方内容
const AUTHORITY_GLOBAL_DOMAINS = [
  "reuters.com",
  "bloomberg.com",
  "apnews.com",
  "ft.com",
  "bbc.com",
  "wsj.com",
  "economist.com",
  "x.com",
  "reddit.com",
  "linkedin.com",
  "youtube.com",
]
import { sanitizeOutboundQuery } from "./outbound-query-sanitizer"
import { resolveExternalSearchPolicy, isClassificationAllowed } from "./external-search-policy"
import {
  identifyTopicType,
  getTopicExpertProfile,
  extractEntity,
  extractEntities,
} from "./topic-classifier"
import { executeConnectorDataFetch, type ConnectorSourceUsage } from "./connector-data-source"
import {
  fetchSocialMediaEvidence,
  socialEvidenceToSearchResult,
  type SocialFetchStats,
} from "./social-media-fetcher"
// Phase R: evidence-reviewer 自研路线产物，已停用（GPT Researcher 接管深度研究）
// 保留模块文件供未来降级路径使用，但不再导入到本引擎

// ─── 类型 ─────────────────────────────────────────────────────────────

export interface DeepResearchRound {
  /** 轮次编号（从 1 开始） */
  round: number
  /** 本轮搜索 queries */
  queries: string[]
  /** 搜索结果摘要 */
  resultsSummary: string
  /** 本轮发现的关键信息点 */
  findings: string[]
  /** 本轮耗时 ms */
  durationMs: number
  /** 本轮新增的来源 URL 数 */
  newSourcesCount: number
  /** 本轮 LLM token 消耗 */
  tokensUsed: number
}

export interface DeepResearchResult {
  /** 研究主题 */
  topic: string
  /** 总轮数 */
  totalRounds: number
  /** 各轮详情 */
  rounds: DeepResearchRound[]
  /** 最终综合报告 */
  synthesis: string
  /** 参考来源 URL（去重） */
  sourceUrls: string[]
  /** 总耗时 ms */
  totalDurationMs: number
  /** 执行模式 */
  mode: "llm+multi-search" | "llm+tavily" | "llm+duckduckgo" | "db-fallback"
  /** 是否降级模式 */
  degraded: boolean
  /** 预算消耗 */
  budget: {
    plannedTokens: number
    actualTokens: number
    connectorCalls: number
    cacheHits: number
    tier: BudgetTier
  }
  /** 停止原因 */
  stopReason: "budget_exhausted" | "no_new_sources" | "sufficient_evidence" | "max_rounds" | "deadline" | "llm_error" | "completed"
  /**
   * Phase D：连接器数据源使用情况。
   * 记录哪些连接器被调用、返回了多少条证据、是否成功。
   * 用于审计日志和综合报告标注数据来源。
   */
  connectorSources?: Array<{
    connectorId: string
    connectorType: string
    success: boolean
    evidenceCount: number
    error?: string
  }>
  /**
   * Phase 4：社交媒体平台抓取统计。
   * 记录 7 个原生社交平台（Reddit/Twitter/微博/知乎/微信公众号/B站/小红书）的抓取结果。
   * 用于审计日志、综合报告"研究方法"章节标注、前端展示。
   */
  socialMediaStats?: SocialFetchStats[]
  /**
   * Phase R: evidence-reviewer 自研路线产物，已停用（GPT Researcher 接管深度研究）
   * 字段保留用于向后兼容旧测试，但不再由 executeDeepResearch 填充。
   */
  // evidenceReviewStats?: ReviewStats
  // reviewedEvidence?: ReviewedEvidence[]
}

export interface DeepResearchOptions {
  /** 预算层级（覆盖自动推断） */
  budgetTier?: BudgetTier
  /** 自定义预算（覆盖 budgetTier） */
  budget?: ResearchBudget
  /** 搜索深度 */
  searchDepth?: "basic" | "advanced"
  /** 搜索时间范围（天数） */
  days?: number
  /** 最大迭代轮数（兼容旧接口，优先级低于 budget.maxRounds） */
  maxIterations?: number
  /** P1-001 修复：taskId 用于搜索溯源（AGENTS.md §3.4） */
  taskId?: string
  /** P1-001 修复：workflowRunId 用于搜索溯源（AGENTS.md §3.5） */
  workflowRunId?: string
  /**
   * Phase A：对话框勾选的连接器 ID 列表。
   * 引擎内部会在 executeSearchRound 中并行调用 connector-data-source 适配层，
   * 将连接器返回的结构化数据作为额外证据源注入到 evidenceCards。
   * 支持：conn-real-github / conn-builtin-http / conn-email / OAuth 类（凭据就绪时）。
   */
  connectorIds?: string[]
  /** Phase A：workspaceId 用于 ConnectorLease 治理（与 taskId/workflowRunId 配套） */
  workspaceId?: string
  /** Phase A：actor 用于审计日志记录 */
  actor?: string
  /**
   * Phase 4：是否启用社交媒体原生抓取（默认 true）。
   * 启用后 executeSearchRound 会并行调用 7 个社交平台抓取器：
   * Reddit / Twitter(X) / 微博 / 知乎 / 搜狗微信公众号 / B站 / 小红书。
   * 抓取结果作为额外证据源注入到 evidenceCards。
   */
  enableSocialMedia?: boolean
}

// ─── LLM JSON 格式说明（嵌入 systemPrompt，callDeepSeekJson 不支持 schema 参数）──
// ITERATION_DECISION 格式：{ needsMoreResearch, reasoning, nextQueries[], keyFindings[], confidenceScore }
// SYNTHESIS 格式：{ report, sourceUrls[] }

// ─── 降级路径（LLM 不可用时）──────────────────────────────────────────

function deepResearchFallback(topic: string, searchResults: Array<{ title: string; url: string; snippet: string }>): DeepResearchResult {
  // LLM 不可用时：返回结构化证据包，不伪造研究报告
  const sourceUrls = searchResults.map((r) => r.url).filter(Boolean)
  const evidenceList = searchResults
    .map((r, i) => `${i + 1}. **${r.title}**\n   URL: ${r.url}\n   摘要: ${r.snippet.slice(0, 200)}`)
    .join("\n\n")

  return {
    topic,
    totalRounds: 0,
    rounds: [],
    synthesis: `## ${topic}\n\n> ⚠️ 深度研究降级模式（LLM 未配置）。\n\n已收集到 ${searchResults.length} 条搜索结果，但无法生成综合分析报告。\n\n## 研究方法\n\n### 数据采集\n- **搜索引擎**：multiSearch 10 引擎聚合 + Tavily 保底 + DuckDuckGo 降级\n- **社交媒体平台**：（降级模式未启用）\n- **连接器数据源**：（降级模式未启用）\n- **迭代轮次**：0 轮（LLM 不可用，未进入迭代）\n\n### 证据分级\n- A 级（≥0.9）：官方财报 / 政府数据 / 学术论文\n- B 级（0.7-0.9）：权威媒体 / 行业报告\n- C 级（0.4-0.7）：社交媒体 / 博客 / 论坛\n\n### 搜索结果\n\n${evidenceList}\n\n## 研究局限性\n\n- **数据时效性**：降级模式下未进行多轮迭代，数据可能不完整\n- **平台覆盖**：未启用社交媒体抓取，缺少 Reddit/Twitter/微博/知乎/B站/小红书 等平台数据\n- **方法论局限**：LLM 未配置，无法进行证据分级与跨语言交叉验证\n- **建议**：配置 LLM 后重新运行深度研究以获取完整报告\n\n### 建议\n1. 手动查看上述来源\n2. 配置 LLM 后重新运行深度研究`,
    sourceUrls,
    totalDurationMs: 0,
    mode: "db-fallback",
    degraded: true,
    budget: {
      plannedTokens: 0,
      actualTokens: 0,
      connectorCalls: 0,
      cacheHits: 0,
      tier: "normal-search",
    },
    stopReason: "llm_error",
  }
}

// ─── 核心引擎 ─────────────────────────────────────────────────────────

/**
 * 执行深度研究：预算驱动 + 证据驱动停止的多轮迭代搜索 + 综合。
 *
 * 流程：
 * 1. 根据主题推断预算层级 → 创建 ResearchBudget + BudgetTracker
 * 2. 确定性初始 query 生成（按主题类型）
 * 3. 每轮：multiSearch 优先（免费）→ Tavily 保底（费用高）→ LLM 决策
 * 4. 停止条件：预算耗尽 / 无新增来源 / 置信度达标 / 最大轮次 / deadline
 * 5. 综合报告仅基于已持久化的 evidence source URLs
 *
 * 降级策略：
 * - multiSearch 失败 → Tavily 保底（仅当配置了 API Key）
 * - Tavily 也失败 → DuckDuckGo HTML 版
 * - LLM 不可用 → 返回结构化 degraded evidence，不伪造研究报告
 */
export async function executeDeepResearch(
  topic: string,
  options: DeepResearchOptions = {},
): Promise<DeepResearchResult> {
  const tavilyOk = isTavilyAvailable()
  const llmOk = isProviderAvailable("deepseek") || isProviderAvailable("anthropic")

  // Phase UX-10 修复：净化 topic，去除引号/vs/指令性前缀，避免干扰 LLM 和搜索引擎
  // 之前 LLM prompt 中传入原始 topic，LLM 容易复用引号/vs 等干扰字符生成 nextQueries
  const sanitizedTopic = sanitizeQuery(topic)

  // ─── 创建预算 ───────────────────────────────────────────────
  const budgetInput: ResearchBudgetInput = {
    intentType: "industry_research",
    frontendPrimary: "deep_research",
    depth: "deep",
  }
  const resolvedTier: BudgetTier = options.budgetTier ?? resolveBudgetTier(budgetInput)
  const budget = options.budget ?? createResearchBudget(budgetInput, { tier: resolvedTier })
  const tracker = new BudgetTracker(budget)
  const totalStart = Date.now()

  // ─── Phase 1：主题类型识别 + 专家角色注入 ───────────────────────
  const topicProfile = getTopicExpertProfile(topic)

  // ─── 初始 query 生成（确定性，按主题类型）────────────────────
  let currentQueries = generateInitialQueries(topic, budget.maxQueriesPerRound)

  // ─── 先执行一轮搜索，即使 LLM 不可用也能返回 degraded evidence ──
  let initialSearchResults: Array<{ title: string; url: string; snippet: string }> = []
  try {
    initialSearchResults = await executeSearchRound(currentQueries, budget.maxResultsPerQuery, budget.maxSnippetChars, tavilyOk, options)
    tracker.trackConnectorCall()
  } catch (err) {
    logger.warn("[DeepResearch] 初始搜索失败", {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // ─── Phase C：并行调用连接器数据源（基于 topic，不 per-query）──────────
  // 对话框勾选的连接器 ID 列表 → connector-data-source 适配层 → 结构化证据
  // 与 multiSearch/社交/新闻并行执行（这里是在初始搜索之后调用一次，结果合并到 initialSearchResults）
  let connectorSources: ConnectorSourceUsage[] = []
  if (options.connectorIds && options.connectorIds.length > 0) {
    try {
      const connectorResult = await executeConnectorDataFetch(
        options.connectorIds,
        topic,
        {
          workspaceId: options.workspaceId,
          taskId: options.taskId,
          workflowRunId: options.workflowRunId,
          actor: options.actor,
          maxSnippetChars: budget.maxSnippetChars,
          maxResultsPerConnector: budget.maxResultsPerQuery,
        },
      )
      connectorSources = connectorResult.sources
      // 把连接器返回的证据合并到 initialSearchResults
      for (const ev of connectorResult.evidence) {
        initialSearchResults.push({
          title: ev.title,
          url: ev.url,
          snippet: ev.snippet,
        })
      }
      if (connectorResult.evidence.length > 0) {
        logger.info("[DeepResearch] 连接器数据源抓取完成", {
          connectorCount: connectorResult.sources.length,
          evidenceCount: connectorResult.evidence.length,
          sources: connectorResult.sources.map((s) => `${s.connectorId}:${s.success ? "ok" : "fail"}`).join(","),
        })
      }
    } catch (err) {
      logger.warn("[DeepResearch] 连接器数据源抓取失败（整体），降级继续", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ─── Phase 4：原生社交媒体平台抓取（7 平台并行）──────────────────────
  // Reddit / Twitter(X) / 微博 / 知乎 / 搜狗微信公众号 / B站 / 小红书
  // 默认启用，可通过 options.enableSocialMedia=false 关闭
  // 单平台失败不阻断整体流程，结果合并到 initialSearchResults
  let socialMediaStats: SocialFetchStats[] = []
  const enableSocial = options.enableSocialMedia !== false // 默认 true
  if (enableSocial) {
    try {
      const socialResult = await fetchSocialMediaEvidence(topic, {
        maxResultsPerPlatform: Math.min(budget.maxResultsPerQuery, 8),
        maxSnippetChars: budget.maxSnippetChars,
        taskId: options.taskId,
        workflowRunId: options.workflowRunId,
        actor: options.actor,
      })
      socialMediaStats = socialResult.stats
      const socialSearchResults = socialEvidenceToSearchResult(socialResult.evidence)
      for (const sr of socialSearchResults) {
        initialSearchResults.push({
          title: sr.title,
          url: sr.url,
          snippet: sr.snippet,
        })
      }
      if (socialResult.evidence.length > 0) {
        logger.info("[DeepResearch] 社交媒体平台抓取完成", {
          platformCount: socialResult.stats.length,
          successCount: socialResult.stats.filter((s) => s.success).length,
          evidenceCount: socialResult.evidence.length,
          platforms: socialResult.stats.map((s) => `${s.platform}:${s.success ? s.evidenceCount : "fail"}`).join(","),
        })
      }
    } catch (err) {
      logger.warn("[DeepResearch] 社交媒体平台抓取失败（整体），降级继续", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // SEARCH-V3-#C3 修复：所有搜索引擎均失败时，不调用 LLM 生成"搜索不可用"文本并标记 success
  // 而是返回明确的 degraded 状态，让上层正确处理失败
  if (initialSearchResults.length === 0) {
    logger.warn("[DeepResearch] 所有搜索引擎均无结果，返回 degraded evidence（不调用 LLM）")
    void writeAuditLog({
      actor: "system",
      action: "deep_research.all_search_failed",
      targetType: "search",
      targetId: `dr-${topic.slice(0, 32)}`,
      detail: `所有搜索引擎（multiSearch + Tavily + DuckDuckGo）均无结果，返回 degraded evidence`,
      riskLevel: "medium",
      workspaceId: options.workspaceId ?? SYSTEM_WORKSPACE_ID,
    }).catch(() => {})
    return {
      topic,
      totalRounds: 0,
      rounds: [],
      synthesis: `## ${topic}\n\n> ⚠️ 深度研究降级模式（所有搜索引擎均无结果）。\n\n系统尝试了 multiSearch（必应RSS/百度/Google/DuckDuckGo/Brave/Yahoo）${tavilyOk ? " + Tavily 保底" : ""} + DuckDuckGo 降级，但所有引擎均未返回结果。\n\n## 研究方法\n\n### 数据采集\n- **搜索引擎**：multiSearch 10 引擎 + ${tavilyOk ? "Tavily 保底 + " : ""}DuckDuckGo 降级（全部无结果）\n- **社交媒体平台**：${socialMediaStats.length > 0 ? `${socialMediaStats.length} 个平台已尝试` : "（未启用）"}\n- **连接器数据源**：${connectorSources.length > 0 ? `${connectorSources.length} 个连接器已尝试` : "（未启用）"}\n- **迭代轮次**：0 轮（所有搜索引擎均无结果，未进入迭代）\n\n### 证据分级\n- A 级（≥0.9）：官方财报 / 政府数据 / 学术论文\n- B 级（0.7-0.9）：权威媒体 / 行业报告\n- C 级（0.4-0.7）：社交媒体 / 博客 / 论坛\n\n## 研究局限性\n\n- **数据时效性**：所有搜索引擎均无结果，无法评估数据时效\n- **平台覆盖**：${socialMediaStats.length > 0 ? "社交媒体平台已尝试但可能因反爬/网络问题无结果" : "未启用社交媒体抓取"}\n- **方法论局限**：依赖搜索引擎索引，可能因反爬限制或网络问题导致全部失败\n- **可能原因**：\n  1. 网络连接问题（国内环境可能无法访问部分国际引擎）\n  2. 搜索引擎反爬限制\n  3. 查询过于特殊或无相关内容\n\n### 建议\n1. 稍后重试\n2. 尝试更换搜索关键词\n3. 检查网络代理配置`,
      sourceUrls: [],
      totalDurationMs: Date.now() - totalStart,
      mode: "db-fallback",
      degraded: true,
      budget: {
        plannedTokens: budget.maxTotalLlmTokens,
        actualTokens: 0,
        connectorCalls: tracker.toSnapshot().connectorCalls,
        cacheHits: 0,
        tier: resolvedTier,
      },
      stopReason: "llm_error",
      connectorSources,
      socialMediaStats,
    }
  }

  // LLM 不可用时：返回 degraded evidence（不伪造研究报告）
  if (!llmOk) {
    logger.warn("[DeepResearch] LLM 未配置，降级到 degraded evidence 模式")
    void writeAuditLog({
      actor: "system",
      action: "deep_research.fallback",
      targetType: "search",
      targetId: `dr-${topic.slice(0, 32)}`,
      detail: `LLM 未配置，降级到 degraded evidence 模式（budget tier: ${resolvedTier}）`,
      riskLevel: "low",
      workspaceId: options.workspaceId ?? SYSTEM_WORKSPACE_ID,
    }).catch(() => {})
    return {
      ...deepResearchFallback(topic, initialSearchResults),
      totalDurationMs: Date.now() - totalStart,
      connectorSources,
      socialMediaStats,
    }
  }

  const rounds: DeepResearchRound[] = []
  const allFindings: string[] = []
  const allSourceUrls = new Set<string>()
  const searchMode: "llm+multi-search" | "llm+tavily" | "llm+duckduckgo" = "llm+multi-search"
  let stopReason: DeepResearchResult["stopReason"] = "completed"

  // 将初始搜索结果加入 allSourceUrls
  for (const r of initialSearchResults) {
    if (r.url) allSourceUrls.add(r.url)
  }

  // ─── 迭代循环 ───────────────────────────────────────────────
  // 轮前数据采集（初始搜索/社交/一手源/新闻）在慢网络下可能耗尽整个 deadline，
  // 而 deadline 的语义是约束"迭代阶段"而非"采集阶段"，故在此重新锚定起点。
  tracker.restartDeadline()
  for (let round = 1; round <= budget.maxRounds; round++) {
    const roundStart = Date.now()

    // 检查预算和 deadline
    if (tracker.shouldStop(round)) {
      stopReason = round > budget.maxRounds ? "max_rounds" : "budget_exhausted"
      logger.info("[DeepResearch] 预算停止", { round, stopReason, snapshot: tracker.toSnapshot() })
      break
    }

    // Step 1: 执行搜索（本轮使用 currentQueries；第 1 轮复用初始搜索结果）
    let searchResults: Array<{ title: string; url: string; snippet: string }> = []
    if (round === 1) {
      searchResults = initialSearchResults
    } else {
      try {
        searchResults = await executeSearchRound(currentQueries, budget.maxResultsPerQuery, budget.maxSnippetChars, tavilyOk, options)
        tracker.trackConnectorCall()
      } catch (err) {
        logger.warn("[DeepResearch] 搜索失败", { round, error: err instanceof Error ? err.message : String(err) })
      }
    }

    // Step 2: 构建结构化证据卡（LLM 只接收 top-k 摘要，不接收整页 HTML）
    const evidenceCards = buildEvidenceCards(searchResults, budget.maxSnippetChars)
    const newSourcesCount = countNewSources(searchResults, allSourceUrls)

    // 将新来源加入 allSourceUrls
    for (const r of searchResults) {
      if (r.url) allSourceUrls.add(r.url)
    }

    // Step 3: 证据驱动停止检查 — 本轮无新增高质量来源
    if (round > 1 && newSourcesCount === 0) {
      stopReason = "no_new_sources"
      logger.info("[DeepResearch] 证据驱动停止：无新增来源", { round })
      break
    }

    const resultsSummary = evidenceCards
      .map((card, i) => `### 证据 ${i + 1}: ${card.title}\nURL: ${card.url}\n摘要: ${card.snippet}\n`)
      .join("\n")

    // Step 4: LLM 判断是否需要继续 + 提取关键发现
    let needsMoreResearch = false
    let nextQueries: string[] = []
    let keyFindings: string[] = []
    let confidenceScore = 0
    let tokensUsed = 0

    try {
      const decisionStart = Date.now()
      // Phase 1 改进：注入专家角色 + 分析框架 + 维度覆盖度追踪
      const topicProfile = getTopicExpertProfile(topic)
      const topicType = identifyTopicType(topic)
      const coveredDimensions = Array.from(new Set(rounds.flatMap((r) => r.findings)))
        .map((f) => f.split(/[：:，,]/)[0])
        .filter(Boolean)
        .slice(0, 10)
      const uncoveredDimensions = topicProfile.dimensions.filter(
        (d) => !coveredDimensions.some((c) => c.includes(d) || d.includes(c)),
      )

      const decision = (await callDeepSeekJson({
        systemPrompt: `你是一位${topicProfile.role}。你的任务是分析当前轮次的搜索结果，评估信息完整度，并决定是否需要启动下一轮检索。

## 研究主题类型
${topicType}

## 推荐分析框架
${topicProfile.frameworks.map((f, i) => `${i + 1}. ${f}`).join("\n")}

## 研究维度覆盖度
- 已覆盖维度：${coveredDimensions.length > 0 ? coveredDimensions.join("、") : "（暂无）"}
- 未覆盖维度：${uncoveredDimensions.length > 0 ? uncoveredDimensions.join("、") : "（全部已覆盖）"}

## 决策规则（按优先级）
1. **维度完整性**：若未覆盖维度 ≥ 2 个，needsMoreResearch=true，nextQueries 应针对未覆盖维度设计定向查询
2. **证据深度**：若已有证据多为观点型（opinion）而非数据型（data/数值/百分比/金额），需补充权威数据源
3. **时效性**：若所有证据均超过 12 个月，需补充最新数据（含年份关键词）
4. **矛盾处理**：若发现数据冲突，需制定定向核实 query（针对冲突点）
5. **社交视角（强化为强制配额）**：
   - 若主题涉及公司/品牌/人物/事件，**必须**收集 ≥ 3 条社交平台证据
   - 平台覆盖要求：至少 2 个不同平台（如 Reddit + 微博，或 Twitter + 知乎）
   - 已启用 7 个原生平台：Reddit / Twitter(X) / 微博 / 知乎 / 搜狗微信公众号 / B站 / 小红书
6. **置信度评估**：所有维度覆盖 + 数据型证据 ≥ 5 条 + 无重大冲突 → confidenceScore ≥ 0.8
7. **反事实推理（新增）**：若关键结论缺少反面证据或批判性视角，需补充"批判性 query"
   - 例：若结论为"某公司前景乐观"，需补充"该公司风险/争议/做空报告"等反面 query
8. **跨语言交叉验证（新增）**：对国际主题，需补充英文 query 验证中文结论
   - 例：中文结论"比亚迪销量第一"需用英文 query "BYD sales ranking 2025" 交叉验证
9. **数据置信度分级（新增）**：
   - **A 级**（可信度 ≥ 0.9）：官方财报/政府数据/学术论文/监管文件
   - **B 级**（可信度 0.7-0.9）：权威媒体/行业报告/研究机构
   - **C 级**（可信度 0.4-0.7）：社交媒体/博客/论坛/自媒体
   - **要求**：关键结论必须有 ≥ 2 条 A/B 级证据支撑，否则 needsMoreResearch=true

## Query 设计要求
- 必须针对具体的知识缺口，避免宽泛无针对性的词汇
- 使用具体的行业名词搭配 "${new Date().getFullYear()} 最新数据" / "对比" / "占比" / "排名" 等
- 每个 query 应能从搜索引擎返回可验证的结构化数据
- 2-3 个 query，覆盖不同的未覆盖维度
- 对国际主题，至少 1 个英文 query 用于跨语言验证

返回格式必须为合法的 JSON 对象：
{
  "needsMoreResearch": boolean,
  "reasoning": string,
  "nextQueries": string[],
  "keyFindings": string[],
  "confidenceScore": number
}`,
        userPrompt: `# 研究主题\n${sanitizedTopic}\n\n# 第 ${round} 轮搜索结果（共 ${evidenceCards.length} 条证据，新增 ${newSourcesCount} 条来源）\n${resultsSummary}\n\n# 任务\n基于上述搜索结果，分析维度覆盖度，判断是否需要更多研究，并提取关键发现。`,
        // 推理 token 先于正文消耗 max_tokens：1200/1500 档在推理较长时会截断 JSON 中段，
        // 抬高天花板至 4000（max_tokens 仅为上限，按实际用量计费）。
        maxTokens: Math.max(budget.maxDecisionTokens, 4000),
        temperature: 0.3,
      })) as {
        needsMoreResearch: boolean
        reasoning: string
        nextQueries: string[]
        keyFindings: string[]
        confidenceScore?: number
      }

      needsMoreResearch = decision.needsMoreResearch
      nextQueries = decision.nextQueries ?? []
      keyFindings = decision.keyFindings ?? []
      confidenceScore = decision.confidenceScore ?? 0
      tokensUsed = budget.maxDecisionTokens // 估算（实际 token 数需从 LLM 响应获取）
      tracker.trackDecision(tokensUsed)

      logger.info("[DeepResearch] LLM 决策", {
        round,
        needsMoreResearch,
        confidenceScore,
        newSourcesCount,
        tokensUsed,
        decisionDurationMs: Date.now() - decisionStart,
      })
    } catch (err) {
      logger.warn("[DeepResearch] 迭代决策失败，终止迭代", {
        round,
        error: err instanceof Error ? err.message : String(err),
      })
      stopReason = "llm_error"
      break
    }

    allFindings.push(...keyFindings)

    rounds.push({
      round,
      queries: [...currentQueries],
      resultsSummary,
      findings: keyFindings,
      durationMs: Date.now() - roundStart,
      newSourcesCount,
      tokensUsed,
    })

    // Step 5: 停止条件检查
    // 5a. 置信度达标
    if (confidenceScore >= 0.8) {
      stopReason = "sufficient_evidence"
      logger.info("[DeepResearch] 置信度达标停止", { round, confidenceScore })
      break
    }
    // 5b. LLM 认为不需要更多研究
    if (!needsMoreResearch) {
      stopReason = "completed"
      break
    }
    // 5c. 预算耗尽
    if (tracker.shouldStop(round + 1)) {
      stopReason = "budget_exhausted"
      break
    }

    // 5d. 更新 queries 进入下一轮
  // Phase UX-10 修复：LLM 生成的 nextQueries 可能复用原始 topic 中的引号/vs/指令性前缀，
  //   这些字符会干扰搜索引擎分词，导致召回偏离主题。
  //   现在对每个 query 都经过 sanitizeQuery 净化，去除干扰字符。
  currentQueries = nextQueries
    .map((q) => sanitizeQuery(q))
    .filter((q) => q.length > 0)
    .slice(0, budget.maxQueriesPerRound)
    if (currentQueries.length === 0) {
      stopReason = "completed"
      break
    }
  }

  // ─── 综合报告生成 ──────────────────────────────────────────────
  let synthesis = ""
  let synthesisTokens = 0
  try {
    // 仅基于已持久化的 evidence source URLs
    const evidenceSummary = rounds
      .map((r) => `## 第 ${r.round} 轮\n- 搜索: ${r.queries.join("; ")}\n- 发现: ${r.findings.join("; ")}\n- 新增来源: ${r.newSourcesCount}\n`)
      .join("\n")

    const sourceList = [...allSourceUrls].map((url, i) => `${i + 1}. ${url}`).join("\n")

    // Phase D：连接器数据源使用情况摘要（注入 prompt 让 LLM 标注数据来源）
    const connectorSummaryText = connectorSources.length > 0
      ? connectorSources
          .map((cs) => `- ${cs.connectorId} (${cs.connectorType}): ${cs.success ? `✓ ${cs.evidenceCount} 条证据` : `✗ ${cs.error ?? "失败"}`}`)
          .join("\n")
      : "（未启用连接器数据源）"

    // Phase 4：社交媒体平台抓取情况摘要（注入 prompt 让 LLM 在"研究方法"章节标注）
    const socialMediaSummaryText = socialMediaStats.length > 0
      ? socialMediaStats
          .map((s) => `- ${s.platform}: ${s.success ? `✓ ${s.evidenceCount} 条证据 (${s.durationMs}ms)` : `✗ ${s.error ?? "失败"}`}`)
          .join("\n")
      : "（未启用社交媒体抓取）"

    // 纯文本综合调用（2026-09-02）：JSON 契约对巨型 Markdown（表格/Mermaid）转义脆弱，
    // 且推理 token 先行消耗 max_tokens 会让 content 截断在 JSON 字符串中段导致解析失败；
    // 纯文本输出天生容忍截断，引用来源改为从正文 [n] 标注中确定性提取。
    // 8000 下限：flash 推理 token 波动大，6000 档会被长推理吃满导致 content 空返回（run 4 实测）
    const synthesisTokenCap = Math.max(budget.maxSynthesisTokens, 8000)
    const callSynthesis = (maxTokens: number) => callDeepSeekText({
      systemPrompt: `你是一位${topicProfile.role}。请基于多轮搜索获取的所有事实和数据，撰写一份专业、详实、图文并茂、逻辑严密的中文深度研究报告。

## 质量门槛检查（首先执行）
在撰写报告前，请先评估搜索结果质量：
- 若搜索结果与主题严重偏离（如返回无关网站、计算器、料理节目等），或证据数量 < 3 条，或大部分证据为低质量（仅标题无实质内容）：
  - 必须在报告开头标注：\`> ⚠️ 搜索结果质量不足，以下报告基于有限证据生成，请审慎参考。\`
  - 不要强行编造数据或引用无关来源
- 若搜索结果质量达标（≥ 5 条与主题相关的实质证据），按正常规范撰写完整报告

## 报告撰写规范

### 1. 客观性与事实驱动（数据为核心的分析框架）
- 每一项关键结论必须有具体的搜索事实和数据支撑（百分比/金额/时间/对比关系）
- 【数字密度】每个章节至少 3 条"多数字要点"：每条要点同时携带 ≥2 个具体数值（如 "亿纬锂能 2026H1 营收 456.91 亿元，归母净利 33.01 亿元，扣非净利 24.51 亿元，扣非占比 74.2%"），禁止只有单一数字或纯定性描述的段落
- 对比必须成对出现：提到增长必带基数与增速，提到份额必带去年同期或竞对数值
- 严禁凭空捏造数据或来源

### 2. 分析框架与假设驱动（元思考先行，融合 Deep Research Skill 方法论）
- 动笔前先做元思考：从以下框架中选 1-2 个最适合本主题的分析视角——价值链分析 / 波特五力 / 技术采纳曲线 / PEST / JTBD / 类比推理 / 反事实分析，并在"研究方法"章节说明选用理由
- 报告开篇（研究概要内）给出 2-3 个待验证假设，其中至少 1 个是反直觉假设；每个假设在正文中要有对应证据链
- 报告结束前（"研究局限性"之前）必须有"### 假设裁决"小节：对每个假设逐一给出结论——已验证 / 已证伪 / 证据不足，并引用关键证据编号
- 章节按论证链组织（观察 → 分析 → 判断 → 局限）：每章只推进一个论点，标题写判断不写主题词；非显然的关键判断句末轻量标注置信度（高/中/低）

### 3. 图文并茂（专业图表体系，必须包含的可视化元素）
- **专业分析图表（Markdown 表格）**：至少 2 个表格——横向对比矩阵（≥4 主体 × 关键指标）与实体指标账单（数字画像）等；表格承载参考数据，洞见写在正文论证里
- **层级图表（graph TD）**：至少 1 个层级树——产业链上中下游 / 技术路线谱系 / 组织架构 / 政策法规层级；证据中存在真实层级关系时必须输出
- **关系图表（graph LR）**：至少 1 个关系网络——竞合关系 / 供需网络 / 股权与合作生态；实体间存在明确关系时必须输出
- **时间线与占比**：带年月事件 ≥6 条 → mermaid timeline；占比数据（合计≈100%、≤6 类）→ mermaid pie
- **图表纪律**：全文 Mermaid 图合计 ≥2 个（层级图 + 关系图优先）；每个图表只允许使用带 [n] 引用的真实数据，禁止装饰性/无数据图表；节点标签禁止 HTML 标签，用纯文本；每个图表前配一句结论式导读
- 数据可视化优先用图表/表格呈现数值关系，不使用纯文字罗列

#### 数据形态覆盖要求（下游会将本报告渲染为图表大屏，正文必须显式写入以下数据形态）
凡证据中有真实数据支撑的类别必须覆盖，且直接写入正文（不是只给结论）：
- **占比数据**：市场份额/成本结构/收入构成等部分-整体占比，逐类给出名称 + 百分比（合计约 100%，类别 ≤6 个）
- **横向对比数据**：≥4 个主体（企业/国家/技术路线）同一指标的数值对比，带单位与统计口径
- **时间事件**：≥6 条带具体年月的事件（政策落地/产能投产/技术里程碑/风险节点），每条 = 时间 + 事件 + 一句话影响
- **矩阵数据**：≥3 个实体 × ≥3 个指标的多维强弱对比（原始数值或 0-100 相对分），以表格呈现
- **维度评分**：对 1-3 个核心主体给出 3-8 个维度的相对评分（如市占率/盈利能力/技术储备/全球化/成本控制），并说明评分依据
- **实体子分析**：对头部 2-3 个主体各给一段"数字画像"：营收/利润/毛利率/份额/增速等多指标并列拆解
若某类数据在证据中确实不存在，在"研究局限性"章节说明缺失原因，禁止编造。

### 4. 结构化排版（按主题类型差异化）
${topicProfile.reportStructure}

### 5. 文献交叉引用（Citation）
- 报告正文每一处事实引用处使用 \`[n]\` 格式标注参考来源，n 为文末"可用来源列表"中的条目编号
- 只能使用列表中真实存在的编号，严禁虚构编号或引用列表之外的来源

### 6. Mermaid 图表示例（层级图 + 关系图）
层级图表（graph TD，产业链/技术谱系/组织架构）：
\`\`\`mermaid
graph TD
  A[上游原材料] --> B[中游制造]
  B --> C[下游应用]
  B --> D[主要玩家1]
  B --> E[主要玩家2]
\`\`\`
关系图表（graph LR，竞合/供需/生态网络）：
\`\`\`mermaid
graph LR
  A[主体A] -- 供应 --> B[主体B]
  A -- 竞争 --> C[主体C]
  B -- 合作 --> D[主体D]
\`\`\`

### 7. 数据来源标注（Phase D）
本次研究启用了以下连接器数据源，请在报告末尾添加"## 数据来源说明"章节，列出各数据源的 contribution：
${connectorSummaryText}

对于来自连接器的数据（如 GitHub README、HTTP 抓取页面），请在引用处额外标注来源类型，例如：\`[n] (GitHub repo)\` 或 \`[n] (HTTP 抓取)\`。

### 8. 方法论透明度（新增）
- 报告开头必须包含"## 研究方法"章节，说明：
  - 使用了哪些搜索引擎（multiSearch 10 引擎 / Tavily / DuckDuckGo 降级）
  - 扇出了哪些一手专业源（学术论文 / 监管一手文件 / 技术社区，及各类实际命中条数）
  - 抓取了哪些社交媒体平台（Reddit / Twitter / 微博 / 知乎 / 微信公众号 / B站 / 小红书）
  - 共进行多少轮迭代搜索
  - 证据分级分布（A 级官方/B 级权威媒体/C 级社交 各多少条）
  - 数据采集时间范围

**本次社交媒体抓取统计**：
${socialMediaSummaryText}

**本次连接器数据源统计**：
${connectorSummaryText}

### 9. 局限性与未知自陈（新增）
- 报告结尾必须包含"## 研究局限性"章节：
  - 数据时效性局限（如"部分数据截至 YYYY-MM，可能未反映最新变化"）
  - 平台覆盖局限（如"未覆盖 TikTok/抖音视频内容"或"小红书数据仅摘要"）
  - 语言局限（如"主要基于中英文证据，其他语种未覆盖"）
  - 方法论局限（如"依赖搜索引擎索引，可能遗漏未索引内容"）
- "### 我还不知道什么"小节：诚实列出本报告未能回答的关键问题（证据完全缺失或相互矛盾无法裁决的），禁止用推测填充；读者据此判断报告边界
- 关键结论必须标注确定性：非显然的判断句末以（置信度：高/中/低）轻量标注，禁止把低置信结论写成定论

### 10. 数据冲突显式标注（新增）
- 发现数据冲突时，必须在正文中用引用块标注：
  > ⚠️ **数据冲突**：关于 [指标/事件]，来源 A 与来源 B 存在差异
  > - 来源 A [n]：数值/观点 1
  > - 来源 B [n]：数值/观点 2
  > - **本报告采纳**：数值/观点 1
  > - **采纳理由**：来源 A 为官方财报（A 级），可信度高于来源 B 的媒体报道（B 级）
- 所有冲突必须在"## 研究局限性"章节汇总列出

### 11. 信源多样化与一手来源硬性要求（2026-09-02 信息源扩展）
- 可用来源中带 **[论文]**（arXiv/Semantic Scholar/OpenAlex）、**[监管一手]**（SEC EDGAR/Federal Register）、**[社区]**（Hacker News）前缀的条目是本轮专门扇出的一手专业源，必须区别对待：
  - 涉及技术原理/科学依据的论断，优先引用 [论文] 来源
  - 涉及政策/监管/财务披露的论断，优先引用 [监管一手] 来源
  - [社区] 来源仅用于行业情绪与一线从业者视角；仅凭社区来源支撑的论断必须降级表述（如"据社区讨论"），不得作为关键结论的唯一依据
- 若某类一手源在可用来源中缺失，说明该主题本轮未检索到相关一手信息，禁止虚构一手来源
- **研究缺口**：在"## 研究局限性"章节末尾增加"### 信息源缺口"小节，逐条列出：哪些维度缺一手证据（如"缺少该主题近 12 个月同行评审论文"）、建议的后续检索方向（如"建议定向检索 XX 领域预印本/官方年报全文"）

## 输出格式（严格遵守）
直接输出 Markdown 报告正文本身：
- 第一行即报告标题（# 开头），禁止输出 JSON、禁止用代码块包裹全文、禁止任何解释性文字
- "## 研究局限性"之前必须有"### 假设裁决"小节（见第 2 章要求）；"## 研究局限性"内必须含"### 我还不知道什么"与"### 信息源缺口"小节
- 报告必须完整收尾，以"## 研究局限性"（含上述两个小节）作为最后章节

可用来源列表：
${sourceList}`,
      userPrompt: `# 研究主题\n${sanitizedTopic}\n\n# 多轮研究结果\n${evidenceSummary}\n\n# 任务\n撰写综合研究报告。引用时仅使用下方"可用来源列表"中的 [n] 编号。`,
      maxTokens,
    })

    // 空返回韧性（run 4/5 实测）：flash 推理 token 随证据量波动，偶发 200 但 content 为空
    // （finish_reason=length 时推理吃满 max_tokens）；重试一次并抬高天花板至 12000 对抗截断。
    try {
      synthesis = await callSynthesis(synthesisTokenCap)
    } catch (firstErr) {
      logger.warn("[DeepResearch] 综合调用首次失败，抬高 token 天花板重试", {
        error: firstErr instanceof Error ? firstErr.message : String(firstErr),
      })
      await new Promise((resolve) => setTimeout(resolve, 2000))
      synthesis = await callSynthesis(Math.max(synthesisTokenCap, 12000))
    }

    synthesisTokens = synthesisTokenCap
    tracker.trackSynthesis(synthesisTokens)

    // 从正文 [n] 标注确定性提取引用编号 → 映射回来源 URL（sourceList 与 allSourceUrls 同序）
    const allUrls = [...allSourceUrls]
    const citedNums = new Set<number>()
    for (const match of synthesis.matchAll(/\[(\d{1,3})\]/g)) {
      const raw = match[1]
      const n = raw ? Number.parseInt(raw, 10) : Number.NaN
      if (n >= 1 && n <= allUrls.length) citedNums.add(n)
    }
    // 只保留被引用的 URL（防止虚构）；零引用时保留全部来源
    if (citedNums.size > 0) {
      const citedUrls = [...citedNums]
        .sort((a, b) => a - b)
        .map((n) => allUrls[n - 1])
        .filter((url): url is string => Boolean(url))
      allSourceUrls.clear()
      citedUrls.forEach((url) => allSourceUrls.add(url))
    }
  } catch (err) {
    logger.error("[DeepResearch] 综合报告生成失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    synthesis = `## ${topic}\n\n> ⚠️ 综合报告生成失败（LLM 调用异常）。\n\n研究数据已收集（${rounds.length} 轮），但 LLM 综合报告生成失败。以下是已收集的关键发现。\n\n## 研究方法\n\n### 数据采集\n- **搜索引擎**：multiSearch 10 引擎聚合 + ${tavilyOk ? "Tavily 保底 + " : ""}DuckDuckGo 降级\n- **社交媒体平台**：${socialMediaStats.length > 0 ? `${socialMediaStats.length} 个平台（${socialMediaStats.filter(s => s.success).length} 个成功）` : "（未启用）"}\n- **连接器数据源**：${connectorSources.length > 0 ? `${connectorSources.length} 个连接器（${connectorSources.filter(c => c.success).length} 个成功）` : "（未启用）"}\n- **迭代轮次**：${rounds.length} 轮\n\n### 证据分级\n- A 级（≥0.9）：官方财报 / 政府数据 / 学术论文\n- B 级（0.7-0.9）：权威媒体 / 行业报告\n- C 级（0.4-0.7）：社交媒体 / 博客 / 论坛\n\n### 关键发现\n${allFindings.map((f) => `- ${f}`).join("\n")}\n\n### 来源\n${[...allSourceUrls].map((u, i) => `${i + 1}. ${u}`).join("\n")}\n\n## 研究局限性\n\n- **数据时效性**：LLM 综合报告生成失败，无法评估数据时效\n- **平台覆盖**：${socialMediaStats.length > 0 ? "社交媒体平台已尝试，但因 LLM 异常未能生成完整分析" : "未启用社交媒体抓取"}\n- **方法论局限**：LLM 调用异常，无法进行证据分级与跨语言交叉验证\n- **建议**：检查 LLM 配置后重新运行深度研究`
    stopReason = "llm_error"
  }

  const snapshot = tracker.toSnapshot()
  return {
    topic,
    totalRounds: rounds.length,
    rounds,
    synthesis,
    sourceUrls: [...allSourceUrls],
    totalDurationMs: Date.now() - totalStart,
    mode: searchMode,
    degraded: false,
    budget: {
      plannedTokens: snapshot.plannedTokens,
      actualTokens: snapshot.actualTokens,
      connectorCalls: snapshot.connectorCalls,
      cacheHits: snapshot.cacheHits,
      tier: resolvedTier,
    },
    stopReason,
    connectorSources,
    socialMediaStats,
  }
}

// ─── 搜索执行（multiSearch 优先 + 社交媒体 + 新闻源，Tavily 保底）─────────

/**
 * 执行一轮搜索：multiSearch 优先（免费），并行抓取社交媒体 + 新闻源，Tavily 保底（费用高）。
 * Phase 1 改进：扩大搜索广度，覆盖社交媒体公开索引 + 新闻源。
 */
async function executeSearchRound(
  queries: string[],
  maxResultsPerQuery: number,
  maxSnippetChars: number,
  tavilyOk: boolean,
  options: DeepResearchOptions = {},
): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const results: Array<{ title: string; url: string; snippet: string }> = []

  // G5：解析工作空间外部搜索外发策略（TinyFish/Tavily 均受其约束；DDG/multiSearch 本地免费链不受限）
  const policy = await resolveExternalSearchPolicy(options.workspaceId)

  for (const query of queries) {
    // 0. 首选源：TinyFish（免费、结构化 JSON、rank-stable；G2 脱敏 + G5 租户门控在 client 内部）
    //    失败/未配置 Key → 静默降级到 multiSearch + Tavily + DDG 现有降级链
    if (isTinyfishAvailable() && policy.enabled) {
      try {
        const tfResults = await tinyfishSearch(query, {
          maxResults: maxResultsPerQuery,
          workspaceId: options.workspaceId,
        })
        for (const r of tfResults) {
          results.push({
            title: r.title,
            url: r.url,
            snippet: r.snippet.slice(0, maxSnippetChars),
          })
        }
      } catch (err) {
        logger.warn("[DeepResearch] TinyFish 首选源失败，降级到 multiSearch", {
          query: query.slice(0, 50),
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    // 0.5 权威全球源定向（2026-08-30 信息源扩展）：TinyFish include_domains 定向国际权威媒体 +
    //    全球社媒官方内容，解决「中文 query 信息源全国内」。失败静默（不阻断主流程）。
    if (isTinyfishAvailable() && policy.enabled) {
      try {
        const tfaResults = await tinyfishSearch(query, {
          maxResults: 4,
          includeDomains: AUTHORITY_GLOBAL_DOMAINS,
          location: "global",
          workspaceId: options.workspaceId,
        })
        for (const r of tfaResults) {
          results.push({
            title: `[全球权威] ${r.title}`,
            url: r.url,
            snippet: r.snippet.slice(0, maxSnippetChars),
          })
        }
      } catch (err) {
        logger.warn("[DeepResearch] TinyFish 权威全球源定向失败（忽略）", {
          query: query.slice(0, 50),
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    // 0.6 一手专业源扇出（2026-09-02 信息源扩展）：学术论文（arXiv/Semantic Scholar/OpenAlex）
    //     + 监管一手文件（SEC EDGAR/Federal Register）+ 技术社区讨论（HN Algolia）。
    //     三类源并行、失败静默；title 带 [论文]/[监管一手]/[社区] 前缀供综合 prompt 识别。
    try {
      const primaryResults = await fanOutPrimarySources(query)
      results.push(...primaryResults)
    } catch (err) {
      logger.warn("[DeepResearch] 一手专业源扇出失败（忽略）", {
        query: query.slice(0, 50),
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 1. 优先使用 multiSearch（6 引擎免费聚合 + 内部 TinyFish/Exa 门控）
    try {
      const multiResult = await multiSearch(query, 3, false, { workspaceId: options.workspaceId })
      for (const r of multiResult.results.slice(0, maxResultsPerQuery)) {
        results.push({
          title: r.title,
          url: r.link,
          snippet: r.snippet.slice(0, maxSnippetChars),
        })
      }
    } catch (err) {
      logger.warn("[DeepResearch] multiSearch 失败，尝试 Tavily 保底", {
        query: query.slice(0, 50),
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 2. 并行抓取社交媒体公开索引 + 新闻源（Phase 1 新增）
    //    仅对非 URL 查询触发，避免对单 URL 重复抓取
    const isUrlQuery = /^https?:\/\//i.test(query)
    if (!isUrlQuery) {
      const [socialResults, newsResults] = await Promise.allSettled([
        executeSocialSearch(query, maxResultsPerQuery, maxSnippetChars, options),
        executeNewsSearch(query, maxResultsPerQuery, maxSnippetChars),
      ])

      if (socialResults.status === "fulfilled") {
        results.push(...socialResults.value)
      }
      if (newsResults.status === "fulfilled") {
        results.push(...newsResults.value)
      }
    }

    // 3. 结果仍不足 → Tavily 保底（仅当配置了 API Key 且 G5 允许外部搜索）
    const qGate = sanitizeOutboundQuery(query)
    const tavilyAllowed = tavilyOk
      && !qGate.restricted
      && policy.enabled
      && isClassificationAllowed(qGate.classification, policy.classificationCeiling)
    if (results.length < maxResultsPerQuery && tavilyAllowed) {
      try {
        logger.info("[DeepResearch] searchWebBatch 调用", { taskId: options.taskId, workflowRunId: options.workflowRunId, query: query.slice(0, 50) })
        const tavilyResults = await searchWebBatch([qGate.sanitizedQuery], {
          searchDepth: "basic",
          topic: "general",
          maxResults: maxResultsPerQuery,
          includeAnswer: false,
        })
        for (const item of (tavilyResults[0]?.results ?? [])) {
          results.push({
            title: item.title,
            url: item.url,
            snippet: (item.content ?? "").slice(0, maxSnippetChars),
          })
        }
      } catch (err) {
        logger.warn("[DeepResearch] Tavily 保底也失败，降级到 DuckDuckGo", {
          query: query.slice(0, 50),
          error: err instanceof Error ? err.message : String(err),
        })
        // 4. Tavily 也失败 → DuckDuckGo HTML 版（RESTRICTED 查询一律不外发）
        if (!qGate.restricted) {
          try {
            const ddgResults = await searchDuckDuckGoAsTavily(qGate.sanitizedQuery)
            for (const item of (ddgResults?.results ?? [])) {
              results.push({
                title: item.title,
                url: item.url,
                snippet: (item.content ?? "").slice(0, maxSnippetChars),
              })
            }
          } catch {
            // 所有搜索引擎都失败，跳过这个 query
          }
        }
      }
    } else if (results.length < maxResultsPerQuery && !qGate.restricted) {
      // Tavily 未配置 / 未启用外部搜索，直接用 DuckDuckGo（本地免费降级链；RESTRICTED 不外发）
      try {
        const ddgResults = await searchDuckDuckGoAsTavily(qGate.sanitizedQuery)
        for (const item of (ddgResults?.results ?? [])) {
          results.push({
            title: item.title,
            url: item.url,
            snippet: (item.content ?? "").slice(0, maxSnippetChars),
          })
        }
      } catch {
        // DuckDuckGo 也失败，跳过
      }
    }
  }

  return results
}

// ─── 社交媒体公开索引搜索（Phase 1 新增）──────────────────────────────

/**
 * 社交媒体公开索引搜索：通过 site: 查询构建，复用 multiSearch 引擎抓取。
 *
 * 合规策略（遵循 social-connector.ts 约束）：
 * - 仅抓取搜索引擎索引的公开摘要（indexed-snippet）
 * - 不直接抓取社交页面（避免违反平台 ToS）
 * - 不绕过 CAPTCHA / 登录墙
 * - 覆盖 4 个平台：LinkedIn / Twitter / Reddit / 微博
 *
 * @param query 用户查询（非 URL）
 * @returns 搜索结果数组（含 sourceKind: "indexed-snippet" 标记的社交平台结果）
 */
async function executeSocialSearch(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
  options: DeepResearchOptions,
): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const results: Array<{ title: string; url: string; snippet: string }> = []

  // 提取核心实体名（公司/品牌/人物）—— Phase UX-10：多实体支持
  const entities = extractEntities(query)
  const entity = entities[0] ?? extractEntity(query) ?? query.slice(0, 30)
  const topicProfile = getTopicExpertProfile(query)

  // 按主题类型选择社交平台
  const platforms = topicProfile.socialPlatforms.slice(0, 4)
  if (platforms.length === 0) return results

  // 构建 site: OR 查询（一次搜索覆盖多平台）
  // Phase UX-10：多实体场景用 "实体1 OR 宣传2" 确保两家公司都被搜索到
  const entityQuery = entities.length > 1
    ? entities.slice(0, 2).join(" OR ")
    : entity
  const siteQuery = `${entityQuery} site:${platforms.join(" OR site:")}`

  try {
    const socialResult = await multiSearch(siteQuery, 2, false)
    for (const r of socialResult.results.slice(0, maxResults)) {
      results.push({
        title: `[社交] ${r.title}`,
        url: r.link,
        snippet: r.snippet.slice(0, maxSnippetChars),
      })
    }

    if (results.length > 0) {
      logger.info("[DeepResearch] 社交媒体搜索完成", {
        taskId: options.taskId,
        entity,
        platforms: platforms.join(","),
        count: results.length,
      })
    }
  } catch (err) {
    logger.warn("[DeepResearch] 社交媒体搜索失败", {
      entity,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return results
}

// ─── 新闻源搜索（Phase 1 新增）────────────────────────────────────────

/**
 * 新闻源搜索：通过 Google News + Bing News site: 查询抓取最新新闻。
 *
 * @param query 用户查询
 * @returns 新闻搜索结果数组
 */
async function executeNewsSearch(
  query: string,
  maxResults: number,
  maxSnippetChars: number,
): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const results: Array<{ title: string; url: string; snippet: string }> = []

  // 2026-08-30 信息源扩展：优先用权威媒体 RSS 聚合（Google News RSS 按实体覆盖
  // Reuters/Bloomberg/AP/FT/BBC 等国际权威媒体），解决「信息源基本都是国内」；
  // 失败降级到 site: 新闻索引摘要。
  const entity = extractEntity(query) || query.slice(0, 30)

  try {
    const newsItems = await fetchAuthoritativeNews(entity, maxResults)
    for (const r of newsItems) {
      results.push({
        title: `[权威媒体] ${r.title}`,
        url: r.link,
        snippet: r.snippet.slice(0, maxSnippetChars),
      })
    }

    if (results.length > 0) {
      logger.info("[DeepResearch] 权威媒体 RSS 搜索完成", {
        query: query.slice(0, 50),
        count: results.length,
      })
      return results
    }
  } catch (err) {
    logger.warn("[DeepResearch] 权威媒体 RSS 搜索失败，降级 site: 索引", {
      query: query.slice(0, 50),
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 兜底：site: 新闻索引摘要（原有逻辑）
  const newsQuery = `${query} site:news.google.com OR site:cn.bing.com/news OR site:news.baidu.com`
  try {
    const newsResult = await multiSearch(newsQuery, 2, false)
    for (const r of newsResult.results.slice(0, maxResults)) {
      results.push({
        title: `[新闻] ${r.title}`,
        url: r.link,
        snippet: r.snippet.slice(0, maxSnippetChars),
      })
    }

    if (results.length > 0) {
      logger.info("[DeepResearch] 新闻源搜索完成", {
        query: query.slice(0, 50),
        count: results.length,
      })
    }
  } catch (err) {
    logger.warn("[DeepResearch] 新闻源搜索失败", {
      query: query.slice(0, 50),
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return results
}

// ─── 证据卡构建 ───────────────────────────────────────────────────────

/**
 * 构建结构化证据卡：LLM 只接收 top-k 摘要，不接收整页 HTML。
 */
function buildEvidenceCards(
  results: Array<{ title: string; url: string; snippet: string }>,
  maxSnippetChars: number,
): Array<{ title: string; url: string; snippet: string }> {
  // 去重（按 URL）
  const seen = new Set<string>()
  const cards: Array<{ title: string; url: string; snippet: string }> = []
  for (const r of results) {
    if (!r.url || seen.has(r.url)) continue
    seen.add(r.url)
    cards.push({
      title: r.title.slice(0, 200),
      url: r.url,
      snippet: r.snippet.slice(0, maxSnippetChars),
    })
  }
  return cards
}

/**
 * 统计本轮新增的来源 URL 数。
 */
function countNewSources(
  results: Array<{ url: string }>,
  existingUrls: Set<string>,
): number {
  let count = 0
  for (const r of results) {
    if (r.url && !existingUrls.has(r.url)) {
      count++
    }
  }
  return count
}

// ─── DuckDuckGo 降级搜索（兼容旧接口）─────────────────────────────────

/**
 * 无 Tavily/multiSearch 时的降级搜索：用 DuckDuckGo HTML 版替代。
 */
async function searchDuckDuckGoAsTavily(query: string): Promise<{ results: TavilySearchResultItem[] } | null> {
  try {
    // P1-001 修复：搜索溯源日志（DuckDuckGo 降级路径）
    logger.info("[DeepResearch] searchDuckDuckGo 降级调用", { query: query.slice(0, 50) })
    const raw = await searchDuckDuckGo(query)
    const items: TavilySearchResultItem[] = []
    const blocks = raw.split(/\n\n+/)
    for (const block of blocks) {
      const titleMatch = block.match(/\[\d+\]\s*(.+)/)
      const linkMatch = block.match(/链接:\s*(https?:\/\/\S+)/)
      const snippetMatch = block.match(/摘要:\s*(.+)/)
      if (titleMatch && linkMatch) {
        items.push({
          title: titleMatch[1].trim(),
          url: linkMatch[1].trim(),
          content: snippetMatch?.[1]?.trim() ?? "",
          score: 0.5,
        })
      }
    }
    return { results: items }
  } catch {
    return null
  }
}

// ─── 确定性初始 query 生成（按主题类型 + 多维度）────────────────────────

/**
 * 净化搜索查询：去除干扰搜索引擎分词的字符，保留核心语义。
 *
 * 问题：用户输入可能含单引号、双引号、vs、书名号等，这些字符会干扰搜索引擎分词，
 *       导致召回偏离主题（如返回 deepin系统、Facebook 等无关结果）。
 *
 * 净化规则：
 * 1. 去除引号（单引号/双引号/中文引号）
 * 2. 去除"深度研究"、"剖析"等指令性前缀（这些是用户对系统的指令，不是搜索内容）
 * 3. 将 " vs " 替换为 " 对比 "（搜索引擎对"对比"的分词更好）
 * 4. 去除冗余空格
 * 5. 限制长度（避免超长 query 导致搜索引擎拒绝或召回质量下降）
 */
function sanitizeQuery(topic: string): string {
  let q = topic

  // 1. 去除指令性前缀（用户对系统的指令，不是搜索内容）
  q = q.replace(/^深度研究\s*/i, "")
  q = q.replace(/^深度分析\s*/i, "")
  q = q.replace(/^剖析\s*/i, "")
  q = q.replace(/^研究\s*/i, "")
  q = q.replace(/^分析\s*/i, "")

  // 2. 去除引号（单引号/双引号/中文引号）
  q = q.replace(/['""''「」『』]/g, "")

  // 3. 将 " vs " / " VS " 替换为 " 对比 "（搜索引擎对"对比"分词更好）
  q = q.replace(/\s+vs\s+/gi, " 对比 ")
  q = q.replace(/\s+VS\s+/g, " 对比 ")

  // 4. 去除冗余空格
  q = q.replace(/\s+/g, " ").trim()

  // 5. 限制长度（搜索引擎一般支持 2000 字符 URL，但 query 内容建议 < 100 字符以保证召回质量）
  if (q.length > 100) {
    q = q.substring(0, 100)
  }

  return q
}

/**
 * 基于用户问题生成初始搜索 query。
 * Phase 1 改进：按主题类型差异化生成，覆盖多维度 + 社交媒体 + 新闻源。
 * Phase UX-10 修复：
 *   1. 查询净化：去除引号/vs/指令性前缀，避免干扰搜索引擎分词
 *   2. 多实体支持：extractEntities 返回所有实体（如"比亚迪"+"特斯拉"）
 *   3. 衍生 query 用净化后的核心查询，而非原始 topic
 *
 * 策略：
 * - URL：仅该 URL（不生成无关扩展查询）
 * - 主题类型识别 → 注入对应维度的 query
 * - 实体名提取 → site: 社交平台查询（支持多实体）
 * - 时间维度 → 历史数据 + 最新动态
 */
function generateInitialQueries(topic: string, maxQueries: number): string[] {
  const queries: string[] = []

  // 判断是否为 URL
  const isUrl = /^https?:\/\//i.test(topic)
  const currentYear = new Date().getFullYear()

  if (isUrl) {
    // URL：仅该 URL，不生成无关扩展查询
    queries.push(topic)
    return queries.slice(0, maxQueries)
  }

  // Phase UX-10：净化查询，去除引号/vs/指令性前缀
  const sanitizedTopic = sanitizeQuery(topic)

  // 1. 主题全景查询（必选）—— 用净化后的查询
  queries.push(sanitizedTopic)

  // 2. 主题类型识别 + 专家角色配置
  const topicType = identifyTopicType(topic)
  const profile = getTopicExpertProfile(topic)
  const entities = extractEntities(topic) // Phase UX-10：多实体提取
  const primaryEntity = entities[0] ?? extractEntity(topic)

  // 3. 按主题类型维度生成 query（最多 2 个维度，避免 query 过多）
  const dimensionsToCover = profile.dimensions.slice(0, 2)
  for (const dim of dimensionsToCover) {
    // Phase UX-10：衍生 query 用净化后的核心查询 + 实体（若有）
    const queryBase = primaryEntity ? `${entities.join(" ")} ${dim}` : `${sanitizedTopic} ${dim}`
    if (topicType === "market_analysis") {
      queries.push(`${queryBase} ${currentYear} 数据 排名`)
    } else if (topicType === "company_investigation") {
      queries.push(`${queryBase} ${currentYear} 财报 官方`)
    } else if (topicType === "tech_trend") {
      queries.push(`${queryBase} ${currentYear} 突破 进展`)
    } else if (topicType === "industry_research") {
      queries.push(`${queryBase} ${currentYear} 报告 白皮书`)
    } else if (topicType === "event_tracking") {
      queries.push(`${queryBase} ${currentYear} 最新 动态`)
    } else if (topicType === "competitive_intelligence") {
      // Phase UX-10：竞争情报类主题，强调对比维度
      queries.push(`${queryBase} ${currentYear} 对比 竞争`)
    } else {
      queries.push(`${queryBase} ${currentYear} 分析`)
    }
  }

  // 4. 社交媒体 site: 查询（公司/品牌/人物类主题必选）
  // Phase UX-10：多实体场景，为每个实体生成社交查询（或合并查询）
  if (
    entities.length > 0 &&
    (topicType === "company_investigation" ||
      topicType === "industry_research" ||
      topicType === "market_analysis" ||
      topicType === "competitive_intelligence")
  ) {
    if (entities.length === 1) {
      queries.push(`${entities[0]} site:linkedin.com OR site:twitter.com OR site:reddit.com OR site:weibo.com`)
    } else {
      // 多实体：为每个实体生成独立社交查询，确保都能被抓取到
      for (const entity of entities.slice(0, 2)) {
        queries.push(`${entity} site:linkedin.com OR site:twitter.com OR site:reddit.com OR site:weibo.com`)
      }
    }
  }

  // 5. 新闻时效查询
  queries.push(`${sanitizedTopic} 最新动态 ${currentYear} 新闻`)

  return queries.slice(0, maxQueries)
}
