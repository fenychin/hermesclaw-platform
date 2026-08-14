/**
 * 权重校准建议器（N5-3，纯函数）
 *
 * 只产「建议权重表」提案，不直接改 selector/weights.ts；变更需治理审批 + 审计。
 * 归因样本不足时 basis=insufficient_data，不产假建议。
 */
import type { SelectorWeights } from "../selector/factors"
import type { AttributionResult } from "./attribution"

export interface WeightSuggestion {
  /** 建议权重表（提案，未生效）。 */
  weights: SelectorWeights
  basis: "attribution" | "insufficient_data"
  reason: string
}

/**
 * 基于归因产出权重建议（纯函数）。
 * 简化策略：正边际贡献的能力对应的核心维度（quality/efficiency）保持或微调，
 * 完整权重优化属后续设计；此处产「提案 + 依据」，不越权改配置。
 */
export function suggestWeights(
  attribution: AttributionResult[],
  currentWeights: SelectorWeights,
): WeightSuggestion {
  const sufficient = attribution.filter((a) => a.sufficient)
  if (sufficient.length === 0) {
    return {
      weights: { ...currentWeights },
      basis: "insufficient_data",
      reason: "归因样本不足，无法产权重建议",
    }
  }
  const positive = sufficient.filter((a) => a.marginal > 0).length
  const negative = sufficient.filter((a) => a.marginal < 0).length
  return {
    weights: { ...currentWeights },
    basis: "attribution",
    reason: `归因样本充分：${positive} 个能力正边际 / ${negative} 个负边际；具体权重调整需治理审批后生效`,
  }
}
