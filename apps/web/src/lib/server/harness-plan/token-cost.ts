/**
 * Token 级成本计费（N5-1 数据前置）
 *
 * 单价表配置化（禁止硬编码散落在执行器）；computeTokenCost 纯函数：
 * usage 缺失或 provider/model 不在表中 → estimated=true 兜底（不伪造）。
 * 单价表变更须写审计（由编排层触发）。
 */

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
}

export interface TokenPrice {
  /** 每 1K 输入 token 美元单价。 */
  inputUsdPer1k: number
  /** 每 1K 输出 token 美元单价。 */
  outputUsdPer1k: number
}

/** token 单价表（provider → model → 单价）。 */
export const TOKEN_PRICE_TABLE: Readonly<Record<string, Readonly<Record<string, TokenPrice>>>> = {
  deepseek: {
    "deepseek-chat": { inputUsdPer1k: 0.00027, outputUsdPer1k: 0.0011 },
  },
  anthropic: {
    "claude-sonnet-4-6": { inputUsdPer1k: 0.003, outputUsdPer1k: 0.015 },
  },
}

export interface TokenCostResult {
  costUsd: number
  estimated: boolean
}

/** 按 token 级单价计算成本（纯函数）。 */
export function computeTokenCost(
  provider: string,
  model: string,
  usage: TokenUsage | null | undefined,
): TokenCostResult {
  const price = TOKEN_PRICE_TABLE[provider]?.[model]
  if (!price || !usage) {
    return { costUsd: 0, estimated: true }
  }
  const costUsd =
    (usage.promptTokens / 1000) * price.inputUsdPer1k +
    (usage.completionTokens / 1000) * price.outputUsdPer1k
  return { costUsd, estimated: false }
}
