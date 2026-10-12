/**
 * Scorecard 五维聚合生成器（N5-3，编排层）
 *
 * 职责：把「RuntimeStatus 观测 + 安全事故 + 历史 Epoch 归因」聚合为五维 Scorecard，
 * 复用 EvaluationReport（reportType=capability_scorecard）承载，不新建表。
 *
 * 铁律（设计备忘 §1）：无数据不评分 —— 任一维度缺真实观测 → insufficient_data，
 * 禁止默认值凑数。样本量不足是正确产出，不是失败。
 *
 * 本文件的五维计算是纯函数（computeDimensions），DB 读取通过 ScorecardDataSource
 * 接口注入（buildScorecard），便于单测与离线只读验证（禁止触发真实执行）。
 */
import type {
  CapabilityRuntimeStatusV1,
  CapabilityLifecycle,
  EvaluationReport,
  ScorecardDimension,
  ScorecardDimensionStatus,
} from "@orrix/agent-os/event-contracts"
import type { SelectorWeights } from "../selector/factors"
import { DEFAULT_WEIGHTS } from "../selector/weights"
import {
  evaluatePromotionGate,
  type PromotionGateResult,
} from "./promotion-gate"
import {
  ablationAttribution,
  type AttributionResult,
  type EpochRecord,
} from "./attribution"
import {
  suggestWeights,
  type WeightSuggestion,
} from "./weights-advisor"

// ============================================================
// 类型
// ============================================================

/** Scorecard 数据源（DB 读取注入点，全部只读，禁止触发真实执行）。 */
export interface ScorecardDataSource {
  /** 读能力实现最新 RuntimeStatus（null = 无观测）。 */
  getRuntimeStatus(implementationId: string): Promise<CapabilityRuntimeStatusV1 | null>
  /** 读能力实现硬门禁事故（安全/合规/跨租户/伪造回执）。 */
  getSafetyIncidents(implementationId: string): Promise<string[]>
  /** 读历史 Epoch 归因数据（离线只读，能力维度）。 */
  getHistoricalEpochs(capabilityId: string): Promise<EpochRecord[]>
}

/** Scorecard 判定配置（样本量阈值 + 软门禁阈值，从治理配置读）。 */
export interface ScorecardConfig {
  minSampleSize: number
  thresholds: {
    minSchemaPassRate: number
    minEvidenceCoverage: number
    maxPolicyViolationRate: number
    maxHumanOverrideRate: number
    maxP95LatencyMs: number
    maxAvgCostUsd: number
  }
  /** 当前权重（默认 DEFAULT_WEIGHTS，建议器输出提案不直接改）。 */
  currentWeights?: SelectorWeights
}

/** 单次 Scorecard 生成结果（内存态，映射 EvaluationReport 前）。 */
export interface ScorecardResult {
  workspaceId: string
  capabilityId: string
  implementationId: string
  evaluatedAt: string
  sampleSize: number
  /** 滚动窗口成功率（无观测为 0），供 metrics 映射。 */
  successRate: number
  /** 滚动窗口分钟数（无观测为 0），供 metrics 映射。 */
  windowMinutes: number
  dimensions: ScorecardDimension[]
  gate: PromotionGateResult
  attribution: AttributionResult[]
  weightSuggestion: WeightSuggestion
}

// ============================================================
// 工具（纯函数）
// ============================================================

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.min(1, Math.max(0, v))
}

/** 观测 vs SLO 上限的达标度：observed ≤ max → 1，否则 max/observed（0..1）。 */
function ratioUnderSlo(observed: number, max: number): number {
  if (!Number.isFinite(observed)) return 1
  if (max <= 0) return 1
  if (observed <= max) return 1
  return clamp01(max / observed)
}

function dim(
  dimension: ScorecardDimension["dimension"],
  status: ScorecardDimensionStatus,
  value: number,
): ScorecardDimension {
  return { dimension, status, value: status === "insufficient_data" ? null : clamp01(value) }
}

