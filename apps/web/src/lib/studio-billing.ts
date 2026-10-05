/**
 * 营销工作室 · 消耗计价单源（RMB 现金透明化，2026-09-30 拍板）
 *
 * 公式：结算单价(¥) = 目录 officialPriceUsd × 汇率 × (1 + 项目损耗率)
 * - 唯一价格真源 = lib/studio-models 目录（禁止第二价格表）
 * - 汇率缺省 7.2、损耗率缺省 20%（STUDIO_USD_TO_CNY / STUDIO_OVERHEAD_RATE 可覆盖，
 *   服务端快照生效；客户端展示用缺省值——env 覆盖属运维口径，写入快照可溯）
 * - 落库口径：GenerationJob.costEstimate/actualCost 保持 USD 基准（预算熔断与既有
 *   聚合零改动）；RMB 一律由本模块换算派生，历史数据经 cnyFromUsdBase 回补
 * - 视频目录价按 5s 1080p 标准档计（时长加价系数为后续扩展，快照留 durationSec 可溯）
 */
import {
  findStudioImageModel,
  findStudioVideoModel,
} from "@/lib/studio-models"

export const DEFAULT_USD_TO_CNY = 7.2
export const DEFAULT_OVERHEAD_RATE = 0.2

function readPositiveEnv(key: string, fallback: number): number {
  const raw = process.env[key]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** 结算汇率（¥/$）；env 覆盖仅服务端生效，客户端回落缺省 */
export function resolveUsdToCny(): number {
  return readPositiveEnv("STUDIO_USD_TO_CNY", DEFAULT_USD_TO_CNY)
}

/** 项目损耗率（0-1 区间钳制）；env 覆盖仅服务端生效 */
export function resolveOverheadRate(): number {
  const raw = process.env.STUDIO_OVERHEAD_RATE?.trim()
  if (!raw) return DEFAULT_OVERHEAD_RATE
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) return DEFAULT_OVERHEAD_RATE
  return Math.min(value, 1)
}

export interface StudioBillingQuote {
  modelId: string
  /** 目录官方基准价（USD/张 或 USD/条） */
  unitOfficialUsd: number
  /** 结算汇率（¥/$，快照冻结） */
  fxRate: number
  /** 项目损耗率（快照冻结） */
  overheadRate: number
  /** 结算单价（¥，含损耗） */
  unitCny: number
  /** 数量（张/条） */
  count: number
  /** 小计（¥） = unitCny × count */
  totalCny: number
}

/** 按目录模型报价（未知名返回 null，调用方回退缺省模型价） */
export function quoteStudioBilling(input: {
  modelId: string
  count: number
}): StudioBillingQuote | null {
  const model = findStudioImageModel(input.modelId) ?? findStudioVideoModel(input.modelId)
  if (!model) return null
  const fxRate = resolveUsdToCny()
  const overheadRate = resolveOverheadRate()
  const unitCny = model.officialPriceUsd * fxRate * (1 + overheadRate)
  const count = Math.max(1, Math.floor(input.count))
  return {
    modelId: model.id,
    unitOfficialUsd: model.officialPriceUsd,
    fxRate,
    overheadRate,
    unitCny,
    count,
    totalCny: unitCny * count,
  }
}

/** 历史/未快照成本回补：USD 基准价 → ¥（含损耗） */
export function cnyFromUsdBase(usd: number): number {
  return usd * resolveUsdToCny() * (1 + resolveOverheadRate())
}

/** 人民币金额格式化（¥x.xx，负数防御钳 0） */
export function formatCny(value: number): string {
  return `¥${Math.max(0, value).toFixed(2)}`
}
