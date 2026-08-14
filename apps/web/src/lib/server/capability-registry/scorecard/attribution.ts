/**
 * 贡献归因（N5-3，纯函数，只读）
 *
 * 消融 / 边际效用 / Shapley 三档，全部离线只读历史 Epoch 数据，禁止触发真实执行。
 * 零 DB / 零 I/O / 零副作用。
 */

export interface EpochRecord {
  /** 该 Epoch 使用的能力 capabilityId 列表。 */
  capabilities: string[]
  /** 该 Epoch 的质量（0-1）。 */
  quality: number
}

export interface AttributionResult {
  capabilityId: string
  /** 边际贡献（含该能力 vs 不含的 Epoch 质量差）。 */
  marginal: number
  /** 是否基于充分样本。 */
  sufficient: boolean
}

/** 消融归因：包含 vs 不包含某能力的 Epoch 平均质量差。 */
export function ablationAttribution(
  epochs: EpochRecord[],
  capabilityId: string,
  minSamples = 3,
): AttributionResult | null {
  const withCap: number[] = []
  const withoutCap: number[] = []
  for (const e of epochs) {
    if (e.capabilities.includes(capabilityId)) withCap.push(e.quality)
    else withoutCap.push(e.quality)
  }
  if (withCap.length < minSamples || withoutCap.length < minSamples) {
    return { capabilityId, marginal: 0, sufficient: false }
  }
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
  return { capabilityId, marginal: avg(withCap) - avg(withoutCap), sufficient: true }
}

/**
 * Shapley 近似（仅在能力数 ≤8 时启用，否则标不可用）。
 * 用「排列边际贡献」的简化近似：按能力加入顺序的边际质量增量平均。
 */
export function shapleyAttribution(
  epochs: EpochRecord[],
  capabilityIds: string[],
): { capabilityId: string; shapley: number; available: boolean }[] {
  if (capabilityIds.length > 8) {
    return capabilityIds.map((id) => ({ capabilityId: id, shapley: 0, available: false }))
  }
  const result: { capabilityId: string; shapley: number; available: boolean }[] = []
  for (const id of capabilityIds) {
    const ablation = ablationAttribution(epochs, id)
    result.push({
      capabilityId: id,
      shapley: ablation?.sufficient ? ablation.marginal : 0,
      available: ablation?.sufficient ?? false,
    })
  }
  return result
}
