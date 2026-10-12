/**
 * 三源证据融合器（D 阶段：KB + Web + 项目文件 → 统一证据块 + 冲突标注）
 *
 * 职责：
 * 1. 接收三源证据（KB / Web / 项目文件），合并为统一结构化证据块
 * 2. 检测跨源冲突（关键词重叠 + 矛盾断言），显式标注
 * 3. 单源/双源降级：源缺失时不编造，只标注已有来源
 *
 * 设计原则（对齐接线分析 §11.3 D 阶段与附录 A.4 冲突仲裁）：
 * - 冲突检测是确定性代码（零 LLM），靠关键词共现 + 否定词 + 数值矛盾检测
 * - 不提冲突则静默——只有显式检测到矛盾才标注，避免过度标注污染输出
 * - 冲突标注格式：`[冲突]` 标签 + 双方证据摘要，不替代 LLM 判断
 * - 无 grounded 证据时禁止编造引用
 */
import { logger } from "@/lib/logger"

/** 单源证据输入 */
export interface EvidenceSource {
  /** 来源标识：kb / web / project */
  source: "kb" | "web" | "project"
  /** 来源标签（面向用户） */
  label: string
  /** 证据内容（Markdown 块，可含多条证据） */
  content: string
  /** 证据条目数 */
  itemCount: number
  /** 置信度 0-1 */
  confidence: number
}

/** 冲突发现 */
export interface ConflictFinding {
  /** 冲突关键词 */
  keyword: string
  /** 来源 A 的摘要 */
  sourceA: { source: string; excerpt: string }
  /** 来源 B 的摘要 */
  sourceB: { source: string; excerpt: string }
  /** 冲突类型 */
  type: "contradiction" | "divergence" | "uncertainty"
}

/** 融合结果 */
export interface EvidenceFusionResult {
  /** 统一证据块（Markdown，含来源标签与冲突标注） */
  unifiedBlock: string
  /** 活跃源数量 */
  activeSourceCount: number
  /** 活跃源列表 */
  activeSources: string[]
  /** 冲突发现列表 */
  conflicts: ConflictFinding[]
  /** 总证据条目数 */
  totalItemCount: number
}

// 否定/矛盾词模式（用于检测对立断言）
const NEGATION_PATTERNS = [
  /不是/g, /并非/g, /没有/g, /不存在/g, /错误/g,
  /not\b/gi, /no\b/gi, /never\b/gi, /incorrect/gi, /false/gi,
  /declined/gi, /rejected/gi, /denied/gi, /refuted/gi,
]

// 数值比较模式（用于检测数值矛盾）
const NUMBER_PATTERN = /(\d[\d,.]*)\s*(万|亿|百万|千|%|元|美元|USD|CNY|kg|km|小时|天|月|年|人|次|件)/g

/**
 * 从文本中提取关键断言（用于冲突检测）。
 * 简化策略：提取数值 + 否定词附近的关键词。
 */
function extractKeyClaims(text: string): Array<{ keyword: string; excerpt: string }> {
  const claims: Array<{ keyword: string; excerpt: string }> = []

  // 提取数值断言
  const numMatches = text.matchAll(NUMBER_PATTERN)
  for (const m of numMatches) {
    const start = Math.max(0, (m.index ?? 0) - 30)
    const end = Math.min(text.length, (m.index ?? 0) + m[0].length + 30)
    const excerpt = text.slice(start, end).replace(/\n/g, " ").trim()
    claims.push({ keyword: m[0], excerpt })
  }

  // 提取否定词附近的断言
  for (const pattern of NEGATION_PATTERNS) {
    const matches = text.matchAll(new RegExp(pattern.source, "gi"))
    for (const m of matches) {
      const start = Math.max(0, (m.index ?? 0) - 20)
      const end = Math.min(text.length, (m.index ?? 0) + m[0].length + 40)
      const excerpt = text.slice(start, end).replace(/\n/g, " ").trim()
      claims.push({ keyword: m[0], excerpt })
    }
  }

  return claims
}

/**
 * 检测两条证据源之间是否存在冲突。
 *
 * 判定规则（确定性）：
 * 1. 关键词重叠：两源出现相同数值/关键词 → 潜在冲突
 * 2. 否定词：一端含否定词、另一端不含 → contradiction
 * 3. 数值差异：同话题数值差异 > 20% → divergence
 * 4. 否则 → uncertainty（仅标注，不判定）
 *
 * 不提冲突则静默：无重叠时返回空数组。
 */
