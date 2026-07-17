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

import { searchWebBatch, isTavilyAvailable, type TavilySearchResultItem } from "@hermesclaw/openclaw-adapter"
import {
  createResearchBudget,
  BudgetTracker,
  resolveBudgetTier,
  type ResearchBudget,
  type BudgetTier,
  type ResearchBudgetInput,
} from "@hermesclaw/hermes-kernel"
import { callDeepSeekJson, isProviderAvailable, type LlmTokenUsage } from "../llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { searchDuckDuckGo } from "../connectors/github-connector"
import { multiSearch } from "./multi-search-engine"

// ─── 类型 ─────────────────────────────────────────────────────────────

/**
 * P4-1 技术债清理(2026-07-17): DuckDuckGo 降级解析正则常量。
 * 旧版在 deep-research-engine.ts 生产代码与 __tests__/deep-research-engine.test.ts 测试中逐字符复制,
 * 生产解析逻辑变更会导致测试静默漂移。现统一导出, 测试 import 复用。
 */
export const DDG_BLOCK_TITLE_REGEX = /\[\d+\]\s*(.+)/
export const DDG_BLOCK_LINK_REGEX = /链接:\s*(https?:\/\/\S+)/
export const DDG_BLOCK_SNIPPET_REGEX = /摘要:\s*(.+)/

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
}

/**
 * P3-3.3 修复(2026-07-17): 单轮搜索实际命中的搜索引擎。
 * 优先级: multi-search (3) > tavily (2) > duckduckgo (1)。
 * 一轮内若不同 query 命中不同引擎, 取优先级最低者 (反映"最降级程度")。
 */
type SearchEngineUsed = "multi-search" | "tavily" | "duckduckgo"

/** 引擎优先级数值 (越大优先级越高) */
const ENGINE_PRIORITY: Record<SearchEngineUsed, number> = {
  "multi-search": 3,
  tavily: 2,
  duckduckgo: 1,
}

/**
 * 将候选引擎与当前记录的引擎按"取最低优先级"策略合并。
 * 用于在一轮内多个 query 命中不同引擎时反映"最降级程度"。
 */
function downgradeEngine(current: SearchEngineUsed, candidate: SearchEngineUsed): SearchEngineUsed {
  return ENGINE_PRIORITY[candidate] < ENGINE_PRIORITY[current] ? candidate : current
}

