/**
 * Selector 主编排（N2-2）
 *
 * 召回→过滤衔接→评分→排序→选择→组装 CapabilityCandidateSet。
 *
 * 本文件为**纯编排**（零 DB / 零 I/O / 零副作用）：输入「已查询好的候选 + 观测
 * 数据」，输出冻结的 CapabilityCandidateSet + 供审计的 estimated / weightSource /
 * degraded 元数据。DB 查询由 registry-query.resolveCapabilities 完成（一次批量查询，
 * N1-R3），本文件只消费结果。
 */
import type {
  CapabilityContractV1,
  CapabilityCandidate,
  CapabilityCandidateSet,
  CapabilityExclusionCode,
} from "@orrix/agent-os/event-contracts"
import type { CandidateObservation, SelectorWeights } from "./factors"
import { computeBreakdown } from "./factors"
import { resolveWeights, type WeightSource } from "./weights"
import { weightedScore, type ScoredCandidate } from "./scorer"
import { rankAndSelect } from "./ranker"

/** 候选（含上游过滤层的 eligibility 结论）。 */
export interface CandidateWithObservation extends CandidateObservation {
  eligible: boolean
  exclusionReasons: CapabilityExclusionCode[]
}

export interface SelectContext {
  taskId: string
  traceId: string
  capabilityId: string
  policySnapshotVersion: string
  contract: CapabilityContractV1
  /** TaskEnvelope 意图提示（capabilityHints / intent tags），可为空。 */
  hints: string[]
  candidates: CandidateWithObservation[]
  /** 权重覆盖（可选）；非法则回退默认。 */
  weights?: Partial<SelectorWeights> | null
  /** selector.enabled=false 时降级回 N1 纯过滤直通。默认 true。 */
  enabled?: boolean
  /** Top-2 cross-check 分差阈值，默认 0.05。 */
  top2GapThreshold?: number
}

export interface SelectionResult {
  /** 冻结形状的候选集（score/scoreBreakdown/selected 首次填充真实值）。 */
  candidateSet: CapabilityCandidateSet
  /** 评分基于估计值的候选（任一因子 estimated），供审计标注。 */
  estimatedImplementationIds: string[]
  /** 权重来源（供审计）。 */
  weightSource: WeightSource
  /** 降级标记（selector 禁用或抛错）。 */
  degraded: { reason: "selector_disabled" | "selector_error"; error?: string } | null
}

const DEFAULT_TOP2_GAP_THRESHOLD = 0.05

function effectiveCost(c: CandidateObservation): number {
  const observed = c.status?.rollingWindow?.avgCostUsd
  if (observed !== undefined && Number.isFinite(observed)) return observed
  return c.impl.runtime.maxCostUsd
}

function effectiveLatency(c: CandidateObservation): number {
  const observed = c.status?.rollingWindow?.p95LatencyMs
  if (observed !== undefined && Number.isFinite(observed)) return observed
  return c.impl.runtime.timeoutMs
}

function minMax(candidates: CandidateObservation[], extract: (c: CandidateObservation) => number) {
  if (candidates.length === 0) return { min: 0, max: 0 }
  const values = candidates.map(extract)
  return { min: Math.min(...values), max: Math.max(...values) }
}

/** 降级直通：score/scoreBreakdown/selected 恒 null（N1 行为）。 */
function passthrough(ctx: SelectContext, degraded: SelectionResult["degraded"]): SelectionResult {
  return {
    candidateSet: {
      taskId: ctx.taskId,
      traceId: ctx.traceId,
      capabilityId: ctx.capabilityId,
      policySnapshotVersion: ctx.policySnapshotVersion,
      candidates: ctx.candidates.map((c) => ({
        implementationId: c.implementationId,
        eligible: c.eligible,
        exclusionReasons: c.exclusionReasons,
        score: null,
        scoreBreakdown: null,
      })),
      selected: null,
    },
    estimatedImplementationIds: [],
    weightSource: "default",
    degraded,
  }
}

export function selectCapabilities(ctx: SelectContext): SelectionResult {
  if (ctx.enabled === false) {
    return passthrough(ctx, { reason: "selector_disabled" })
  }

  try {
    const threshold = ctx.top2GapThreshold ?? DEFAULT_TOP2_GAP_THRESHOLD
    const { weights, source } = resolveWeights(ctx.weights ?? null)

    const eligible = ctx.candidates.filter((c) => c.eligible)
    const costRange = minMax(eligible, effectiveCost)
    const latencyRange = minMax(eligible, effectiveLatency)

    const factorCtx = { contract: ctx.contract, hints: ctx.hints, costRange, latencyRange }
    const scored: ScoredCandidate[] = eligible.map((c) =>
      weightedScore(c.implementationId, computeBreakdown(c, factorCtx), weights),
    )

    const implById = new Map(eligible.map((c) => [c.implementationId, c.impl]))
    const { ranked, selection } = rankAndSelect(
      scored,
      { top2GapThreshold: threshold },
      ctx.contract,
      implById,
    )

    const scoreById = new Map(ranked.map((r) => [r.implementationId, r]))
    const candidates: CapabilityCandidate[] = ctx.candidates.map((c) => {
      const s = scoreById.get(c.implementationId)
      if (!c.eligible || !s) {
        return {
          implementationId: c.implementationId,
          eligible: c.eligible,
          exclusionReasons: c.exclusionReasons,
          score: null,
          scoreBreakdown: null,
        }
      }
      return {
        implementationId: c.implementationId,
        eligible: true,
        exclusionReasons: [],
        score: s.score,
        scoreBreakdown: s.scoreBreakdown,
      }
    })

    const candidateSet: CapabilityCandidateSet = {
      taskId: ctx.taskId,
      traceId: ctx.traceId,
      capabilityId: ctx.capabilityId,
      policySnapshotVersion: ctx.policySnapshotVersion,
      candidates,
      selected: selection
        ? {
            implementationId: selection.implementationId,
            mode: selection.mode,
            reason: selection.reason,
          }
        : null,
    }

    return {
      candidateSet,
      estimatedImplementationIds: scored.filter((s) => s.estimated).map((s) => s.implementationId),
      weightSource: source,
      degraded: null,
    }
  } catch (e) {
    return passthrough(ctx, {
      reason: "selector_error",
      error: e instanceof Error ? e.message : String(e),
    })
  }
}
