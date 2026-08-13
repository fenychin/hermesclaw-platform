/**
 * PR-3 — research-rewrite.v1 prompt builder
 *
 * 任务清单硬性规定:
 *  - rewrite **只允许**引用 EvidencePack 内已有 evidenceId/sourceId
 *  - **不得**引入新事实/新来源/新数值/新 chart
 *  - 严格按原 issues 修改
 *  - rewrite 最多 1 次
 *
 * 因此 prompt 注入:
 *  - 原始 V2 report
 *  - 原 EvaluationReport.issues（rewrite 必修复）
 *  - 严格 evidence 白名单(EvidencePack items)
 *  - 明确禁止生成新 evidenceId / 新 sourceId / 新数值
 */

import type {
  ResearchEvidenceItem,
  QualityIssue,
  ResearchReportBodyV2,
} from "@hermesclaw/event-contracts"

export const PROMPT_RESEARCH_REWRITE_V1 = "research-rewrite.v1" as const

export interface ResearchRewritePromptInput {
  originalReport: ResearchReportBodyV2
  issues: QualityIssue[]
  evidenceWhiteList: ResearchEvidenceItem[]
}

const REWRITE_JSON_SCHEMA_HINT = `ResearchReportV2（同 compose 节点 schema）`

function formatIssues(issues: QualityIssue[]): string {
  if (issues.length === 0) return "(无 issues)"
  return issues
    .map(
      (i, idx) =>
        `${idx + 1}. [${i.severity}] ${i.code} (targetId=${i.targetId ?? "n/a"}): ${i.detail}`,
    )
    .join("\n")
}

function formatEvidenceWhiteList(
  evidence: ResearchEvidenceItem[],
): string {
  return evidence
    .map(
      (e) =>
        `  - id=${e.evidenceId} src=${e.sourceId} credibility=${(e.credibility * 100).toFixed(0)}% url=${e.url}\n    snippet: ${e.snippet.slice(0, 200)}${e.snippet.length > 200 ? "…" : ""}`,
    )
    .join("\n")
}

export function buildResearchRewritePrompt(
  input: ResearchRewritePromptInput,
): string {
  return `你是 Hermes 研究报告修正员。基于已收集的 EvidencePack 修正原报告,严格按 ResearchReportV2 JSON 输出。

## 严禁（违反任一 → 整个 rewrite 视为 fabrication,quality 走 blocked）
1. **不得** 引入任何新 evidenceId / sourceId（只能引用下方白名单）
2. **不得** 引入新数字/百分比/日期
3. **不得** 修改 source[] 列表(只能复用)
4. **不得** 添加新 chart
5. **不得** 删除 fact 类型 finding 的 evidenceRefs
6. **不得** 输出 Markdown / code fence 包裹

## 必须
1. **必须** 修复下方 issues 列出的所有 high/medium 问题
2. **必须** 保留原 report 的 schemaVersion="2.0" 与 reportId / taskId
3. **必须** 引用 evidenceId / sourceId 全部来自白名单
4. **必须** 让 keyFindings 数量仍 ∈ [3, 5],sections 仍 ∈ [2, 6]
5. **必须** 让 quality.status 与修复后内容一致（issues 修复后 fill "needs-review" 或 "passed"）

## JSON Schema
${REWRITE_JSON_SCHEMA_HINT}

## 原报告
${JSON.stringify(input.originalReport, null, 2)}

## 原 EvaluationReport.issues（必须修复）
${formatIssues(input.issues)}

## EvidencePack 白名单（**唯一允许引用的来源**）
${formatEvidenceWhiteList(input.evidenceWhiteList)}

只输出 JSON。`.trim()
}
