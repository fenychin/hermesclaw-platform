/**
 * PR-3 — research-compose.v2 prompt builder
 *
 * 注入到 LLM system prompt(单轮,严格 ResearchReportV2 JSON)
 * 任务清单硬性规定:Compose 不得输出 Markdown / code fence;evidenceId/sourceId
 * 必须从 EvidencePack 中选取
 */

import type {
  ResearchAudience,
  ResearchChartPolicy,
  ResearchDepth,
  ResearchPlan,
  ResearchEvidenceItem,
  ResearchPurpose,
  ResearchReportProfile,
  ResearchSectionTemplate,
  ResearchChartRule,
} from "@hermesclaw/event-contracts"
import { COMPOSE_STYLE_HINT } from "../generic-profile"

export const PROMPT_RESEARCH_COMPOSE_V2 = "research-compose.v2" as const

export interface ResearchComposePromptInput {
  query: string
  plan: ResearchPlan
  evidence: ResearchEvidenceItem[]
  audience: ResearchAudience
  purpose: ResearchPurpose
  depth: ResearchDepth
  chartPolicy: ResearchChartPolicy
  /**
   * PR-4：profile 注入 —— 由 resolver 解析后的 ResearchReportProfile
   * 提供 sectionTemplates / comparisonDimensions / chartRules / qualityRules
   * 不传则使用 generic 默认值
   */
  profile: ResearchReportProfile
}

const COMPOSE_JSON_SCHEMA_HINT = `ResearchReportV2 {
  schemaVersion: "2.0",
  reportId, taskId, workflowRunId, traceId,
  title, directAnswer, scope, confidence, limitations[],
  keyFindings: [{
    id, kind: "fact"|"inference"|"recommendation"|"limitation",
    claim, implication, confidence, evidenceRefs: [{evidenceId, sourceId, relevance}]
  }],
  sections: [{
    id, heading, purpose, takeaways, bodyMarkdown, evidenceRefs, defaultExpanded
  }],
  comparisons: [{id, title, columns, rows, interpretation, evidenceRefs}],
  charts: [{id, type, title, questionAnswered, metricDefinition, labels, series, sourceRefs, insight}],
  recommendations: [{id, priority, action, rationale, expectedImpact, prerequisite, confidence, evidenceRefs}],
  sources: [{sourceId, title, url, publisher, publishedAt, credibility}],
  quality: {status, score, issues},
  generatedAt
}`

function formatEvidenceList(evidence: ResearchEvidenceItem[]): string {
  return evidence
    .map(
      (e, i) =>
        `${i + 1}. evidenceId=${e.evidenceId} sourceId=${e.sourceId}\n   title: ${e.title}\n   url: ${e.url}\n   credibility: ${(e.credibility * 100).toFixed(0)}%\n   snippet: ${e.snippet.slice(0, 300)}${e.snippet.length > 300 ? "…" : ""}`,
    )
    .join("\n\n")
}

/**
 * PR-4 — 把 profile.sectionTemplates / comparisonDimensions / chartRules 注入 compose 节点
 * 不带 raw prompt 原文 / connector 指令(任务§1:不允许 industry profile 注入 raw prompt)
 */
function formatProfileInjection(profile: ResearchReportProfile): string {
  const sections = profile.sectionTemplates
    .map(
      (s: ResearchSectionTemplate, i: number) =>
        `  ${i + 1}. id="${s.id}" heading="${s.heading}" question="${s.question}" maxTakeaways=${s.maxTakeaways}`,
    )
    .join("\n")
  const comparisons = profile.comparisonDimensions.length
    ? profile.comparisonDimensions.map((c: string) => `  - ${c}`).join("\n")
    : "  (无)"
  const charts = profile.chartRules.length
    ? profile.chartRules
        .map(
          (r: ResearchChartRule) =>
            `  - type=${r.chartType} requiredMetrics=[${r.requiredMetrics.join(", ")}] forbiddenWithoutEvidence=${r.forbiddenWithoutEvidence}${r.rationale ? ` rationale="${r.rationale}"` : ""}`,
        )
        .join("\n")
    : "  (无)"
  return `## Industry Profile（任务清单§4 — profile 仅作为模板/规则注入,不替代 evidence）
profileId=${profile.id} version=${profile.version} title="${profile.title}"

### 章节模板（你必须按此顺序产出 sections[].heading,每节遵守 maxTakeaways）
${sections}

### 对比维度（comparisons[].columns 必须从该集合中选取或加额外列,但 rows.cell 数 === columns.length）
${comparisons}

### 图表规则（仅作为允许/要求/验证规则,绝不替代 evidence）
${charts}`
}

export function buildResearchComposePrompt(
  input: ResearchComposePromptInput,
): string {
  const audienceStyle = COMPOSE_STYLE_HINT[input.audience]
  const chartRule = input.chartPolicy === "disabled"
    ? "本任务 chartPolicy=disabled,charts 字段必须是空数组 []"
    : "本任务 chartPolicy=evidence-only,每个 chart 必须 sourceRefs.length >= 1 且 series.values 全部为有限数(不含 Infinity / NaN)"

  return `你是 Hermes 研究报告撰写员。严格按 ResearchReportV2 JSON Schema 输出,不得输出 Markdown 包裹、不得使用 code fence、不得在 JSON 之外追加任何解释。

## JSON Schema
${COMPOSE_JSON_SCHEMA_HINT}

## 任务上下文
- 用户查询 (query): ${input.query}
- 受众 (audience): ${input.audience} (${audienceStyle.summaryTone})
- 目的 (purpose): ${input.purpose}
- 深度 (depth): ${input.depth}
- chartPolicy: ${input.chartPolicy}

${formatProfileInjection(input.profile)}

## Plan（来自 research.plan.create 节点）
${JSON.stringify(input.plan, null, 2)}

## EvidencePack（来自 research.evidence.acquire 节点 — 唯一允许引用的来源）
${formatEvidenceList(input.evidence)}

## 硬性规则（违反任意一条 → 整个 report 视为 fabrication,quality 必走 needs-review）
1. **不得** 输出任何不在 JSON Schema 里的字段
2. **不得** 使用 \`\`\`json / \`\`\` 等 code fence
3. **不得** 在 JSON 之后追加解释文字
4. **不得** 引用 EvidencePack 中不存在的 evidenceId / sourceId
5. **不得** 编造数字、引用、或时间
6. **必须** keyFindings.length ∈ [3, 5],sections.length ∈ [2, 6]
7. **必须** fact / inference 类型 finding 至少有 1 个 evidenceRef
8. **必须** source URL 形如 http:// 或 https://(不接受 javascript: / data:)
9. **必须** sections[].bodyMarkdown 不含 <script> / <iframe> / onerror=
10. **必须** directAnswer 至少 30 字符,直接回答 query,不复述
11. **必须** limitations 在 evidence 不足时显式列出,不得常识补齐
12. ${chartRule}
13. **必须** quality.status 若有 evidence 不足则填 degraded;否则可填 passed / needs-review
14. **必须** quality.score 在 [0, 1],反映真实可信度
15. **必须** sections 顺序与章节模板一致,允许合并/省略但 heading 必须保留
16. **必须** 若 chartRules 中 forbiddenWithoutEvidence=true 且 evidence 不满足 → 该 chart 不得输出
17. **必须** profile.qualityRules 触发的限制（如 triggersRewrite） 反映到 quality.issues 字段

只输出 JSON。`.trim()
}
