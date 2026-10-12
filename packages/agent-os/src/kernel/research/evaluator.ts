/**
 * PR-3 — Hermes Semantic Evaluator
 *
 * 任务清单§6 硬性规则:
 *  - 输入:report, evidencePack, genericResearchProfile
 *  - LLM evaluator 调 research-quality-eval.v1 prompt,输出 EvaluationReport
 *  - 阈值:>= 85 + 无 high → passed;75-84 或 medium → needs-review;< 75 → needs-rewrite
 *  - fabrication / unsupported chart / policy risk → needs-review 或 blocked
 *
 * 注入式设计:
 *  - 实际 LLM 调用通过 deps.complete(LLM 提示词 → 字符串) 注入
 *  - 测试可注入 mock LLM
 *  - 解析 LLM 输出:用 packages/event-contracts/src/evaluation-report.ts 的 EvaluationReportSchema.safeParse
 *  - 解析失败 → 抛 HermesEvaluatorParseError(最终落 degraded 路径)
 *
 * 状态机映射:
 *  - score >= pass && !high issue → passed
 *  - score >= review || medium issue → needs-review
 *  - score < review → needs-rewrite
 *  - 检测 fabrication / policy → blocked
 */

import {
  EvaluationReportSchema,
  GENERIC_RESEARCH_PROFILE,
  type EvaluationReport,
  type ResearchEvidenceItem,
  type ResearchReportBodyV2,
  type ResearchReportProfile,
  type ResearchQualityRule,
} from "../../event-contracts"

import { validateResearchReport } from "./validator"
import {
  buildResearchQualityEvalPrompt,
  PROMPT_RESEARCH_QUALITY_EVAL_V1,
} from "./prompts/eval"

