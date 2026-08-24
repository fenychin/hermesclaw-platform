import { describe, it, expect, vi } from "vitest"
import { executePlan, topologicalSort } from "../executor"
import { computePlanHash, HARNESS_PLAN_VERSION, type HarnessPlanV1, type HarnessAuthorizationV1 } from "@orrix/agent-os/event-contracts"
import type { ActionReceipt } from "@orrix/agent-os/event-contracts"

function buildPlan(nodes: HarnessPlanV1["nodes"]): HarnessPlanV1 {
  const capabilityVersions: Record<string, string> = {}
  for (const n of nodes) {
    if (n.type === "CAPABILITY") capabilityVersions[n.implementationId] = n.implementationVersion
  }
  const base = {
    version: HARNESS_PLAN_VERSION,
    planId: "plan-1",
    taskId: "task-1",
    workspaceId: "ws-1",
    policySnapshotVersion: "snap-1",
    frozenVersions: { capabilityVersions, packVersions: {}, promptVersions: {}, schemaVersions: {} },
    nodes,
    budget: { maxCostUsd: 10, maxExternalActions: 3 },
    risk: "medium" as const,
    approvalGateRequired: true,
    planHash: "",
  }
  return { ...base, planHash: computePlanHash(base) }
}

function authz(plan: HarnessPlanV1): HarnessAuthorizationV1 {
  return {
    authorizationId: "auth-1",
    planId: plan.planId,
    planHash: plan.planHash,
    scope: {
      allowedNodeIds: plan.nodes.map((n) => n.nodeId),
      allowedToolScopes: [],
      maxCostUsd: 10,
      maxExternalActions: 3,
    },
    expiresAt: "2026-08-15T00:00:00.000Z",
    approvalRef: "acp-1",
    issuanceMode: "human-approval",
  }
}

const receipt = (): ActionReceipt => ({
  receiptId: "rcpt-1",
  taskId: "task-1",
  workflowRunId: "wfr-1",
  connectorId: "conn-1",
  idempotencyKey: "idem-1",
  outcome: "success",
  executedAt: "2026-08-14T00:00:00.000Z",
  response: {},
  version: "1.0.0",
})

function deps(overrides = {}) {
  return {
    executionId: "exec-1",
    executeCapability: vi.fn().mockResolvedValue({ nodeId: "n-cap", status: "success", output: { draft: "x" }, evidenceRefs: [], metrics: {}, failureReason: null }),
    executeAction: vi.fn().mockResolvedValue({ receipt: receipt() }),
    checkApproval: vi.fn().mockResolvedValue({ approved: true }),
    writeAudit: vi.fn().mockResolvedValue(undefined),
    now: () => new Date("2026-08-14T00:00:00.000Z"),
    ...overrides,
  }
}

describe("executor（N3-4）", () => {
  it("拓扑序：依赖先于被依赖节点", () => {
    const nodes: HarnessPlanV1["nodes"] = [
      { type: "CAPABILITY", nodeId: "a", capabilityId: "x", implementationId: "x.v1", implementationVersion: "1.0.0", inputRef: "r", outputSchemaRef: "s", dependsOn: [] },
      { type: "VALIDATOR", nodeId: "b", convergenceTypes: ["schema"], dependsOn: ["a"] },
    ]
    expect(topologicalSort(nodes).map((n) => n.nodeId)).toEqual(["a", "b"])
  })

  it("golden path：CAPABILITY + ACTION（有效回执）→ completed", async () => {
    const plan = buildPlan([
      { type: "CAPABILITY", nodeId: "n-cap", capabilityId: "x", implementationId: "x.v1", implementationVersion: "1.0.0", inputRef: "r", outputSchemaRef: "s", dependsOn: [] },
      { type: "ACTION", nodeId: "n-act", executionProposalId: "prop-1", isExternalAction: true, isIrreversible: false, compensationStrategy: "manual", dependsOn: ["n-cap"] },
    ])
    const d = deps()
    const result = await executePlan(plan, authz(plan), d)
    expect(result.completed).toBe(true)
    expect(result.nodeResults).toHaveLength(2)
    expect(d.writeAudit).toHaveBeenCalled()
  })

  it("ACTION 无回执 → 节点 failed + RECEIPT_MISSING 审计", async () => {
    const plan = buildPlan([
      { type: "ACTION", nodeId: "n-act", executionProposalId: "prop-1", isExternalAction: true, isIrreversible: false, compensationStrategy: "manual", dependsOn: [] },
    ])
    const d = deps({ executeAction: vi.fn().mockResolvedValue({ receipt: null }) })
    const result = await executePlan(plan, authz(plan), d)
    expect(result.completed).toBe(false)
    expect(result.nodeResults[0].failureReason).toContain("RECEIPT_MISSING")
    expect(d.writeAudit).toHaveBeenCalledWith("harness.execution.receipt_missing", expect.anything())
  })

  it("APPROVAL_GATE 拒绝 → 节点 blocked", async () => {
    const plan = buildPlan([
      { type: "APPROVAL_GATE", nodeId: "n-gate", requiredRiskLevel: "high", approvalCheckpointId: null, dependsOn: [] },
    ])
    const d = deps({ checkApproval: vi.fn().mockResolvedValue({ approved: false, reason: "REJECTED" }) })
    const result = await executePlan(plan, authz(plan), d)
    expect(result.completed).toBe(false)
    expect(result.nodeResults[0].status).toBe("blocked")
  })

  it("F1：gate 拒绝 → 下游节点 skipped（fail-fast，不执行）", async () => {
    const plan = buildPlan([
      { type: "APPROVAL_GATE", nodeId: "n-gate", requiredRiskLevel: "high", approvalCheckpointId: null, dependsOn: [] },
      { type: "CAPABILITY", nodeId: "n-cap", capabilityId: "x", implementationId: "x.v1", implementationVersion: "1.0.0", inputRef: "r", outputSchemaRef: "s", dependsOn: ["n-gate"] },
    ])
    const d = deps({ checkApproval: vi.fn().mockResolvedValue({ approved: false, reason: "REJECTED" }) })
    const result = await executePlan(plan, authz(plan), d)
    expect(result.completed).toBe(false)
    const capResult = result.nodeResults.find((r) => r.nodeId === "n-cap")!
    expect(capResult.status).toBe("skipped")
    expect(d.executeCapability).not.toHaveBeenCalled()
  })

  it("授权失效 → 计划拒绝 + 零节点执行", async () => {
    const plan = buildPlan([
      { type: "CAPABILITY", nodeId: "n-cap", capabilityId: "x", implementationId: "x.v1", implementationVersion: "1.0.0", inputRef: "r", outputSchemaRef: "s", dependsOn: [] },
    ])
    const d = deps()
    const expiredAuthz = { ...authz(plan), planHash: "evil" }
    const result = await executePlan(plan, expiredAuthz, d)
    expect(result.completed).toBe(false)
    expect(result.nodeResults).toHaveLength(0)
    expect(d.executeCapability).not.toHaveBeenCalled()
  })
})
