/**
 * M9 FallbackProviderRouter 单元测试
 *
 * 覆盖任务清单要求：
 * - 三类事件分类清晰
 * - 自动切换与审批场景分支
 * - 资源边界场景接入审批链路（C 类）
 *
 * @module hermes-runtime-pool
 */

import { describe, it, expect } from "vitest"
import {
  routeFallback,
  buildIncidentFromFallback,
  buildApprovalPayloadFromFallback,
  IncidentClassification,
  FallbackStrategy,
  type FallbackRouterInput,
  type ProviderCandidate,
} from "../fallback-provider-router"

const baseInput: FallbackRouterInput = {
  primaryProviderId: "primary",
  candidates: [],
  severity: "high",
  consecutiveFallbackFailures: 0,
  workspaceId: "ws-test",
  runtimeId: "rt-test",
  leaseId: "lease-test",
}

describe("FallbackProviderRouter — 三类事件分类", () => {
  it("A 类：同 workspace 低成本候选 → switch_provider 自动可恢复", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-backup", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    expect(out.classification).toBe(IncidentClassification.AUTO_RECOVERABLE)
    expect(out.strategy).toBe(FallbackStrategy.SWITCH_PROVIDER)
    expect(out.providerId).toBe("p-backup")
    expect(out.requiresApproval).toBe(false)
    expect(out.alarmChannel).toBe("webhook") // high severity → webhook
  })

  it("B 类：所有候选不可用 → escalate 人工介入", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: false },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    expect(out.classification).toBe(IncidentClassification.HUMAN_INTERVENTION_REQUIRED)
    expect(out.strategy).toBe(FallbackStrategy.ESCALATE)
    expect(out.providerId).toBeUndefined()
    expect(out.requiresApproval).toBe(false) // 升级不自动走审批
  })

  it("B 类：连续 3 次失败 → escalate", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates, consecutiveFallbackFailures: 3 })
    expect(out.classification).toBe(IncidentClassification.HUMAN_INTERVENTION_REQUIRED)
    expect(out.strategy).toBe(FallbackStrategy.ESCALATE)
  })

  it("C 类：跨 workspace 候选 → resource_boundary + requiresApproval=true", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-other-ws", costMultiplier: 1.0, sameWorkspace: false, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    expect(out.classification).toBe(IncidentClassification.RESOURCE_BOUNDARY)
    expect(out.providerId).toBe("p-other-ws")
    expect(out.requiresApproval).toBe(true)
  })

  it("C 类：高成本候选（costMultiplier > 1.5）→ resource_boundary + requiresApproval=true", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-expensive", costMultiplier: 2.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    expect(out.classification).toBe(IncidentClassification.RESOURCE_BOUNDARY)
    expect(out.requiresApproval).toBe(true)
  })

  it("报警通道：critical severity → webhook", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates, severity: "critical" })
    expect(out.alarmChannel).toBe("webhook")
  })

  it("报警通道：medium severity → none", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates, severity: "medium" })
    expect(out.alarmChannel).toBe("none")
  })
})

describe("buildIncidentFromFallback", () => {
  it("C 类场景生成 type='resource_boundary' 的 incident 输入", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-other-ws", costMultiplier: 1.0, sameWorkspace: false, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    const inc = buildIncidentFromFallback({ ...baseInput, candidates }, out)
    expect(inc.type).toBe("resource_boundary")
    expect(inc.workspaceId).toBe("ws-test")
    expect(inc.runtimeId).toBe("rt-test")
    expect(inc.relatedLeaseId).toBe("lease-test")
  })

  it("A 类场景生成 type='heartbeat_timeout'", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    const inc = buildIncidentFromFallback({ ...baseInput, candidates }, out)
    expect(inc.type).toBe("heartbeat_timeout")
  })
})

describe("buildApprovalPayloadFromFallback", () => {
  it("C 类跨 workspace → CROSS_TENANT_ISOLATION_EXCEPTION 审批 payload", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-other-ws", costMultiplier: 1.0, sameWorkspace: false, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    const payload = buildApprovalPayloadFromFallback(out, { ...baseInput, candidates })
    expect(payload).not.toBeNull()
    expect(payload!.operationType).toBe("runtime.cross_tenant_isolation_exception")
    expect(payload!.payload.targetProviderId).toBe("p-other-ws")
  })

  it("C 类高成本 → GLOBAL_QUOTA_INCREASE 审批 payload", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p-expensive", costMultiplier: 2.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    const payload = buildApprovalPayloadFromFallback(out, { ...baseInput, candidates })
    expect(payload).not.toBeNull()
    expect(payload!.operationType).toBe("runtime.global_quota_increase")
  })

  it("A 类（非资源边界）→ 返回 null", () => {
    const candidates: ProviderCandidate[] = [
      { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
    ]
    const out = routeFallback({ ...baseInput, candidates })
    const payload = buildApprovalPayloadFromFallback(out, { ...baseInput, candidates })
    expect(payload).toBeNull()
  })
})