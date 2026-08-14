/**
 * Selector 加权求和（N2-2）
 *
 * 纯函数：输入七因子 breakdown + 权重，输出 0..1 总分 + 是否估计值。
 * 零 DB / 零 I/O / 零副作用。
 */
import type { FactorBreakdown, FactorMap, SelectorWeights } from "./factors"
import { WEIGHT_KEYS } from "./weights"

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.min(1, Math.max(0, v))
}

export interface ScoredCandidate {
  implementationId: string
  score: number
  scoreBreakdown: FactorMap
  /** 任一因子 estimated=true 时为 true（供审计标注「评分基于估计值」）。 */
  estimated: boolean
}

/** 加权求和：score = Σ(factor[k] * weight[k])，任一因子 estimated → estimated=true。 */
export function weightedScore(
  implementationId: string,
  breakdown: FactorBreakdown,
  weights: SelectorWeights,
): ScoredCandidate {
  let score = 0
  let estimated = false
  for (const k of WEIGHT_KEYS) {
    score += breakdown.factors[k] * weights[k]
    if (breakdown.estimated[k]) estimated = true
  }
  return {
    implementationId,
    score: clamp01(score),
    scoreBreakdown: breakdown.factors,
    estimated,
  }
}
