/**
 * PR-3 — research-quality-eval.v1 prompt builder
 *
 * 注入到 LLM evaluator。产出 EvaluationReport strict JSON。
 * 任务清单硬性规定:>= 85 且无 high → passed;75-84 → needs-review;< 75 → needs-rewrite
 */

import type { ResearchEvidenceItem, ResearchReportBodyV2, ResearchReportProfile, ResearchQualityRule } from "@hermesclaw/event-contracts"

export const PROMPT_RESEARCH_QUALITY_EVAL_V1 = "research-quality-eval.v1" as const

export interface ResearchQualityEvalPromptInput {
  report: ResearchReportBodyV2
  evidence: ResearchEvidenceItem[]
  /** profile.qualityPassScore(>=) 与 qualityReviewScore(>=) */
  passThreshold: number
  reviewThreshold: number
  /**
   * PR-4：profile.qualityRules 叠加 —— evaluator 必须把行业质量规则追加到 issues
   * 例如:foreign-trade 的 "报价未引用历史成交" rule → 一旦发现 → issues.code=FOREIGN_TRADE_QUOTE_NO_HISTORY
   */
  qualityRules: ResearchReportProfile["qualityRules"]
}

const EVAL_JSON_SCHEMA_HINT = `{
  "score": number 0-100,
  "status": "passed"|"needs-review"|"needs-rewrite"|"blocked",
  "issues": [
    {
      "code": "EVIDENCE_FABRICATION" | "CHART_UNSUPPORTED" | "POLICY_RISK" |
              "FACT_NO_EVIDENCE" | "DIRECT_ANSWER_INSUFFICIENT" |
              "INCONSISTENT_CLAIM" | "LOW_CREDIBILITY_SOURCE" |
              "LIMITATIONS_MISSING" | "COMPARISON_INCOMPLETE" |
              "RECOMMENDATION_NO_IMPACT" | "OTHER",
      "severity": "low" | "medium" | "high",
      "detail": "string",
      "targetId": "string?"
    }
  ],
  "summaryMd": "string (200-800字 Markdown 总结)"
}`

export function buildResearchQualityEvalPrompt(
  input: ResearchQualityEvalPromptInput,
): string {
  const evidenceList = input.evidence
    .map(
      (e) =>
        `  - id=${e.evidenceId} src=${e.sourceId} credibility=${(e.credibility * 100).toFixed(0)}% url=${e.url}`,
    )
    .join("\n")
  const rulesHint = input.qualityRules.length
    ? input.qualityRules
        .map(
          (r: ResearchQualityRule) =>
            `  - code=${r.code}${r.threshold !== undefined ? ` threshold=${r.threshold}` : ""} severity=${r.severity}${r.triggersRewrite ? " triggersRewrite=true" : ""}${r.rationale ? ` rationale="${r.rationale}"` : ""}`,
        )
        .join("\n")
    : "  (无)"

  return `你是 Hermes 研究报告质量评估师。严格按 EvaluationReport JSON Schema 输出,不得输出 Markdown 包裹、不得使用 code fence。

## JSON Schema
${EVAL_JSON_SCHEMA_HINT}

## 评估阈值
- score >= ${input.passThreshold} 且 issues 中无 severity=high → status = "passed"
- score ${input.reviewThreshold}-${input.passThreshold - 1} 或 issues 含 medium → status = "needs-review"
- score < ${input.reviewThreshold} → status = "needs-rewrite"
- evidence fabrication / unsupported chart / policy risk → status = "needs-review" 或 "blocked"

## 行业质量规则（PR-4 注入 —— 必须把这些规则叠加到 issues 中）
${rulesHint}

## 待评估报告（ResearchReportV2）
${JSON.stringify(input.report, null, 2)}

## EvidencePack（评估员必须用此核对 claim 是否可追溯）
${evidenceList}

## 硬性规则
1. **不得** 偏离 ResearchReportV2 中的事实编造新事实
2. **必须** 核对每个 keyFinding.evidenceRefs 在 EvidencePack 中存在
3. **必须** 核对 sections[].bodyMarkdown 中的关键事实可在 EvidencePack 中追溯
4. **必须** 核对 charts[].sourceRefs 在 EvidencePack 中存在
5. **必须** 核对 sources[].credibility 数值是否合理（>= 0.6 为高）
6. **必须** 在 issues 给出具体 targetId 引用(若可定位)
7. **必须** summaryMd 至少 200 字,涵盖 (a) 报告主要论点;(b) 证据支撑是否充分;(c) 主要风险或不足
8. **必须** 把每条触发的 industry quality rule 作为一条 issue(code 直接用 rule.code)

只输出 JSON。`.trim()
}
