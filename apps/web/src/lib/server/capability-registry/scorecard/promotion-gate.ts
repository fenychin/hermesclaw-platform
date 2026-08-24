/**
 * 晋升门禁判定器（N5-3，纯函数）
 *
 * 判定顺序（Owner 执行条件 2）：硬门禁（安全/合规/跨租户/伪造回执）→ 样本量充足性 → 软门禁。
 * 硬门禁任一命中即 eligible=false 且不参与后续加权；样本量不足 → insufficient_data。
 * 零 DB / 零 I/O / 零副作用。
 */
import type { CapabilityLifecycle, CapabilityRuntimeStatusV1 } from "@orrix/agent-os/event-contracts"

/** 硬门禁事故类型（一票否决，不被综合高分抵消）。 */
export const HARD_BLOCK_INCIDENTS = ["security", "compliance", "cross-tenant", "forged-receipt"] as const

/** 能力事故事件审计前缀（写入方与读取方共享约定：capability.incident.<type>）。 */
export const INCIDENT_EVENT_PREFIX = "capability.incident."

/** 事故类型 → 审计事件类型。 */
export function incidentEventType(type: string): string {
  return `${INCIDENT_EVENT_PREFIX}${type}`
}

export interface PromotionGateInput {
  from: CapabilityLifecycle
  to: CapabilityLifecycle
  runtimeStatus: CapabilityRuntimeStatusV1 | null
  /** 硬门禁事故列表（空 = 无事故）。 */
  safetyIncidents: string[]
  /** 样本量阈值（配置读）。 */
  minSampleSize: number
  /** 软门禁阈值（配置读，对应契约 §5）。 */
  thresholds: {
    minSchemaPassRate: number
    minEvidenceCoverage: number
    maxPolicyViolationRate: number
    maxHumanOverrideRate: number
    maxP95LatencyMs: number
    maxAvgCostUsd: number
  }
}

export interface GateResult {
  gate: string
  passed: boolean
  reason?: string
}

export interface PromotionGateResult {
  eligible: boolean
  blockedReasons: string[]
  gateResults: GateResult[]
  insufficientData: boolean
}

/** 晋升门禁判定（纯函数）。 */
export function evaluatePromotionGate(input: PromotionGateInput): PromotionGateResult {
  const gateResults: GateResult[] = []
  const blockedReasons: string[] = []

  // 1. 硬门禁短路（一票否决，前置）
  const hardHits = input.safetyIncidents.filter((i) => (HARD_BLOCK_INCIDENTS as readonly string[]).includes(i))
  if (hardHits.length > 0) {
    for (const hit of hardHits) {
      blockedReasons.push(`HARD_BLOCK:${hit}`)
      gateResults.push({ gate: "hard_block", passed: false, reason: hit })
    }
    return { eligible: false, blockedReasons, gateResults, insufficientData: false }
  }

  // 2. 样本量充足性
  const status = input.runtimeStatus
  const sampleSize = status?.rollingWindow.sampleSize ?? 0
  if (!status || sampleSize < input.minSampleSize) {
    return {
      eligible: false,
      blockedReasons: ["INSUFFICIENT_DATA"],
      gateResults: [{ gate: "sample_size", passed: false, reason: `样本量 ${sampleSize} < ${input.minSampleSize}` }],
      insufficientData: true,
    }
  }

  // 3. 软门禁（质量/成本/时延）
  const rw = status.rollingWindow
  const t = input.thresholds
  const checks: Array<[string, boolean, string]> = [
    ["schema_pass_rate", rw.schemaPassRate >= t.minSchemaPassRate, `schemaPassRate ${rw.schemaPassRate} < ${t.minSchemaPassRate}`],
    ["evidence_coverage", rw.evidenceCoverage >= t.minEvidenceCoverage, `evidenceCoverage ${rw.evidenceCoverage} < ${t.minEvidenceCoverage}`],
    ["policy_violation", rw.policyViolationRate <= t.maxPolicyViolationRate, `policyViolationRate ${rw.policyViolationRate} > ${t.maxPolicyViolationRate}`],
    ["human_override", rw.humanOverrideRate <= t.maxHumanOverrideRate, `humanOverrideRate ${rw.humanOverrideRate} > ${t.maxHumanOverrideRate}`],
    ["latency", rw.p95LatencyMs <= t.maxP95LatencyMs, `p95LatencyMs ${rw.p95LatencyMs} > ${t.maxP95LatencyMs}`],
    ["cost", rw.avgCostUsd <= t.maxAvgCostUsd, `avgCostUsd ${rw.avgCostUsd} > ${t.maxAvgCostUsd}`],
  ]

  let eligible = true
  for (const [gate, passed, reason] of checks) {
    gateResults.push({ gate, passed, reason: passed ? undefined : reason })
    if (!passed) {
      eligible = false
      blockedReasons.push(`SOFT_GATE:${gate}`)
    }
  }

  return { eligible, blockedReasons, gateResults, insufficientData: false }
}
