/**
 * Deep Research Engine — 深度研究迭代工作流引擎
 *
 * Phase 2.3: 实现"搜索→阅读→再搜索→综合"的多轮迭代深度研究流程。
 * 每轮由 LLM 判断是否需要深入，最多 N 轮，超出预算则强制终止。
 *
 * 三域原则：Hermes Control Kernel（规划）+ OpenClaw Execution Runtime（执行）
 */

import { searchWebBatch, isTavilyAvailable, type TavilySearchResultItem } from "@hermesclaw/openclaw-adapter"
import { callDeepSeekJson, isProviderAvailable } from "../llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { searchDuckDuckGo } from "../connectors/github-connector"

// ─── 常量 ─────────────────────────────────────────────────────────────

/** 最大迭代轮数 */
const MAX_ITERATIONS = 5
/** 单轮搜索最大 token 预算（防止 token 爆炸） */
const MAX_TOKENS_PER_ROUND = 2000
/** 综合报告最大 token */
const MAX_SYNTHESIS_TOKENS = 4000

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
  mode: "llm+tavily" | "llm+duckduckgo" | "db-fallback"
}

export interface DeepResearchOptions {
  /** 最大迭代轮数，默认 MAX_ITERATIONS */
  maxIterations?: number
  /** 每轮搜索深度 */
  searchDepth?: "basic" | "advanced"
  /** 搜索时间范围（天数） */
  days?: number
}

// ─── LLM Schema ───────────────────────────────────────────────────────

const ITERATION_DECISION_SCHEMA = {
  type: "object",
  properties: {
    needsMoreResearch: { type: "boolean" },
    reasoning: { type: "string" },
    nextQueries: {
      type: "array",
      items: { type: "string" },
      description: "如果需要更多研究，提供 2-3 个下一步搜索 query",
    },
    keyFindings: {
      type: "array",
      items: { type: "string" },
      description: "本轮发现的关键信息点（2-5 条）",
    },
  },
  required: ["needsMoreResearch", "reasoning", "nextQueries", "keyFindings"],
} as const

const SYNTHESIS_SCHEMA = {
  type: "object",
  properties: {
    report: { type: "string", description: "Markdown 格式的综合研究报告" },
    sourceUrls: {
      type: "array",
      items: { type: "string" },
      description: "所有引用的来源 URL",
    },
  },
  required: ["report", "sourceUrls"],
} as const

// ─── DuckDuckGo 降级搜索 ──────────────────────────────────────────────────

/**
 * 无 Tavily 时的降级搜索：用 DuckDuckGo HTML 版替代。
 * 返回与 Tavily 兼容的结构，供多轮迭代引擎统一消费。
 */
