import { describe, it, expect, vi } from "vitest"
import { authorizePlan, verifyAuthorization } from "../authorize"
import { compilePlan } from "../compiler"

const input = (approvalGateRequired = false) => ({
  taskId: "task-1",
  workspaceId: "ws-1",
  policySnapshotVersion: "snap-1",
  packVersions: { "foreign-trade": "1.0.0" },
  selections: [
    {
      capabilityId: "trade.quote.generate",
      implementationId: "pack.foreign-trade.quote.generate.v1",
      implementationVersion: "1.0.0",
      entryRef: "x",
      outputSchemaRef: "s",
      mode: "top-1" as const,
      riskCeiling: "L2" as const,
      sideEffect: approvalGateRequired ? ("external-write" as const) : ("proposal" as const),
      approvalRequired: false,
      packId: "foreign-trade",
    },
  ],
})

function deps(overrides = {}) {
  return {
    createApprovalCheckpoint: vi.fn().mockResolvedValue({ checkpointId: "acp-1" }),
    writeAudit: vi.fn().mockResolvedValue(undefined),
    now: () => new Date("2026-08-14T00:00:00.000Z"),
    ...overrides,
  }
}

describe("authorize（N3-3）", () => {
  it("低风险 → auto-policy 自动签发，无审批引用", async () => {
    const { plan } = compilePlan(input(false))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    expect(authz.issuanceMode).toBe("auto-policy")
    expect(authz.approvalRef).toBeNull()
    expect(authz.planHash).toBe(plan.planHash)
  })

  it("高风险 → human-approval 强制审批，含审批引用", async () => {
    const { plan } = compilePlan(input(true))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    expect(authz.issuanceMode).toBe("human-approval")
    expect(authz.approvalRef).toBe("acp-1")
  })

  it("planHash 匹配 + 未过期 + scope 覆盖 → ok", async () => {
    const { plan } = compilePlan(input(false))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    const result = verifyAuthorization(authz, plan, new Date("2026-08-14T00:10:00.000Z"))
    expect(result.ok).toBe(true)
  })

  it("planHash 不匹配 → 拒绝", async () => {
    const { plan } = compilePlan(input(false))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    const tampered = { ...plan, planHash: "evil" }
    expect(verifyAuthorization(authz, tampered, new Date("2026-08-14T00:10:00.000Z")).ok).toBe(false)
  })

  it("过期 → 拒绝", async () => {
    const { plan } = compilePlan(input(false))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    expect(verifyAuthorization(authz, plan, new Date("2026-08-15T00:00:00.000Z")).ok).toBe(false)
  })

  it("scope 外节点 → 拒绝", async () => {
    const { plan } = compilePlan(input(false))
    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, deps())
    const narrowed = { ...authz, scope: { ...authz.scope, allowedNodeIds: [] } }
    expect(verifyAuthorization(narrowed, plan, new Date("2026-08-14T00:10:00.000Z")).ok).toBe(false)
  })

  it("F3：human-approval 缺 approvalRef → 拒绝", () => {
    const { plan } = compilePlan(input(true))
    const authz = {
      authorizationId: "auth-1",
      planId: plan.planId,
      planHash: plan.planHash,
      scope: { allowedNodeIds: plan.nodes.map((n) => n.nodeId), allowedToolScopes: [], maxCostUsd: 10, maxExternalActions: 3 },
      expiresAt: "2026-09-01T00:00:00.000Z",
      approvalRef: null,
      issuanceMode: "human-approval" as const,
    }
    const result = verifyAuthorization(authz, plan, new Date("2026-08-14T00:10:00.000Z"))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe("AUTHZ_APPROVAL_REF_MISSING")
  })
})