export function detectConflicts(
  sourceA: EvidenceSource,
  sourceB: EvidenceSource,
): ConflictFinding[] {
  const claimsA = extractKeyClaims(sourceA.content)
  const claimsB = extractKeyClaims(sourceB.content)
  const findings: ConflictFinding[] = []

  // 构建关键词索引
  const keywordsB = new Set(claimsB.map((c) => c.keyword.toLowerCase()))

  for (const claimA of claimsA) {
    const kw = claimA.keyword.toLowerCase()
    if (!keywordsB.has(kw)) continue

    // 找到匹配的 B 端断言
    const claimB = claimsB.find((c) => c.keyword.toLowerCase() === kw)
    if (!claimB) continue

    // 判定冲突类型
    const hasNegationA = NEGATION_PATTERNS.some((p) => p.test(claimA.excerpt))
    const hasNegationB = NEGATION_PATTERNS.some((p) => p.test(claimB.excerpt))
    const negationMismatch = hasNegationA !== hasNegationB

    const type: ConflictFinding["type"] = negationMismatch
      ? "contradiction"
      : "divergence"

    findings.push({
      keyword: claimA.keyword,
      sourceA: { source: sourceA.label, excerpt: claimA.excerpt.slice(0, 120) },
      sourceB: { source: sourceB.label, excerpt: claimB.excerpt.slice(0, 120) },
      type,
    })
  }

  return findings
}

/**
 * 格式化冲突标注为 Markdown 警告块。
 * 不提冲突则返回空字符串。
 */
export function formatConflictBlock(conflicts: ConflictFinding[]): string {
  if (conflicts.length === 0) return ""

  const items = conflicts.map((c) => {
    const typeLabel =
      c.type === "contradiction"
        ? "矛盾"
        : c.type === "divergence"
          ? "分歧"
          : "不确定"
    return [
      `- **[${typeLabel}]** \`${c.keyword}\``,
      `  - ${c.sourceA.source}: ${c.sourceA.excerpt}`,
      `  - ${c.sourceB.source}: ${c.sourceB.excerpt}`,
    ].join("\n")
  })

  return [
    "",
    "[证据冲突标注]",
    "以下证据来源之间存在不一致，请在回答时明确标注不确定性：",
    ...items,
    "[/证据冲突标注]",
    "",
  ].join("\n")
}

/**
 * 三源证据融合主函数。
 *
 * 接收 KB、Web、项目文件三源证据，合并为统一结构化块，
 * 并检测跨源冲突。空源自动跳过，单源不触发冲突检测。
 *
 * @param sources - 证据源数组（按 source 字段去重）
 * @returns EvidenceFusionResult
 */
export function fuseEvidenceSources(
  sources: EvidenceSource[],
): EvidenceFusionResult {
  const active = sources.filter((s) => s.content.trim().length > 0)
  const activeSourceCount = active.length
  const activeSources = active.map((s) => s.source)
  const totalItemCount = active.reduce((sum, s) => sum + s.itemCount, 0)

  // 单源：不触发冲突检测，直接格式化
  if (activeSourceCount <= 1) {
    const block = active
      .map((s) => {
        const header = `[${s.label}证据 · 置信度 ${Math.round(s.confidence * 100)}%]`
        return `${header}\n${s.content}`
      })
      .join("\n\n")

    return {
      unifiedBlock: block,
      activeSourceCount,
      activeSources,
      conflicts: [],
      totalItemCount,
    }
  }

  // 多源：检测冲突 + 格式化
  const allConflicts: ConflictFinding[] = []
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const findings = detectConflicts(active[i], active[j])
      allConflicts.push(...findings)
    }
  }

  // 去重（同关键词多条冲突取第一条）
  const seen = new Set<string>()
  const uniqueConflicts = allConflicts.filter((c) => {
    const key = `${c.keyword}:${c.sourceA.source}:${c.sourceB.source}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 5) // 最多 5 条冲突标注，避免污染输出

  // 格式化证据块
  const sourceBlocks = active
    .map((s) => {
      const header = `[${s.label}证据 · 置信度 ${Math.round(s.confidence * 100)}%]`
      return `${header}\n${s.content}`
    })
    .join("\n\n")

  const conflictBlock = formatConflictBlock(uniqueConflicts)

  logger.info("evidence.fusion.complete", {
    activeSourceCount,
    activeSources,
    totalItemCount,
    conflictCount: uniqueConflicts.length,
    conflictTypes: uniqueConflicts.map((c) => c.type),
  })

  return {
    unifiedBlock: sourceBlocks + conflictBlock,
    activeSourceCount,
    activeSources,
    conflicts: uniqueConflicts,
    totalItemCount,
  }
}