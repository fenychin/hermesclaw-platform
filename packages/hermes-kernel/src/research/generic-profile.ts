/**
 * PR-3 — Generic research profile（默认）
 *
 * 任务清单明文：本 PR 不新增行业特化模板，默认使用 generic research profile。
 *
 * 集中存放通用默认值（audience/purpose/depth/chartPolicy + 信任阈值 + 评估阈值）
 * 行业特化 profile 留待 PR-4 候选 / 未来 industry-pack 注入。
 *
 * 不被业务代码 if/else 分支消费——业务代码应当读 ResearchRequestInput 显式字段。
 * 这里是 hermes-kernel/research 节点的默认填缺。
 */

import type {
  ResearchAudience,
  ResearchAutomationLevelInput,
  ResearchChartPolicy,
  ResearchDepth,
  ResearchPurpose,
  ResearchRiskLevelInput,
} from "@hermesclaw/event-contracts"

/** generic research profile — 不含行业字段 */
export interface GenericResearchProfile {
  /** 信任阈值(evidence credibility 中位数低于此值 → needs-review) */
  credibilityThreshold: number
  /** 质量评估阈值(score >= 85 passed;75-84 needs-review;< 75 needs-rewrite) */
  qualityPassScore: number
  qualityReviewScore: number
  /** chart 至少需要的 source 数 */
  chartMinSources: number
  /** EvidencePack 至少需要的 receipt(成功) */
  evidenceMinReceipts: number
  /** evidence.acquire 节点超时(ms) */
  evidenceAcquireTimeoutMs: number
  /** compose 节点超时 */
  composeTimeoutMs: number
  /** eval 节点超时 */
  evaluateTimeoutMs: number
  /** rewrite 节点超时 */
  rewriteTimeoutMs: number
}

export const DEFAULT_GENERIC_RESEARCH_PROFILE: GenericResearchProfile = {
  credibilityThreshold: 0.6,
  qualityPassScore: 85,
  qualityReviewScore: 75,
  chartMinSources: 1,
  evidenceMinReceipts: 1,
  evidenceAcquireTimeoutMs: 60_000,
  composeTimeoutMs: 90_000,
  evaluateTimeoutMs: 60_000,
  rewriteTimeoutMs: 60_000,
}

/**
 * 业务未传值时,按 taskId 调用 getProfile() 取得兜底值。
 * 行业特化 profile 留待 PR-4 接入 harness-bundle WorkflowTemplate 时实现。
 */
export function getGenericProfile(): GenericResearchProfile {
  return DEFAULT_GENERIC_RESEARCH_PROFILE
}

/** 常用 mapper — 不在业务里反复手写 enum → string */
export function automationLevelToNumber(
  level: ResearchAutomationLevelInput,
): 1 | 2 | 3 | 4 {
  return ({ L1: 1, L2: 2, L3: 3, L4: 4 } as const)[level]
}

/** 风险分级字符串约定 */
export const RISK_LEVEL_TO_NUMBER: Record<ResearchRiskLevelInput, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
}

/**
 * depth → evidence receive 最小数量提示(给 OpenClaw dispatch 作为 plan 提示)
 * 仅作 hint,OpenClaw 实际可返回更多/更少 evidence
 */
export const DEPTH_EVIDENCE_HINT: Record<
  ResearchDepth,
  { min: number; max: number }
> = {
  quick: { min: 1, max: 3 },
  standard: { min: 3, max: 8 },
  deep: { min: 5, max: 15 },
}

/**
 * audience / purpose → compose 风格 hint
 * 不是必须,只是给 LLM compose 节点做 prompt 注入
 */
export const COMPOSE_STYLE_HINT: Record<
  ResearchAudience,
  { summaryTone: string; depthHint: string }
> = {
  executive: {
    summaryTone: "executive-summary-tone",
    depthHint: "direct-and-decision-oriented",
  },
  operator: {
    summaryTone: "operator-actionable",
    depthHint: "action-items-and-risks",
  },
  analyst: {
    summaryTone: "analyst-detailed",
    depthHint: "deep-with-evidence-chain",
  },
}

/**
 * chart policy "disabled" → 强制 chartPolicy 阻断 compose 节点输出 charts 字段
 * "evidence-only" → 严格校验每个 chart.sourceRefs 非空
 */
export function isChartDisabled(policy: ResearchChartPolicy): boolean {
  return policy === "disabled"
}