/** 将 SearchEngineUsed 映射为 DeepResearchResult.mode 的取值 */
function engineToMode(engine: SearchEngineUsed): DeepResearchResult["mode"] {
  switch (engine) {
    case "multi-search":
      return "llm+multi-search"
    case "tavily":
      return "llm+tavily"
    case "duckduckgo":
      return "llm+duckduckgo"
  }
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
    synthesis: `## ${topic}\n\n> ⚠️ 深度研究降级模式（LLM 未配置）。\n\n已收集到 ${searchResults.length} 条搜索结果，但无法生成综合分析报告。\n\n### 搜索结果\n\n${evidenceList}\n\n### 建议\n1. 手动查看上述来源\n2. 配置 LLM 后重新运行深度研究`,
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

  // ─── 创建预算 ───────────────────────────────────────────────
  const budgetInput: ResearchBudgetInput = {
    intentType: "industry_research",
    frontendPrimary: "deep_research",
    depth: "deep",
  }
  const resolvedTier: BudgetTier = options.budgetTier ?? resolveBudgetTier(budgetInput)
  const budget = options.budget ?? createResearchBudget(budgetInput)
  const tracker = new BudgetTracker(budget)
  const totalStart = Date.now()

  // ─── 初始 query 生成（确定性，按主题类型）────────────────────
  let currentQueries = generateInitialQueries(topic, budget.maxQueriesPerRound)

  // ─── 先执行一轮搜索，即使 LLM 不可用也能返回 degraded evidence ──
  let initialSearchResults: Array<{ title: string; url: string; snippet: string }> = []
  // P3-3.3: 跟踪实际命中的搜索引擎, 替代旧版硬编码 "llm+multi-search"
  let searchEngine: SearchEngineUsed | null = null
  try {
    const initialSearch = await executeSearchRound(currentQueries, budget.maxResultsPerQuery, budget.maxSnippetChars, tavilyOk, options)
    initialSearchResults = initialSearch.results
    searchEngine = initialSearch.engine
    tracker.trackConnectorCall()
  } catch (err) {
    logger.warn("[DeepResearch] 初始搜索失败", {
      error: err instanceof Error ? err.message : String(err),
    })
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
      workspaceId: "system",
    }).catch(() => {})
    return {
      topic,
      totalRounds: 0,
      rounds: [],
      synthesis: `## ${topic}\n\n> ⚠️ 深度研究降级模式（所有搜索引擎均无结果）。\n\n系统尝试了 multiSearch（必应RSS/百度/Google/DuckDuckGo/Brave/Yahoo）${tavilyOk ? " + Tavily 保底" : ""} + DuckDuckGo 降级，但所有引擎均未返回结果。\n\n可能原因：\n1. 网络连接问题（国内环境可能无法访问部分国际引擎）\n2. 搜索引擎反爬限制\n3. 查询过于特殊或无相关内容\n\n建议：\n1. 稍后重试\n2. 尝试更换搜索关键词\n3. 检查网络代理配置`,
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
      workspaceId: "system",
    }).catch(() => {})
    return {
      ...deepResearchFallback(topic, initialSearchResults),
      totalDurationMs: Date.now() - totalStart,
    }
  }

  const rounds: DeepResearchRound[] = []
  const allFindings: string[] = []
  const allSourceUrls = new Set<string>()
  // P3-3.3: searchEngine 已在初始搜索处初始化, 此处无需再声明默认值
  let stopReason: DeepResearchResult["stopReason"] = "completed"

  // 将初始搜索结果加入 allSourceUrls
  for (const r of initialSearchResults) {
    if (r.url) allSourceUrls.add(r.url)
  }

  // ─── 迭代循环 ───────────────────────────────────────────────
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
        const roundSearch = await executeSearchRound(currentQueries, budget.maxResultsPerQuery, budget.maxSnippetChars, tavilyOk, options)
        searchResults = roundSearch.results
        // P3-3.3: 按最低优先级策略合并本轮 engine (反映"最降级程度")
        searchEngine = searchEngine
          ? downgradeEngine(searchEngine, roundSearch.engine)
          : roundSearch.engine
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
      const decision = (await callDeepSeekJson({
        systemPrompt: `你是一位专业严谨的深度研究分析师。你的任务是分析当前轮次的搜索结果，评估信息完整度，并决定是否需要启动下一轮检索。

工作流程与决策规则：
1. **识别事实缺口**：对比已知事实，找出缺失的关键要素（如：具体的数值、行业占比、对比数据、历史事件节点、关键利益相关方等）。
2. **评估矛盾冲突**：检查不同的数据来源之间是否存在冲突或矛盾，如有，应制定定向搜索以核实真相。
3. **制定针对性 Query**：如果需要继续研究（needsMoreResearch = true），必须针对具体的知识缺口设计 2-3 个极为精确的搜索 query（例如，使用具体的行业名词搭配“2026 最新数据”、“对比”、“占比”等），避免宽泛无针对性的词汇。
4. **置信度评估 (confidenceScore)**：从 0 到 1 给当前掌握的事实完整度打分。如果核心事实已基本查明、证据链闭环、无重大疑问，打分应 >= 0.8，此时 needsMoreResearch 应设为 false。

返回格式必须为合法的 JSON 对象：
{
  "needsMoreResearch": boolean,
  "reasoning": string,
  "nextQueries": string[],
  "keyFindings": string[],
  "confidenceScore": number
}`,
        userPrompt: `# 研究主题\n${topic}\n\n# 第 ${round} 轮搜索结果（共 ${evidenceCards.length} 条证据，新增 ${newSourcesCount} 条来源）\n${resultsSummary}\n\n# 任务\n判断是否需要更多研究，并提取关键发现。`,
        maxTokens: budget.maxDecisionTokens,
        temperature: 0.3,
        // P3-3.3: 用真实 token 数替代 maxDecisionTokens 估算
        onUsage: (usage: LlmTokenUsage) => {
          tokensUsed = usage.totalTokens
        },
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
      // P3-3.3: onUsage 未触发时 (DeepSeek 未返回 usage) 退回 0, 不再用 maxTokens 估算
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
    currentQueries = nextQueries.slice(0, budget.maxQueriesPerRound)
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

    const result = (await callDeepSeekJson({
      systemPrompt: `你是一位顶级行业研究员与数据分析专家。请基于多轮搜索获取的所有事实和数据，撰写一份专业、详实、逻辑严密的中文行业研究报告。

报告撰写规范与要求：
1. **客观性与事实驱动**：报告中的每一项关键结论都必须有具体的搜索事实和数据（如百分比、金额、时间、对比关系）作为支撑，严禁凭空捏造。
2. **结构化排版与深度展现**：必须且只能使用以下规定的 Markdown 结构，并确保段落层次分明：
   
   # [研究主题名称] 深度行业研究报告

   ## 一、研究概要
   [精炼概括研究主题的背景、现状和最核心的结论，字数控制在 150 字以内]

   ## 二、核心发现与事实对照表
   [分条目列出核心事实。为了直观展示，必须在这里使用 Markdown 表格，对比不同维度、时间点或不同主体的数据/状态。例如：]
   | 维度/主体 | 关键数据/表现 | 数据来源/年份 |
   | --- | --- | --- |
   | ... | ... | ... |

   ## 三、多维度深度剖析
   [从技术演进、商业化进程、市场/行业影响等多个维度对主题进行交叉分析与深度展开。分析必须透彻且专业。]

   ## 四、争议、局限与未明事实
   [指出不同来源数据之间的冲突（如有），分析当前证据链存在的盲区、未明细节或潜在的研究局限性。]

   ## 五、结论与落地行动建议
   [给出明确的战术性结论，并针对企业或业务人员提供 2-3 条具有实操性、可落地的战略/行动建议。]

3. **文献交叉引用 (Citation)**：
   - 必须在报告正文的每一处事实引用处使用 \`[n]\` 格式标注参考来源。
   - 所有被引用的 URL 必须完全包含在下方的“可用来源”中，严禁捏造任何不存在的 URL。
   - 被引用的 URL 必须原封不动地返回在 \`sourceUrls\` JSON 字段中。

必须返回 JSON 对象，格式如下：
{
  "report": "Markdown 格式的综合行业研究报告（包含上述一至五部分，正文中需带 [n] 交叉引用）",
  "sourceUrls": ["引用的来源 URL 数组"]
}

可用来源列表：
${sourceList}`,
      userPrompt: `# 研究主题\n${topic}\n\n# 多轮研究结果\n${evidenceSummary}\n\n# 任务\n撰写综合研究报告。仅引用上述"可用来源"中的 URL。`,
      maxTokens: budget.maxSynthesisTokens,
      temperature: 0.4,
      // P3-3.3: 用真实 token 数替代 maxSynthesisTokens 估算
      onUsage: (usage: LlmTokenUsage) => {
        synthesisTokens = usage.totalTokens
      },
    })) as { report: string; sourceUrls: string[] }

    synthesis = result.report
    // P3-3.3: onUsage 未触发时 (DeepSeek 未返回 usage) 退回 0, 不再用 maxTokens 估算
    tracker.trackSynthesis(synthesisTokens)

    // 只保留 LLM 引用的、且在 allSourceUrls 中的 URL（防止虚构）
    const citedUrls = (result.sourceUrls ?? []).filter((url) => allSourceUrls.has(url))
    // 如果 LLM 没有引用任何 URL，保留全部来源
    if (citedUrls.length > 0) {
      allSourceUrls.clear()
      citedUrls.forEach((url) => allSourceUrls.add(url))
    }
  } catch (err) {
    logger.error("[DeepResearch] 综合报告生成失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    synthesis = `## ${topic}\n\n研究数据已收集（${rounds.length} 轮），但报告生成失败。\n\n关键发现：\n${allFindings.map((f) => `- ${f}`).join("\n")}\n\n### 来源\n${[...allSourceUrls].map((u, i) => `${i + 1}. ${u}`).join("\n")}`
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
    // P3-3.3: 反映实际命中的搜索引擎 (取所有轮次中最低优先级者)。
    //   searchEngine 为 null 仅在初始搜索抛异常但 LLM 仍能基于空证据生成的边界场景,
    //   此时不伪造引擎信息, 显式回退为 llm+multi-search (后续应转为 failed)。
    mode: searchEngine ? engineToMode(searchEngine) : "llm+multi-search",
    degraded: false,
    budget: {
      plannedTokens: snapshot.plannedTokens,
      actualTokens: snapshot.actualTokens,
      connectorCalls: snapshot.connectorCalls,
      cacheHits: snapshot.cacheHits,
      tier: resolvedTier,
    },
    stopReason,
  }
}

// ─── 搜索执行（multiSearch 优先，Tavily 保底）─────────────────────────

/**
 * 执行一轮搜索：multiSearch 优先（免费），Tavily 保底（费用高）。
 *
 * P3-3.3 修复(2026-07-17): 返回值改为 { results, engine }。
 *   engine 反映本轮实际命中的搜索引擎 (取优先级最低者),
 *   供主循环更新 DeepResearchResult.mode, 替代旧版"永远 llm+multi-search"的硬编码。
 *   - multiSearch 成功且未降级 → "multi-search"
 *   - multiSearch 失败/空, Tavily 成功 → "tavily"
 *   - 全部失败, DuckDuckGo 成功 → "duckduckgo"
 */
async function executeSearchRound(
  queries: string[],
  maxResultsPerQuery: number,
  maxSnippetChars: number,
  tavilyOk: boolean,
  options: DeepResearchOptions = {},
): Promise<{
  results: Array<{ title: string; url: string; snippet: string }>
  engine: SearchEngineUsed
}> {
  const results: Array<{ title: string; url: string; snippet: string }> = []
  // P3-3.3: 默认 multi-search, 一旦任一 query 降级到更低引擎就 downgrade
  let engine: SearchEngineUsed = "multi-search"

  for (const query of queries) {
    // 1. 优先使用 multiSearch（6 引擎免费聚合）
    let multiSucceeded = false
    try {
      const multiResult = await multiSearch(query, 3, false)
      const beforeLen = results.length
      for (const r of multiResult.results.slice(0, maxResultsPerQuery)) {
        results.push({
          title: r.title,
          url: r.link,
          snippet: r.snippet.slice(0, maxSnippetChars),
        })
      }
      multiSucceeded = results.length > beforeLen
      if (results.length >= maxResultsPerQuery * queries.length) {
        return { results, engine }
      }
    } catch (err) {
      logger.warn("[DeepResearch] multiSearch 失败，尝试 Tavily 保底", {
        query: query.slice(0, 50),
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // multiSearch 本 query 无结果 → 本 query 降级, 反映到 engine (取最低优先级)
    if (!multiSucceeded) {
      // 2. multiSearch 失败或结果不足 → Tavily 保底（仅当配置了 API Key）
      if (tavilyOk) {
        let tavilySucceeded = false
        try {
          // P1-001 修复：搜索溯源日志
          logger.info("[DeepResearch] searchWebBatch 调用", { taskId: options.taskId, workflowRunId: options.workflowRunId, query: query.slice(0, 50) })
          const tavilyResults = await searchWebBatch([query], {
            searchDepth: "basic",
            topic: "general",
            maxResults: maxResultsPerQuery,
            includeAnswer: false,
          })
          const beforeLen = results.length
          for (const item of (tavilyResults[0]?.results ?? [])) {
            results.push({
              title: item.title,
              url: item.url,
              snippet: (item.content ?? "").slice(0, maxSnippetChars),
            })
          }
          tavilySucceeded = results.length > beforeLen
        } catch (err) {
          logger.warn("[DeepResearch] Tavily 保底也失败，降级到 DuckDuckGo", {
            query: query.slice(0, 50),
            error: err instanceof Error ? err.message : String(err),
          })
        }
        if (tavilySucceeded) {
          engine = downgradeEngine(engine, "tavily")
        } else {
          // 3. Tavily 也失败 → DuckDuckGo HTML 版
          const ddgSucceeded = await tryDuckDuckGo(query, results, maxSnippetChars)
          if (ddgSucceeded) {
            engine = downgradeEngine(engine, "duckduckgo")
          }
        }
      } else {
        // Tavily 未配置，直接用 DuckDuckGo
        const ddgSucceeded = await tryDuckDuckGo(query, results, maxSnippetChars)
        if (ddgSucceeded) {
          engine = downgradeEngine(engine, "duckduckgo")
        }
      }
    }
  }

  return { results, engine }
}

/**
 * P3-3.3: 抽取 DuckDuckGo 降级尝试为独立辅助函数, 避免在 executeSearchRound 内重复两段相同代码。
 * 返回是否成功 push 至少一条结果。
 */
async function tryDuckDuckGo(
  query: string,
  results: Array<{ title: string; url: string; snippet: string }>,
  maxSnippetChars: number,
): Promise<boolean> {
  try {
    const ddgResults = await searchDuckDuckGoAsTavily(query)
    const beforeLen = results.length
    for (const item of (ddgResults?.results ?? [])) {
      results.push({
        title: item.title,
        url: item.url,
        snippet: (item.content ?? "").slice(0, maxSnippetChars),
      })
    }
    return results.length > beforeLen
  } catch {
    // DuckDuckGo 也失败，跳过
    return false
  }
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
      const titleMatch = block.match(DDG_BLOCK_TITLE_REGEX)
      const linkMatch = block.match(DDG_BLOCK_LINK_REGEX)
      const snippetMatch = block.match(DDG_BLOCK_SNIPPET_REGEX)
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

// ─── 确定性初始 query 生成（按主题类型）────────────────────────────────

/**
 * 基于用户问题生成初始搜索 query。
 * SEARCH-V3-#C5：确定性生成，不用通用"最新进展 2025"。
 *
 * 策略：
 * - URL：仅该 URL（不生成无关扩展查询）
 * - 实体研究：实体名 + 官方来源 + 时间约束
 * - 趋势研究：主题 + 年份/地区 + 权威来源
 * - 社交研究：实体 + 指定平台域名
 * - 通用：主题 + 主题 + 分析角度
 */
function generateInitialQueries(topic: string, maxQueries: number): string[] {
  const queries: string[] = []

  // 判断主题类型
  const isUrl = /^https?:\/\//i.test(topic)
  const currentYear = new Date().getFullYear()

  if (isUrl) {
    // URL：仅该 URL，不生成无关扩展查询
    queries.push(topic)
  } else {
    // 实体/主题研究
    queries.push(topic)
    // 时间约束 + 权威来源
    queries.push(`${topic} ${currentYear} 官方 权威`)
    // 分析角度
    queries.push(`${topic} 分析 评价 对比`)
  }

  return queries.slice(0, maxQueries)
}