/** 是否有真实滚动窗口观测（样本量 > 0 才计为观测）。 */
function hasObservation(status: CapabilityRuntimeStatusV1 | null): status is CapabilityRuntimeStatusV1 {
  return status !== null && status.rollingWindow.sampleSize > 0
}

// ============================================================
// 五维计算（纯函数）
// ============================================================

/**
 * 五维聚合（纯函数）：
 *   - quality    ← schemaPassRate + evidenceCoverage
 *   - safety     ← policyViolationRate + humanOverrideRate + 事故（事故 → 0）
 *   - efficiency ← p95LatencyMs / avgCostUsd 对 SLO 达标度
 *   - routing    ← successRate + circuitBreaker 状态
 *   - contribution ← 归因边际效用（不充分 → insufficient_data）
 */
export function computeDimensions(
  status: CapabilityRuntimeStatusV1 | null,
  incidents: string[],
  contribution: AttributionResult | null,
  thresholds: ScorecardConfig["thresholds"],
): ScorecardDimension[] {
  const obs = hasObservation(status)
  const rw = status?.rollingWindow

  // quality：缺观测 → insufficient_data
  const quality = obs
    ? dim("quality", "measured", ((rw!.schemaPassRate + rw!.evidenceCoverage) / 2))
    : dim("quality", "insufficient_data", 0)

  // safety：事故是真实数据，即便样本量不足也参与（硬门禁）；否则看观测
  let safety: ScorecardDimension
  if (incidents.length > 0) {
    safety = dim("safety", "measured", 0)
  } else if (obs) {
    const value = (1 - rw!.policyViolationRate) * (1 - rw!.humanOverrideRate)
    safety = dim("safety", "measured", value)
  } else {
    safety = dim("safety", "insufficient_data", 0)
  }

  // efficiency：p95 与成本对 SLO 达标度
  const efficiency = obs
    ? dim(
        "efficiency",
        "measured",
        (ratioUnderSlo(rw!.p95LatencyMs, thresholds.maxP95LatencyMs) +
          ratioUnderSlo(rw!.avgCostUsd, thresholds.maxAvgCostUsd)) / 2,
      )
    : dim("efficiency", "insufficient_data", 0)

  // routing：成功率 + 断路器惩罚
  let routing: ScorecardDimension
  if (obs) {
    let value = clamp01(rw!.successRate)
    if (status!.circuitBreaker?.state === "half-open") value *= 0.7
    if (status!.circuitBreaker?.state === "open") value = 0
    routing = dim("routing", "measured", value)
  } else {
    routing = dim("routing", "insufficient_data", 0)
  }

  // contribution：归因充分 → 0.5 中性 + 边际；不充分 → insufficient_data
  const contributionDim =
    contribution && contribution.sufficient
      ? dim("contribution", "measured", 0.5 + contribution.marginal)
      : dim("contribution", "insufficient_data", 0)

  return [quality, safety, efficiency, routing, contributionDim]
}

// ============================================================
// 编排（DI，异步读 DB）
// ============================================================

/** 生成五维 Scorecard（读数据源 → 门禁 → 五维 → 归因 → 权重建议）。 */
export async function buildScorecard(
  deps: ScorecardDataSource,
  config: ScorecardConfig,
  input: {
    workspaceId: string
    capabilityId: string
    implementationId: string
    from: CapabilityLifecycle
    to: CapabilityLifecycle
  },
): Promise<ScorecardResult> {
  const evaluatedAt = new Date().toISOString()

  const [status, incidents, epochs] = await Promise.all([
    deps.getRuntimeStatus(input.implementationId),
    deps.getSafetyIncidents(input.implementationId),
    deps.getHistoricalEpochs(input.capabilityId),
  ])

  const sampleSize = status?.rollingWindow.sampleSize ?? 0
  const successRate = status?.rollingWindow.successRate ?? 0
  const windowMinutes = status?.rollingWindow.windowMinutes ?? 0

  const gate = evaluatePromotionGate({
    from: input.from,
    to: input.to,
    runtimeStatus: status,
    safetyIncidents: incidents,
    minSampleSize: config.minSampleSize,
    thresholds: config.thresholds,
  })

  const contribution = ablationAttribution(epochs, input.capabilityId)
  const attribution: AttributionResult[] = contribution ? [contribution] : []

  const currentWeights = config.currentWeights ?? { ...DEFAULT_WEIGHTS }
  const weightSuggestion = suggestWeights(attribution, currentWeights)

  return {
    workspaceId: input.workspaceId,
    capabilityId: input.capabilityId,
    implementationId: input.implementationId,
    evaluatedAt,
    sampleSize,
    successRate,
    windowMinutes,
    dimensions: computeDimensions(status, incidents, contribution, config.thresholds),
    gate,
    attribution,
    weightSuggestion,
  }
}

