/**
 * Answer Quality Evaluator —— 回答质量确定性评估器
 *
 * 落地 HermesClaw V3 第 1 批 G 节。
 * 域：Hermes（Quality Evaluation / 状态裁决）。
 *
 * 纯确定性规则，不调用 LLM。评估候选内容（AnswerCandidate + 已组装的 evidence），
 * 输出 AnswerQualityReport，供 Orchestrator 裁决 status。
 *
 * 状态裁决规则：
 * - formatValid=false → 不得 completed（应 partial 或重组）
 * - 有强执行断言但无 execution_event / action_receipt evidence → partial
 * - structureScore < 0.7 → 尝试重组；仍失败则 partial
 * - fallbackApplied=true → 必须 partial
 * - 无法安全生成最小回答 → failed（由 Orchestrator 判断，非本评估器）
 *
 * 评分维度：
 * - structureScore：结构完整性（summary/sections/tables 是否合规）
 * - readabilityScore：可读性（段落长度、围栏闭合、HTML 注入）
 * - evidenceCoverageScore：证据覆盖率（强断言是否有证据支撑）
 */
import type {
  AnswerCandidate,
  AnswerMode,
  AnswerQualityReport,
  EvidenceRef,
} from "@orrix/agent-os/event-contracts"
import { hasExecutionEvidence } from "./answer-evidence-service"

// ============================================================
// 常量
// ============================================================

/** AnswerMode 预算（E2 节） */
const MODE_BUDGET: Record<
  AnswerMode,
  { maxSummary: number; maxSections: number; maxSectionChars: number }
> = {
  brief: { maxSummary: 2, maxSections: 2, maxSectionChars: 1_500 },
  standard: { maxSummary: 5, maxSections: 5, maxSectionChars: 4_000 },
  deep: { maxSummary: 5, maxSections: 8, maxSectionChars: 8_000 },
}

/** 强执行断言关键词（出现即要求 execution_event / action_receipt 证据） */
const STRONG_ASSERTION_PATTERNS: RegExp[] = [
  /已执行/i,
  /已完成/i,
  /已验证/i,
  /已查询/i,
  /已读取/i,
  /已调用/i,
  /已部署/i,
  /已发送/i,
  /已经执行/i,
  /已经完成/i,
  /已经验证/i,
  /已经查询/i,
  /已经读取/i,
  /I have (executed|completed|verified|queried|read|called|deployed|sent)/i,
  /I've (executed|completed|verified|queried|read|called|deployed|sent)/i,
  /已成功(执行|完成|验证|查询|读取|调用|部署|发送)/i,
]

/** HTML 注入检测（script / iframe / style 标签） */
const HTML_INJECTION_PATTERN = /<(script|iframe|style)\b[^>]*>/i

