/**
 * PR-3 — research-plan.v1 prompt builder
 *
 * 注入到 LLM system prompt(单轮,严格 JSON 输出)
 * 任务清单硬性规定:Plan 输出只输出严格 JSON,不能 Markdown / code fence / 解释
 *
 * 提示词设计原则:
 *  - 给 LLM 一份"硬性 JSON Schema 提示" + 少量 few-shot
 *  - 注入 ResearchRequestInput 关键字段(query / audience / purpose / depth)
 *  - 注入 depth → 期望 evidence 数量提示(DEPTH_EVIDENCE_HINT)
 *  - 注入 industryId(若有)+ chartPolicy(决定 chartCandidates 是否输出)
 *
 * 永不在 prompt 里包含 secrets/keys/userId
 */

import type {
  ResearchAudience,
  ResearchChartPolicy,
  ResearchDepth,
  ResearchPurpose,
  ResearchReportProfile,
  ResearchSectionTemplate,
  ResearchChartRule,
} from "@hermesclaw/event-contracts"
import { COMPOSE_STYLE_HINT, DEPTH_EVIDENCE_HINT } from "../generic-profile"

export const PROMPT_RESEARCH_PLAN_V1 = "research-plan.v1" as const

export interface ResearchPlanPromptInput {
  query: string
  audience: ResearchAudience
  purpose: ResearchPurpose
  depth: ResearchDepth
  industryId?: string
  chartPolicy: ResearchChartPolicy
  /** PR-4：profile 注入 —— plan 节点读取 sectionTemplates 决定章节数 / chartCandidates 决定图表候选 */
  profile: ResearchReportProfile
}

const PLAN_JSON_SCHEMA_HINT = `{
  "answerTarget": "string",
  "audience": "executive|operator|analyst",
  "requiredEvidenceTypes": ["search-result" | "official-site" | "academic" | "news" | "industry-report"],
  "sectionPlan": [{ "heading": "string", "question": "string", "evidenceIds": ["string"] }],
  "comparisonNeeded": boolean,
  "chartCandidates": [{ "question": "string", "requiredMetrics": ["string"], "evidenceIds": ["string"] }],
  "risks": ["string"]
}`

export function buildResearchPlanPrompt(input: ResearchPlanPromptInput): string {
  const depthRange = DEPTH_EVIDENCE_HINT[input.depth]
  const audienceStyle = COMPOSE_STYLE_HINT[input.audience]
  const chartRule = input.chartPolicy === "disabled"
    ? "本任务 chartPolicy=disabled,chartCandidates 必须是空数组 []"
    : "本任务 chartPolicy=evidence-only,每个 chartCandidate 必须有至少 1 个 evidenceId"
  const sectionTemplates = input.profile.sectionTemplates
    .map(
      (s: ResearchSectionTemplate, i: number) =>
        `  ${i + 1}. id="${s.id}" heading="${s.heading}" question="${s.question}" maxTakeaways=${s.maxTakeaways}`,
    )
    .join("\n")
  const chartRulesHint = input.profile.chartRules.length
    ? input.profile.chartRules
        .map(
          (r: ResearchChartRule) =>
            `  - type=${r.chartType} requiredMetrics=[${r.requiredMetrics.join(", ")}] forbiddenWithoutEvidence=${r.forbiddenWithoutEvidence}`,
        )
        .join("\n")
    : "  (无)"

  return `你是 Hermes 研究规划师。按以下 ResearchPlan JSON Schema 严格输出,不得输出 Markdown 包裹、不得使用 code fence、不得附加任何解释。

## JSON Schema（必须严格遵守）
${PLAN_JSON_SCHEMA_HINT}

## 任务上下文
- 用户查询 (query): ${input.query}
- 受众 (audience): ${input.audience}
- 目的 (purpose): ${input.purpose}
- 深度 (depth): ${input.depth}（期望 evidence 数量 ${depthRange.min} - ${depthRange.max} 条）
- 行业 (industryId): ${input.industryId ?? "generic"}
- 风格指引: ${audienceStyle.summaryTone}; ${audienceStyle.depthHint}

## Industry Profile（PR-4 注入 —— 决定 sectionPlan 章节数与 chartCandidates）
profileId=${input.profile.id} version=${input.profile.version}

### 章节模板（决定 sectionPlan 长度;若模板 <3 则填满到 3 章节,若 >6 则截到 6 章节）
${sectionTemplates}

### 图表规则（chartCandidates 必须基于此生成;forbiddenWithoutEvidence=true 时无 evidence 则跳过）
${chartRulesHint}

## 硬性规则
1. **不得** 输出任何不在 JSON Schema 里的字段
2. **不得** 使用 \`\`\`json 包裹
3. **不得** 在 JSON 之后追加解释文字
4. **必须** 在 answerTarget 中用 1-3 句陈述最终目标(用 audience 风格)
5. **必须** 在 sectionPlan 列出 3-6 个章节（按 profile.sectionTemplates 顺序）
6. **必须** 标注每章节需要回答的问题(question) —— 优先复用 profile.sectionTemplates[].question
7. ${chartRule}
8. risks 至少列 1 条（如无则填 ["上下文有限"]）

只输出 JSON。`.trim()
}