// ============================================================
// EvaluationReport 映射（复用载体，不新建表）
// ============================================================

/** 五维结果 → EvaluationReport（reportType=capability_scorecard）。 */
export function toEvaluationReport(result: ScorecardResult): EvaluationReport {
  // HarnessMetrics 映射：以滚动窗口样本量/成功率合成（无观测时全 0）
  const success = Math.round(result.sampleSize * result.successRate)
  const metrics = {
    total: result.sampleSize,
    errors: result.sampleSize - success,
    success,
    errorRate: result.sampleSize > 0 ? 1 - result.successRate : 0,
    successRate: result.sampleSize > 0 ? result.successRate : 0,
    windowHours: Math.max(1, Math.round(result.windowMinutes / 60)),
  }

  const measured = result.dimensions.filter((d) => d.status === "measured")
  const insufficient = result.dimensions.filter((d) => d.status === "insufficient_data")

  const confidence = result.gate.insufficientData
    ? "insufficient_data"
    : measured.length === result.dimensions.length
      ? "high"
      : insufficient.length >= 3
        ? "low"
        : "medium"

  return {
    reportId: `SCR-${result.implementationId}-${Date.now()}`,
    workspaceId: result.workspaceId,
    triggeredBy: "manual",
    evaluatedAt: result.evaluatedAt,
    evaluationWindowHours: metrics.windowHours,
    metrics,
    trigger: {
      triggered: !result.gate.eligible,
      reason: result.gate.eligible
        ? "晋升门禁通过"
        : result.gate.insufficientData
          ? "样本量不足，无法判定晋升"
          : `门禁未通过：${result.gate.blockedReasons.join("; ")}`,
    },
    analysis: {
      provider: null,
      model: null,
      sampleSize: result.sampleSize,
      confidence,
      dimensions: result.dimensions,
    },
    proposal: null,
    reportMd: buildScorecardMd(result),
    logSample: [],
    status: result.gate.eligible
      ? "passed"
      : result.gate.insufficientData
        ? "needs-review"
        : "blocked",
    reportType: "capability_scorecard",
    version: "1.0.0",
  }
}

/** 五维结果 → 人类可读 Markdown（业务语言，无内部 ID 主标识）。 */
export function buildScorecardMd(result: ScorecardResult): string {
  const lines = [
    `# 能力五维 Scorecard`,
    ``,
    `能力：${result.capabilityId}`,
    `样本量：${result.sampleSize}`,
    `门禁判定：${result.gate.eligible ? "通过" : result.gate.insufficientData ? "样本不足，暂缓判定" : "未通过"}`,
    ``,
    `| 维度 | 状态 | 数值 |`,
    `|---|---|---|`,
  ]
  const label: Record<string, string> = {
    quality: "质量",
    safety: "安全",
    efficiency: "效率",
    routing: "路由",
    contribution: "贡献",
  }
  for (const d of result.dimensions) {
    const statusLabel =
      d.status === "measured" ? "实测" : d.status === "insufficient_data" ? "数据不足" : "估计"
    const value = d.value === null ? "—" : d.value.toFixed(2)
    lines.push(`| ${label[d.dimension]} | ${statusLabel} | ${value} |`)
  }
  if (result.gate.blockedReasons.length > 0) {
    lines.push(``, `未通过原因：${result.gate.blockedReasons.join("；")}`)
  }
  return lines.join("\n")
}
