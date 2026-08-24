/**
 * RuntimeStatus 观测回填（N4 follow-up：接 LLM 执行后，把真实 cost/latency/success
 * 回填到 OrrixCapabilityRuntimeStatus，供 N2 评分因子从 estimated 切换为实测）。
 *
 * buildRuntimeStatus 是纯函数（构造 CapabilityRuntimeStatusV1 payload）；
 * 实际的 DB 写经 DI（writeStatus）注入。
 */
import type { CapabilityRuntimeStatusV1 } from "@orrix/agent-os/event-contracts"

export interface RuntimeObservation {
  success: boolean
  durationMs: number
  costUsd: number
}

/** 由单次观测构造 RuntimeStatus（滚动窗口退化为单样本；N5 聚合时用真实窗口）。 */
export function buildRuntimeStatus(
  implementationId: string,
  observation: RuntimeObservation,
  observedAt = new Date().toISOString(),
): CapabilityRuntimeStatusV1 {
  return {
    implementationId,
    observedAt,
    availability: observation.success ? "healthy" : "degraded",
    activeInstances: 1,
    rollingWindow: {
      windowMinutes: 1,
      sampleSize: 1,
      successRate: observation.success ? 1 : 0,
      schemaPassRate: observation.success ? 1 : 0,
      evidenceCoverage: 1,
      policyViolationRate: 0,
      p50LatencyMs: observation.durationMs,
      p95LatencyMs: observation.durationMs,
      avgCostUsd: observation.costUsd,
      humanOverrideRate: 0,
    },
    circuitBreaker: { state: "closed", openedAt: null, reason: null },
  }
}

export interface RuntimeStatusDeps {
  writeStatus: (status: CapabilityRuntimeStatusV1, workspaceId: string | null) => Promise<void>
}

/** 回填一条 RuntimeStatus 观测（编排层，DB 写经 DI 注入）。 */
export async function backfillRuntimeStatus(
  implementationId: string,
  workspaceId: string | null,
  observation: RuntimeObservation,
  deps: RuntimeStatusDeps,
): Promise<CapabilityRuntimeStatusV1> {
  const status = buildRuntimeStatus(implementationId, observation)
  await deps.writeStatus(status, workspaceId)
  return status
}
