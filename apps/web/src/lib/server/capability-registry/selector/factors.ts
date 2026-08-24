/**
 * Selector 七因子计算（N2-2）
 *
 * 每个因子是纯函数：输入「已查询好的候选 + 观测数据」，输出 0..1 + estimated 标记。
 * 铁律：禁止编造指标 —— 任一因子缺真实观测数据时用保守默认 0.5 并标 estimated=true，
 * 第一次有真实 RuntimeStatus 数据时自动切换为实测。
 *
 * 本文件纯函数：零 DB / 零 I/O / 零副作用（不 import prisma/fetch/fs）。
 */
import type {
  CapabilityContractV1,
  CapabilityImplementationV1,
  CapabilityRuntimeStatusV1,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 类型
// ============================================================

export type FactorKey =
  | "match"
  | "quality"
  | "evidence"
  | "health"
  | "cost"
  | "latency"
  | "risk"

/** 七因子数值（与契约 §3.6 scoreBreakdown 的 7 字段一一对应）。 */
export type FactorMap = Record<FactorKey, number>

/** 七因子 estimated 标记（internal，不进入冻结的 CapabilityCandidate.scoreBreakdown）。 */
export type EstimatedMap = Record<FactorKey, boolean>

/** 权重即七因子数值配置（与 FactorMap 同构）。 */
export type SelectorWeights = FactorMap

/** 单因子结果：0..1 数值 + 是否基于估计值。 */
export interface FactorResult {
  value: number
  estimated: boolean
}

/** 单候选观测数据（eligibility 由上游过滤层判定）。 */
export interface CandidateObservation {
  implementationId: string
  impl: CapabilityImplementationV1
  status: CapabilityRuntimeStatusV1 | null
}

/** 因子计算上下文（相对归一化范围由上游跨候选预计算）。 */
export interface FactorContext {
  contract: CapabilityContractV1
  /** TaskEnvelope 意图提示（capabilityHints / intent tags），可为空。 */
  hints: string[]
  /** cost 相对归一化范围（全部 eligible 候选 effectiveCost 的 min/max）。 */
  costRange: { min: number; max: number }
  /** latency 相对归一化范围（全部 eligible 候选 effectiveLatency 的 min/max）。 */
  latencyRange: { min: number; max: number }
}

export interface FactorBreakdown {
  factors: FactorMap
  estimated: EstimatedMap
}

// ============================================================
// 工具
// ============================================================

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5
  return Math.min(1, Math.max(0, v))
}

/** 相对归一化：值越低分越高（1 = 最优）。范围退化（min==max）时全部给 1.0。 */
function lowerIsBetter(value: number, range: { min: number; max: number }): number {
  if (!Number.isFinite(value)) return 0.5
  if (range.max <= range.min) return 1
  return clamp01(1 - (value - range.min) / (range.max - range.min))
}

// ============================================================
// 单因子纯函数
// ============================================================

/** match：意图提示与契约 intentTags 的 Jaccard 重叠；无 hint → 0.5 中性（estimated）。 */
export function matchFactor(contract: CapabilityContractV1, hints: string[]): FactorResult {
  if (!hints || hints.length === 0) return { value: 0.5, estimated: true }
  const contractTags = contract.discovery.intentTags ?? []
  if (contractTags.length === 0) return { value: 0.5, estimated: true }
  const a = new Set(hints)
  const b = new Set(contractTags)
  let inter = 0
  for (const t of a) if (b.has(t)) inter += 1
  const union = new Set([...a, ...b]).size
  return { value: clamp01(inter / union), estimated: false }
}

/** quality：有观测用滚动窗口合成，无观测用保守默认 0.5（estimated）。 */
export function qualityFactor(
  impl: CapabilityImplementationV1,
  status: CapabilityRuntimeStatusV1 | null,
): FactorResult {
  if (status?.rollingWindow) {
    const rw = status.rollingWindow
    const value = clamp01(rw.schemaPassRate) *
      clamp01(1 - rw.policyViolationRate) *
      clamp01(1 - rw.humanOverrideRate)
    return { value: clamp01(value), estimated: false }
  }
  return { value: 0.5, estimated: true }
}