async function searchDuckDuckGoAsTavily(query: string): Promise<{ results: TavilySearchResultItem[] } | null> {
  try {
    const raw = await searchDuckDuckGo(query)
    // 解析 DuckDuckGo 返回的文本格式："[N] 标题\n链接: xxx\n摘要: xxx"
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

// ─── 降级路径（LLM 不可用时）──────────────────────────────────────────────

function deepResearchFallback(topic: string): DeepResearchResult {
  return {
    topic,
    totalRounds: 0,
    rounds: [],
    synthesis: `## ${topic}\n\n> 深度研究功能暂时不可用（LLM 未配置）。\n\n建议：\n1. 手动访问相关网站，将关键页面文本复制粘贴给我\n2. 提供其他可公开访问的链接`,
    sourceUrls: [],
    totalDurationMs: 0,
    mode: "db-fallback",
  }
}

// ─── 核心引擎 ─────────────────────────────────────────────────────────

/**
 * 执行深度研究：多轮迭代搜索 + 最终综合。
 *
 * 流程：
 * 1. 初始搜索（基于用户问题生成 3 个搜索 query）
 * 2. LLM 分析结果 → 判断是否需要深入
 * 3. 若需要 → 生成新 query → 回到步骤 1（最多 MAX_ITERATIONS 轮）
 * 4. 综合所有轮次结果 → 生成最终报告
 *
 * 降级策略：
 * - Tavily 不可用 → 使用 DuckDuckGo HTML 版替代
 * - LLM 不可用 → 返回简单降级提示
 */
export async function executeDeepResearch(
  topic: string,
  options: DeepResearchOptions = {},
): Promise<DeepResearchResult> {
  const tavilyOk = isTavilyAvailable()
  const llmOk = isProviderAvailable("deepseek") || isProviderAvailable("anthropic")

  // LLM 不可用时直接降级
  if (!llmOk) {
    logger.warn("[DeepResearch] LLM 未配置，降级到简单模式", { llmOk })
    void writeAuditLog({
      actor: "system",
      action: "deep_research.fallback",
      targetType: "search",
      targetId: `dr-${topic.slice(0, 32)}`,
      detail: `LLM 未配置，降级到简单模式`,
      riskLevel: "low",
      workspaceId: "system",
    }).catch(() => {})
    return deepResearchFallback(topic)
  }

  const maxIterations = options.maxIterations ?? MAX_ITERATIONS
  const searchDepth = options.searchDepth ?? "basic"
  const days = options.days ?? 7
  const totalStart = Date.now()

  const rounds: DeepResearchRound[] = []
  const allFindings: string[] = []
  const allSourceUrls = new Set<string>()

  // ─── 初始 query 生成 ───────────────────────────────────────────
  let currentQueries = generateInitialQueries(topic)

  for (let round = 1; round <= maxIterations; round++) {
    const roundStart = Date.now()

    // Step 1: 执行搜索（Tavily 优先，降级到 DuckDuckGo）
    let searchResults: Array<{ results: TavilySearchResultItem[] } | null> = []
    let searchMode: "tavily" | "duckduckgo" = "tavily"

    if (tavilyOk) {
      try {
        searchResults = await searchWebBatch(currentQueries, {
          searchDepth,
          topic: "general",
          days,
          maxResults: 5,
          includeAnswer: true,
        })
      } catch (err) {
        logger.warn("[DeepResearch] Tavily 搜索失败，降级到 DuckDuckGo", {
          round,
          error: err instanceof Error ? err.message : String(err),
        })
        // 降级到 DuckDuckGo
        searchMode = "duckduckgo"
        searchResults = await Promise.all(currentQueries.map((q) => searchDuckDuckGoAsTavily(q)))
      }
    } else {
      // Tavily 未配置，直接使用 DuckDuckGo
      searchMode = "duckduckgo"
      searchResults = await Promise.all(currentQueries.map((q) => searchDuckDuckGoAsTavily(q)))
    }

    // Step 2: 拼接本轮搜索结果
    const resultsSummary = searchResults
      .map((result, i) => {
        const items = result?.results ?? []
        if (items.length === 0) return `### Query ${i + 1}: ${currentQueries[i]}\n无结果\n`
        const lines = items.slice(0, 3).map((r, j) => {
          if (r.url) allSourceUrls.add(r.url)
          return `  ${j + 1}. ${r.title}\n     ${r.content.slice(0, 300)}${r.publishedDate ? ` [${r.publishedDate}]` : ""}\n     URL: ${r.url}`
        })
        return `### Query ${i + 1}: ${currentQueries[i]}${searchMode === "duckduckgo" ? " [DuckDuckGo]" : ""}\n${lines.join("\n")}\n`
      })
      .join("\n")

    // Step 3: LLM 判断是否需要继续
    let needsMoreResearch = false
    let nextQueries: string[] = []
    let keyFindings: string[] = []

    try {
      const decision = (await callDeepSeekJson({
        systemPrompt: `你是深度研究助手。分析搜索结果，判断是否需要进一步研究。

规则：
- 如果已收集到足够信息回答用户问题 → needsMoreResearch = false
- 如果信息不足或有矛盾 → needsMoreResearch = true，并提供 2-3 个更具体的搜索 query
- keyFindings: 提取本轮最有价值的 2-5 条信息点
- reasoning: 50 字以内说明判断理由`,
        userPrompt: `# 研究主题
${topic}

# 第 ${round} 轮搜索结果
${resultsSummary}

# 任务
判断是否需要更多研究，并提取关键发现。`,
        maxTokens: MAX_TOKENS_PER_ROUND,
        temperature: 0.3,
        schema: ITERATION_DECISION_SCHEMA,
      })) as {
        needsMoreResearch: boolean
        reasoning: string
        nextQueries: string[]
        keyFindings: string[]
      }

      needsMoreResearch = decision.needsMoreResearch
      nextQueries = decision.nextQueries ?? []
      keyFindings = decision.keyFindings ?? []
    } catch (err) {
      logger.warn("[DeepResearch] 迭代决策失败，终止迭代", {
        round,
        error: err instanceof Error ? err.message : String(err),
      })
      needsMoreResearch = false
    }

    allFindings.push(...keyFindings)

    rounds.push({
      round,
      queries: [...currentQueries],
      resultsSummary,
      findings: keyFindings,
      durationMs: Date.now() - roundStart,
    })

    // Step 4: 决定是否继续
    if (!needsMoreResearch || round === maxIterations) {
      break
    }
    currentQueries = nextQueries.slice(0, 3) // 限制最多 3 个 query
  }

  // ─── 综合报告生成 ──────────────────────────────────────────────
  let synthesis = ""
  try {
    const allRoundsSummary = rounds
      .map((r) => `## 第 ${r.round} 轮\n- 搜索: ${r.queries.join("; ")}\n- 发现: ${r.findings.join("; ")}\n`)
      .join("\n")

    const result = (await callDeepSeekJson({
      systemPrompt: `你是深度研究报告撰写专家。基于多轮搜索结果，撰写一份结构化的综合研究报告。

报告格式（Markdown）：
1. 概述（100 字以内）
2. 核心发现（分点列出，每点 1-2 句）
3. 详细分析（按主题分段）
4. 结论与建议

sourceUrls: 从搜索结果中提取所有引用 URL。`,
      userPrompt: `# 研究主题
${topic}

# 多轮研究结果
${allRoundsSummary}

# 任务
撰写综合研究报告。`,
      maxTokens: MAX_SYNTHESIS_TOKENS,
      temperature: 0.4,
      schema: SYNTHESIS_SCHEMA,
    })) as { report: string; sourceUrls: string[] }

    synthesis = result.report
    result.sourceUrls?.forEach((url) => allSourceUrls.add(url))
  } catch (err) {
    logger.error("[DeepResearch] 综合报告生成失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    synthesis = `## ${topic}\n\n研究数据已收集（${rounds.length} 轮），但报告生成失败。\n\n关键发现：\n${allFindings.map((f) => `- ${f}`).join("\n")}`
  }

  return {
    topic,
    totalRounds: rounds.length,
    rounds,
    synthesis,
    sourceUrls: [...allSourceUrls],
    totalDurationMs: Date.now() - totalStart,
    mode: tavilyOk ? "llm+tavily" : "llm+duckduckgo",
  }
}

// ── 工具函数 ─────────────────────────────────────────────────────────

/** 基于用户问题生成初始搜索 query（3 个维度） */
function generateInitialQueries(topic: string): string[] {
  return [
    topic,
    `${topic} 最新进展 2025`,
    `${topic} 优缺点 分析 评价`,
  ]
}
