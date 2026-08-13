/**
 * Selector 权重配置（N2-2）
 *
 * 权重是「配置」，从配置读取且有默认值；默认值变更需写审计（由 selector.ts
 * 编排层经 fail-closed 审计触发，本文件不直接写库）。
 *
 * 本文件纯函数：零 DB / 零 I/O / 零副作用。
 */
import type { SelectorWeights } from "./factors"

/** 七因子权重键（与契约 §3.6 scoreBreakdown 的 7 字段一一对应）。 */
export const WEIGHT_KEYS = [
  "match",
  "quality",
  "evidence",
  "health",
  "cost",
  "latency",
  "risk",
] as const

/** 默认权重表（变更必须写审计，禁止散落在 Selector 代码里）。 */
export const DEFAULT_WEIGHTS: Readonly<SelectorWeights> = Object.freeze({
  match: 0.25,
  quality: 0.15,
  evidence: 0.1,
  health: 0.2,
  cost: 0.1,
  latency: 0.05,
  risk: 0.15,
})

/** 权重和偏离 1.0 的容差。 */
const SUM_TOLERANCE = 0.001

export interface WeightValidationResult {
  ok: boolean
  reason?: string
}

/** 校验权重：非负有限数 + 和约等于 1.0。 */
export function validateWeights(w: SelectorWeights): WeightValidationResult {
  let sum = 0
  for (const k of WEIGHT_KEYS) {
    const v = w[k]
    if (!Number.isFinite(v) || v < 0) {
      return { ok: false, reason: `weight.${k} 必须为非负有限数` }
    }
    sum += v
  }
  if (sum <= 0) return { ok: false, reason: "权重和必须 > 0" }
  if (Math.abs(sum - 1) > SUM_TOLERANCE) {
    return { ok: false, reason: `权重和应约等于 1.0，实际 ${sum}` }
  }
  return { ok: true }
}

export type WeightSource = "default" | "override" | "fallback-invalid"

export interface ResolvedWeights {
  weights: SelectorWeights
  source: WeightSource
}

/**
 * 解析权重：配置覆盖 > 默认表；非法覆盖（负数 / 和为 0 / 偏离 1.0）回退默认。
 */
export function resolveWeights(override?: Partial<SelectorWeights> | null): ResolvedWeights {
  if (!override) return { weights: { ...DEFAULT_WEIGHTS }, source: "default" }
  const merged: SelectorWeights = { ...DEFAULT_WEIGHTS, ...override }
  const validation = validateWeights(merged)
  if (!validation.ok) {
    return { weights: { ...DEFAULT_WEIGHTS }, source: "fallback-invalid" }
  }
  return { weights: merged, source: "override" }
}