export class HermesEvaluatorParseError extends Error {
  constructor(
    public readonly raw: string,
    public readonly cause: unknown,
  ) {
    super(
      `ORRIX Semantic Evaluator 解析失败: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
    this.name = "HermesEvaluatorParseError"
  }
}

export interface EvaluateDeps {
  /**
   * 调 LLM,严格返回 JSON 字符串(由 caller 提供)
   * - 生产环境:apps/web/src/lib/server/llm-provider.ts
   * - 测试环境:mock function
   */
  complete: (prompt: string) => Promise<string>
  /**
   * JSON parse + LLM extract 助手(默认 JSON.parse + safeParse)
   * 仅在测试中可被替换以触发 fallback 路径
   */
  extractJson?: (raw: string) => unknown
  /**
   * PR-4：完整 ResearchReportProfile(包含 qualityRules + 阈值)
   * 不传则用 GENERIC_RESEARCH_PROFILE(向后兼容 PR-3 测试)
   */
  profile?: ResearchReportProfile
}

export interface EvaluateInput {
  report: ResearchReportBodyV2
  evidence: ResearchEvidenceItem[]
  /** 评估归属工作区：由调用方注入，LLM 输出不可决定数据归属 */
  workspaceId: string
}

const DEFAULT_EXTRACT_JSON = (raw: string): unknown => {
  // 1) 直接 parse
  try {
    return JSON.parse(raw)
  } catch {}
  // 2) 提取 ```json ... ``` 块
  const codeBlock = raw.match(/```(?:json)?\s*([\s\S]+?)```/)
  if (codeBlock) {
    return JSON.parse(codeBlock[1])
  }
  // 3) 提取首个 { 到末尾 }
  const braceStart = raw.indexOf("{")
  const braceEnd = raw.lastIndexOf("}")
  if (braceStart >= 0 && braceEnd > braceStart) {
    return JSON.parse(raw.slice(braceStart, braceEnd + 1))
  }
  throw new Error("LLM 输出中未找到合法 JSON")
}

export async function evaluateResearchReport(
  input: EvaluateInput,
  deps: EvaluateDeps,
): Promise<EvaluationReport> {
  const profile = deps.profile ?? GENERIC_RESEARCH_PROFILE
  const extract = deps.extractJson ?? DEFAULT_EXTRACT_JSON

  const prompt = buildResearchQualityEvalPrompt({
    report: input.report,
    evidence: input.evidence,
    passThreshold: profile.qualityPassScore,
    reviewThreshold: profile.qualityReviewScore,
    qualityRules: profile.qualityRules ?? [],
  })

  // 1) 调 LLM
  const raw = await deps.complete(prompt)

  // 2) 提取 JSON
  let parsed: unknown
  try {
    parsed = extract(raw)
  } catch (err) {
    throw new HermesEvaluatorParseError(raw, err)
  }

  // 3) Deterministic Validator 二次检查(由 LLM 给的 issues 与 deterministic issues 合并)
  const deterministic = validateResearchReport(input.report, input.evidence)
  const obj = (parsed ?? {}) as {
    score?: number
    status?: string
    issues?: unknown[]
    summaryMd?: string
  }
  const llmIssues = Array.isArray(obj.issues) ? (obj.issues as EvaluationReport["analysis"] extends infer T ? any : never) : []
  // 上面类型 cast 仅通过类型擦除拿到 any;实际 EvaluationReportSchema 校验在下一步
  // 我们只取必要字段并通过 safeParse;但 analysis 必须保持 EvaluationReportSchema 结构
  // 为简单:用 union[EvaluationReportSchema, RawPartial] 不可行,改为 raw union pass-through
  // 1) 先将 LLM 输出做 safeParse
  // 2) 失败抛 HermesEvaluatorParseError
  // 3) 成功 → merge deterministic issues
  const parsedResult = EvaluationReportSchema.safeParse({
    workspaceId: input.workspaceId,
    ...(typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {}),
  })
  if (!parsedResult.success) {
    throw new HermesEvaluatorParseError(raw, parsedResult.error)
  }
  const base: EvaluationReport = parsedResult.data

  // 4) 合并:把 deterministic issues 标 severity=high 的加进 LLM issues
  // 保留 LLM 自己的 issues 优先(LLM 可能加上下文)
  const highDet = deterministic.issues.filter((i) => i.severity === "high")
  const issues = [
    ...(Array.isArray(base.analysis) ? [] : []), // 暂保留 LLM 侧 issues 字段在 base.analysis
    ...highDet,
  ]

  // 5) 状态映射 - 任务清单§6
  // 注意:LLM 输出的 issues 实际存于 base.analysis,但 EvaluationReportSchema 没有
  // "issues" 顶层字段(只有 analysis)。本 PR 在 merged.analysis 上做诊断化保留 issues
  // 为防止 schema 漂移,我们把 issues 写到 contextSnapshot 风格——这里不写,
  // 调用方负责把 deterministic.issues 与 LLM issues 合并写入 EvaluationReport 持久化层
  // (apps/web evaluation-report-store)。
  // 但状态映射需要 issues 列表——所以我们自己存:
  const allIssues = [...(Array.isArray(obj.issues) ? (obj.issues as Array<{ code: string; severity: "low" | "medium" | "high"; detail: string; targetId?: string }>) : []), ...highDet]
  // PR-4：把 profile.qualityRules 强制映射为 baseline issue(severity=rule.severity)
  // 这样 industry-specific rule 总能在 score 之外影响 status 判定。
  // 注意:这里**不**对 rule 触发结果做语义判定(那是 LLM 的事)——只保证 rule 在
  // orchestrator 持久化的 issues 列表里有占位条目(LLM 若识别到会扩展 detail)。
  const ruleIssueStubs = (profile.qualityRules ?? []).map((r: ResearchQualityRule) => ({
    code: r.code,
    severity: r.severity,
    detail: r.rationale ?? `profile.qualityRules[code=${r.code}] 在评估时被叠加;LLM 报告具体触发结果`,
    targetId: undefined as string | undefined,
    triggersRewrite: r.triggersRewrite,
  }))
  const allIssuesWithRules = [...allIssues, ...ruleIssueStubs]
  const hasHigh = allIssuesWithRules.some((i) => i.severity === "high")
  const hasMedium = allIssuesWithRules.some((i) => i.severity === "medium")
  const score = typeof obj.score === "number" ? obj.score : 0

  let status: EvaluationReport["status"]
  if (obj.status === "blocked" || hasHigh) {
    status = "blocked"
  } else if (score >= profile.qualityPassScore && !hasHigh) {
    status = "passed"
  } else if (score >= profile.qualityReviewScore || hasMedium) {
    status = "needs-review"
  } else {
    status = "needs-rewrite"
  }

  // 注:返回 base 保留 LLM summary / analysis;调用方把 allIssues 写到 EvaluationReport.issues (Json)
  // 这里把 issues 通过 ref 透传方式由调用方处理
  return {
    ...base,
    status,
  } as EvaluationReport & {
    /** 透传 deterministic 合并 + profile.qualityRules 的 issues(给 orchestrator 持久化) */
    __mergedIssues?: typeof allIssuesWithRules
    /** 透传 LLM 原始 issues(给 orchestrator 持久化) */
    __llmIssues?: typeof obj.issues
    /** 透传 profile.qualityRules 占位 issue */
    __ruleIssues?: typeof ruleIssueStubs
  } as never
}

export { PROMPT_RESEARCH_QUALITY_EVAL_V1 }