/** 未闭合代码围栏检测（``` 或 ~~~） */
const UNCLOSED_FENCE_PATTERN = /(^|\n)(`{3,}|~{3,})/g

/** Secret 模式检测 */
const SECRET_PATTERNS: RegExp[] = [
  /(?:api[_-]?key|apikey)\s*[=:]\s*["']?[A-Za-z0-9_\-]{20,}["']?/i,
  /(?:bearer)\s+[A-Za-z0-9_\-\.]{20,}/i,
  /-----BEGIN\s+(RSA\s+|EC\s+|DSA\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/,
  /(?:sk-[A-Za-z0-9]{20,})/,
  /(?:AKIA[0-9A-Z]{16})/,
  /(?:gh[pousr]_[A-Za-z0-9]{36,})/,
]

/** 单段落最大行数（超过则可读性扣分） */
const MAX_PARAGRAPH_LINES = 5

/** 连续字符阈值（超过则可读性扣分） */
const MAX_CONTINUOUS_CHARS = 800

// ============================================================
// 主评估函数
// ============================================================

/**
 * 评估回答候选内容（确定性规则）。
 *
 * @param candidate 模型生成的候选内容
 * @param evidence 已组装的证据数组
 * @param answerMode 回答模式（用于预算校验）
 * @param fallbackApplied 是否为降级输出
 * @returns 质量报告（含 shouldBePartial 裁决标志）
 */
export function evaluateAnswerCandidate(
  candidate: AnswerCandidate,
  evidence: EvidenceRef[],
  answerMode: AnswerMode,
  fallbackApplied: boolean,
): AnswerQualityReport {
  const issues: string[] = []
  const budget = MODE_BUDGET[answerMode]

  // ─── 1. executiveSummary 检查 ───
  if (candidate.executiveSummary.length === 0) {
    issues.push("executiveSummary 为空")
  }
  if (candidate.executiveSummary.length > budget.maxSummary) {
    issues.push(
      `executiveSummary 数量 ${candidate.executiveSummary.length} 超出 ${answerMode} 预算 ${budget.maxSummary}`,
    )
  }

  // ─── 2. 标题与 section 空或重复检查 ───
  if (candidate.sections.length === 0) {
    issues.push("sections 为空")
  }
  const headings = candidate.sections.map((s) => s.heading.trim())
  const headingSet = new Set(headings)
  if (headingSet.size < headings.length) {
    issues.push("存在重复的 section heading")
  }
  const emptyBody = candidate.sections.find((s) => !s.bodyMarkdown.trim())
  if (emptyBody) {
    issues.push(`section "${emptyBody.heading}" 的 bodyMarkdown 为空`)
  }

  // ─── 3. section 数量预算检查 ───
  if (candidate.sections.length > budget.maxSections) {
    issues.push(
      `sections 数量 ${candidate.sections.length} 超出 ${answerMode} 预算 ${budget.maxSections}`,
    )
  }

  // ─── 4. 单 section 字符数检查 ───
  for (const s of candidate.sections) {
    if (s.bodyMarkdown.length > budget.maxSectionChars) {
      issues.push(
        `section "${s.heading}" 字符数 ${s.bodyMarkdown.length} 超出 ${answerMode} 预算 ${budget.maxSectionChars}`,
      )
    }
  }

  // ─── 5. Markdown 未闭合代码围栏检查 ───
  for (const s of candidate.sections) {
    if (hasUnclosedFence(s.bodyMarkdown)) {
      issues.push(`section "${s.heading}" 存在未闭合代码围栏`)
    }
  }

  // ─── 6. HTML script / iframe / style 注入检查 ───
  const allText = [
    ...candidate.executiveSummary,
    ...candidate.sections.map((s) => s.bodyMarkdown),
    ...(candidate.tables ?? []).flatMap((t) => t.rows.flat()),
    ...(candidate.unverifiedClaims ?? []),
  ].join("\n")

  if (HTML_INJECTION_PATTERN.test(allText)) {
    issues.push("检测到 HTML script/iframe/style 注入")
  }

  // ─── 7. 超长连续段落检查 ───
  for (const s of candidate.sections) {
    const paragraphs = s.bodyMarkdown.split(/\n\s*\n/)
    for (const p of paragraphs) {
      const lines = p.split("\n").filter((l) => l.trim().length > 0)
      if (lines.length > MAX_PARAGRAPH_LINES) {
        issues.push(
          `section "${s.heading}" 存在超过 ${MAX_PARAGRAPH_LINES} 行的连续段落`,
        )
        break
      }
      // 连续无换行字符检查
      if (p.replace(/\s/g, "").length > MAX_CONTINUOUS_CHARS) {
        issues.push(
          `section "${s.heading}" 存在超过 ${MAX_CONTINUOUS_CHARS} 字符的连续段落`,
        )
        break
      }
    }
  }

  // ─── 8. 表格 rows 列数与 columns 一致性检查 ───
  for (const t of candidate.tables) {
    const colCount = t.columns.length
    for (let i = 0; i < t.rows.length; i++) {
      if (t.rows[i].length !== colCount) {
        issues.push(
          `table "${t.title ?? "untitled"}" 第 ${i + 1} 行列数 ${t.rows[i].length} 与 columns ${colCount} 不一致`,
        )
        break
      }
    }
  }

  // ─── 9. 强执行断言检查 ───
  const hasStrongAssertion = STRONG_ASSERTION_PATTERNS.some((p) =>
    p.test(allText),
  )
  const hasExecEvidence = hasExecutionEvidence(evidence)
  if (hasStrongAssertion && !hasExecEvidence) {
    issues.push(
      "存在'已执行/已完成/已验证'等强断言但无 execution_event / action_receipt 证据",
    )
  }

  // ─── 10. Secret 模式检查 ───
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(allText)) {
      issues.push("检测到潜在 secret 模式（API key / Bearer token / 私钥头）")
      break
    }
  }

  // ─── 11. 重复 summary 或正文重复率检查 ───
  const summarySet = new Set(candidate.executiveSummary.map((s) => s.trim()))
  if (summarySet.size < candidate.executiveSummary.length) {
    issues.push("存在重复的 executiveSummary")
  }

  // 正文重复率（简单 Jaccard 相似度）
  const sectionBodies = candidate.sections.map((s) =>
    s.bodyMarkdown.trim().slice(0, 200),
  )
  for (let i = 0; i < sectionBodies.length; i++) {
    for (let j = i + 1; j < sectionBodies.length; j++) {
      if (
        sectionBodies[i].length > 50 &&
        sectionBodies[i] === sectionBodies[j]
      ) {
        issues.push(`section ${i + 1} 与 ${j + 1} 正文完全重复`)
      }
    }
  }

  // ─── 12. fallback 检查 ───
  if (fallbackApplied) {
    issues.push("回答为降级输出（fallback）")
  }

  // ─── 评分计算 ───
  const structureScore = calculateStructureScore(candidate, issues, budget)
  const readabilityScore = calculateReadabilityScore(candidate, issues)
  const evidenceCoverageScore = calculateEvidenceCoverageScore(
    candidate,
    evidence,
    hasStrongAssertion,
    hasExecEvidence,
  )

  // ─── formatValid 判定 ───
  const formatInvalidReasons = issues.filter((i) =>
    i.includes("未闭合代码围栏") ||
    i.includes("HTML script/iframe/style 注入") ||
    i.includes("表格") && i.includes("不一致") ||
    i.includes("secret 模式"),
  )
  const formatValid = formatInvalidReasons.length === 0

  // ─── shouldBePartial 裁决 ───
  const shouldBePartial =
    !formatValid ||
    fallbackApplied ||
    (hasStrongAssertion && !hasExecEvidence) ||
    structureScore < 0.7

  return {
    structureScore,
    readabilityScore,
    evidenceCoverageScore,
    formatValid,
    fallbackApplied,
    issues,
    shouldBePartial,
  }
}

// ============================================================
// 辅助函数
// ============================================================

/**
 * 检测 Markdown 中是否存在未闭合的代码围栏。
 * 原理：统计围栏标记出现次数，奇数则未闭合。
 */
function hasUnclosedFence(text: string): boolean {
  const matches = text.match(UNCLOSED_FENCE_PATTERN)
  if (!matches) return false
  // 统计行首围栏标记数量（奇数则未闭合）
  return matches.length % 2 !== 0
}

/**
 * 计算结构评分（0-1）。
 *
 * 评分因子：
 * - summary 非空且不超预算
 * - sections 非空且不超预算
 * - 无重复 heading
 * - 无空 body
 * - 单 section 不超字符预算
 */
function calculateStructureScore(
  candidate: AnswerCandidate,
  issues: string[],
  budget: { maxSummary: number; maxSections: number; maxSectionChars: number },
): number {
  let score = 1.0

  if (candidate.executiveSummary.length === 0) score -= 0.3
  if (candidate.executiveSummary.length > budget.maxSummary) score -= 0.15
  if (candidate.sections.length === 0) score -= 0.4
  if (candidate.sections.length > budget.maxSections) score -= 0.15

  if (issues.some((i) => i.includes("重复的 section heading"))) score -= 0.1
  if (issues.some((i) => i.includes("bodyMarkdown 为空"))) score -= 0.2
  if (issues.some((i) => i.includes("超出") && i.includes("预算"))) score -= 0.1

  return Math.max(0, Math.min(1, score))
}

/**
 * 计算可读性评分（0-1）。
 *
 * 评分因子：
 * - 无未闭合围栏
 * - 无 HTML 注入
 * - 无超长连续段落
 * - 无 secret 模式
 */
function calculateReadabilityScore(
  candidate: AnswerCandidate,
  issues: string[],
): number {
  let score = 1.0

  if (issues.some((i) => i.includes("未闭合代码围栏"))) score -= 0.3
  if (issues.some((i) => i.includes("HTML script/iframe/style 注入"))) score -= 0.4
  if (issues.some((i) => i.includes("超过") && i.includes("连续段落"))) score -= 0.15
  if (issues.some((i) => i.includes("secret 模式"))) score -= 0.5
  if (issues.some((i) => i.includes("重复的 executiveSummary"))) score -= 0.1
  if (issues.some((i) => i.includes("正文完全重复"))) score -= 0.2

  return Math.max(0, Math.min(1, score))
}

/**
 * 计算证据覆盖率评分（0-1）。
 *
 * 评分因子：
 * - 强断言有强证据支撑 → 1.0
 * - 强断言无强证据 → 0.0（必须 partial）
 * - 无强断言 → 0.8（本批纯文本回答无需强证据）
 * - 有弱证据（model_inference / workspace_file / memory） → 加分
 */
function calculateEvidenceCoverageScore(
  _candidate: AnswerCandidate,
  evidence: EvidenceRef[],
  hasStrongAssertion: boolean,
  hasExecEvidence: boolean,
): number {
  // 强断言必须有强证据
  if (hasStrongAssertion) {
    return hasExecEvidence ? 1.0 : 0.0
  }

  // 无强断言：本批纯文本回答，弱证据加分
  let score = 0.8
  const hasWeakEvidence = evidence.some(
    (e) =>
      e.kind === "workspace_file" ||
      e.kind === "memory" ||
      e.kind === "user_attachment",
  )
  if (hasWeakEvidence) score = 0.9
  if (evidence.length === 0) score = 0.7 // 无证据但无强断言，仍可 completed

  return score
}