/** evidence：有观测用 evidenceCoverage；无观测用保守默认 0.5（estimated）。 */
export function evidenceFactor(
  contract: CapabilityContractV1,
  status: CapabilityRuntimeStatusV1 | null,
): FactorResult {
  if (status?.rollingWindow) {
    return { value: clamp01(status.rollingWindow.evidenceCoverage), estimated: false }
  }
  // 无观测：evidence.required=true 时略收紧（0.4），否则中性 0.5
  const value = contract.evidence.required ? 0.4 : 0.5
  return { value, estimated: true }
}

/**
 * health：availability + circuitBreaker 映射。
 * unavailable/quarantined/open 已在过滤层排除，本函数只对 eligible 候选评分。
 */
export function healthFactor(status: CapabilityRuntimeStatusV1 | null): FactorResult {
  if (!status) return { value: 0.5, estimated: true }
  // half-open 最谨慎（试探期）
  if (status.circuitBreaker?.state === "half-open") return { value: 0.3, estimated: false }
  if (status.availability === "healthy") return { value: 1.0, estimated: false }
  if (status.availability === "degraded") return { value: 0.6, estimated: false }
  // unavailable / quarantined 已在过滤层排除，理论不可达，保守降分
  return { value: 0.3, estimated: false }
}

/** cost：观测 avgCostUsd 优先，否则用声明 maxCostUsd（此时 estimated=true）；相对候选归一化。 */
export function costFactor(
  impl: CapabilityImplementationV1,
  status: CapabilityRuntimeStatusV1 | null,
  costRange: { min: number; max: number },
): FactorResult {
  const observed = status?.rollingWindow?.avgCostUsd
  if (observed !== undefined && Number.isFinite(observed)) {
    return { value: lowerIsBetter(observed, costRange), estimated: false }
  }
  return { value: lowerIsBetter(impl.runtime.maxCostUsd, costRange), estimated: true }
}

/** latency：观测 p95LatencyMs 优先，否则用声明 timeoutMs（此时 estimated=true）；相对候选归一化。 */
export function latencyFactor(
  impl: CapabilityImplementationV1,
  status: CapabilityRuntimeStatusV1 | null,
  latencyRange: { min: number; max: number },
): FactorResult {
  const observed = status?.rollingWindow?.p95LatencyMs
  if (observed !== undefined && Number.isFinite(observed)) {
    return { value: lowerIsBetter(observed, latencyRange), estimated: false }
  }
  return { value: lowerIsBetter(impl.runtime.timeoutMs, latencyRange), estimated: true }
}

/** risk：riskCeiling × sideEffect × approvalRequired；治理字段必在，永不 estimated。 */
export function riskFactor(contract: CapabilityContractV1): FactorResult {
  const riskCeilingScore: Record<string, number> = { L1: 1.0, L2: 0.8, L3: 0.6, L4: 0.4 }
  const sideEffectScore: Record<string, number> = {
    none: 1.0,
    proposal: 0.9,
    "external-write": 0.7,
    irreversible: 0.5,
  }
  let value = riskCeilingScore[contract.governance.riskCeiling] ?? 0.5
  value *= sideEffectScore[contract.governance.sideEffect] ?? 0.7
  if (contract.governance.approvalRequired) value *= 0.9
  return { value: clamp01(value), estimated: false }
}

// ============================================================
// 组合
// ============================================================

/** 计算单个候选的七因子 breakdown（含 estimated 标记）。 */
export function computeBreakdown(
  candidate: CandidateObservation,
  ctx: FactorContext,
): FactorBreakdown {
  const match = matchFactor(ctx.contract, ctx.hints)
  const quality = qualityFactor(candidate.impl, candidate.status)
  const evidence = evidenceFactor(ctx.contract, candidate.status)
  const health = healthFactor(candidate.status)
  const cost = costFactor(candidate.impl, candidate.status, ctx.costRange)
  const latency = latencyFactor(candidate.impl, candidate.status, ctx.latencyRange)
  const risk = riskFactor(ctx.contract)

  return {
    factors: {
      match: match.value,
      quality: quality.value,
      evidence: evidence.value,
      health: health.value,
      cost: cost.value,
      latency: latency.value,
      risk: risk.value,
    },
    estimated: {
      match: match.estimated,
      quality: quality.estimated,
      evidence: evidence.estimated,
      health: health.estimated,
      cost: cost.estimated,
      latency: latency.estimated,
      risk: risk.estimated,
    },
  }
}
