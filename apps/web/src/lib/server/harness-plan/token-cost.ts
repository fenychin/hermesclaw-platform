/**
 * Token 级成本计费（N5-1 数据前置）
 *
 * 单价表配置化（禁止硬编码散落在执行器）；computeTokenCost 纯函数：
 * usage 缺失或 provider/model 不在表中 → estimated=true 兜底（不伪造）。
 * 单价表变更须写审计（由编排层触发）。
 *
 * 2026-08-27 口径变更：单价表改为官方人民币定价（元/百万 tokens，贴近厂商定价页），
 * 杜绝人工汇率换算误差；computeTokenCost 出口仍为 USD（下游 Harness 契约
 * HarnessNodeResultV1.metrics.costUsd 为美元口径），按 USD_TO_CNY_RATE 折算。
 * DeepSeek 输入按缓存命中/未命中双档：未命中价存 inputCnyPer1m（计费用，保守不低估），
 * 命中价存 inputCacheHitCnyPer1m（备用，当前 usage 无缓存命中信息）。
 */

/** 参考汇率（CNY → USD），计费展示口径，可按需调整。 */
export const USD_TO_CNY_RATE = 7.1

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
}

export interface TokenPrice {
  /** 每百万输入 token 人民币单价（元/M；DeepSeek 为缓存未命中价）。 */
  inputCnyPer1m: number
  /** 每百万输出 token 人民币单价（元/M）。 */
  outputCnyPer1m: number
  /** DeepSeek 上下文缓存命中输入价（元/M，可选）；缺省时按 inputCnyPer1m（未命中价）计费。 */
  inputCacheHitCnyPer1m?: number
}

/**
 * token 单价表（provider → model → 单价，人民币元/百万 tokens）。
 * 2026-08-27：四家国内 Provider 新版官方模型单价（官方定价页口径）；
 * anthropic 官方按美元计价，按 USD_TO_CNY_RATE 折算为人民币口径。
 */
export const TOKEN_PRICE_TABLE: Readonly<Record<string, Readonly<Record<string, TokenPrice>>>> = {
  deepseek: {
    // DeepSeek 官方人民币价（输入分缓存命中/未命中两档）
    "deepseek-chat": { inputCnyPer1m: 2.0, inputCacheHitCnyPer1m: 0.5, outputCnyPer1m: 8.0 },
    // 2026-08-27 官方小写 API ID（端点只接受此命名，大小写/版本后缀名会 400）
    "deepseek-v4-flash-vision-exp": { inputCnyPer1m: 3.0, inputCacheHitCnyPer1m: 0.1, outputCnyPer1m: 9.0 },
    "deepseek-v4-pro": { inputCnyPer1m: 9.0, inputCacheHitCnyPer1m: 0.3, outputCnyPer1m: 27.0 },
  },
  anthropic: {
    // $3/$15 每百万 tokens，按 7.1 折算
    "claude-sonnet-4-6": { inputCnyPer1m: 21.3, outputCnyPer1m: 106.5 },
  },
  zai: {
    "glm-5.3": { inputCnyPer1m: 8.0, outputCnyPer1m: 28.0 },
    "glm-5.3-flash": { inputCnyPer1m: 0.8, outputCnyPer1m: 2.8 },
  },
  moonshot: {
    "kimi-k3": { inputCnyPer1m: 21.0, outputCnyPer1m: 105.0 },
  },
  minimax: {
    "MiniMax-M3": { inputCnyPer1m: 4.2, outputCnyPer1m: 16.8 },
  },
}

export interface TokenCostResult {
  costUsd: number
  estimated: boolean
}

/** 按 token 级单价计算成本（纯函数）。表内为人民币元/M，出口折算为 USD。 */
export function computeTokenCost(
  provider: string,
  model: string,
  usage: TokenUsage | null | undefined,
): TokenCostResult {
  const price = TOKEN_PRICE_TABLE[provider]?.[model]
  if (!price || !usage) {
    return { costUsd: 0, estimated: true }
  }
  const costCny =
    (usage.promptTokens / 1_000_000) * price.inputCnyPer1m +
    (usage.completionTokens / 1_000_000) * price.outputCnyPer1m
  return { costUsd: costCny / USD_TO_CNY_RATE, estimated: false }
}
