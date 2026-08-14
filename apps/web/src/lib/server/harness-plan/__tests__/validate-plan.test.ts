import { describe, it, expect } from "vitest"
import { validatePlan } from "../validate-plan"
import { compilePlan } from "../compiler"

function cap(overrides: Record<string, unknown> = {}) {
  return {
    capabilityId: "trade.quote.generate",
    implementationId: "pack.foreign-trade.quote.generate.v1",
    implementationVersion: "1.0.0",
    entryRef: "x",
    outputSchemaRef: "s",
    mode: "top-1" as const,
    riskCeiling: "L2" as const,
    sideEffect: "proposal" as const,
    approvalRequired: false,
    packId: "foreign-trade",
    ...overrides,
  }
}

const baseInput = {
  taskId: "task-1",
  workspaceId: "ws-1",
  policySnapshotVersion: "snap-1",
  packVersions: { "foreign-trade": "1.0.0" },
  selections: [cap()],
}

describe("validate-plan（N3-3）", () => {
  it("合法计划 → ok", () => {
    const { plan } = compilePlan(baseInput)
    const result = validatePlan({ plan })
    expect(result.ok).toBe(true)
  })

  it("版本闭包：CAPABILITY 缺冻结 → VERSION_NOT_FROZEN", () => {
    const { plan } = compilePlan(baseInput)
    const tampered = { ...plan, frozenVersions: { ...plan.frozenVersions, capabilityVersions: {} } }
    const result = validatePlan({ plan: tampered })
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.code === "VERSION_NOT_FROZEN")).toBe(true)
  })

  it("版本闭包：版本不一致 → VERSION_MISMATCH", () => {
    const { plan } = compilePlan(baseInput)
    const tampered = {
      ...plan,
      frozenVersions: { ...plan.frozenVersions, capabilityVersions: { "pack.foreign-trade.quote.generate.v1": "9.9.9" } },
    }
    const result = validatePlan({ plan: tampered })
    expect(result.errors.some((e) => e.code === "VERSION_MISMATCH")).toBe(true)
  })

  it("依赖完整性：dependsOn 指向不存在节点 → DEPENDENCY_MISSING", () => {
    const { plan } = compilePlan(baseInput)
    const tampered = { ...plan, nodes: plan.nodes.map((n) => ({ ...n, dependsOn: ["ghost"] })) }
    const result = validatePlan({ plan: tampered })
    expect(result.errors.some((e) => e.code === "DEPENDENCY_MISSING")).toBe(true)
  })

  it("循环依赖拒绝 → CYCLE_DEPENDENCY", () => {
    const { plan } = compilePlan(baseInput)
    const a = plan.nodes[0]
    const b = { ...a, nodeId: "cap-b" }
    const nodes = [
      { ...a, dependsOn: ["cap-b"] },
      { ...b, dependsOn: [a.nodeId] },
    ]
    const result = validatePlan({ plan: { ...plan, nodes } })
    expect(result.errors.some((e) => e.code === "CYCLE_DEPENDENCY")).toBe(true)
  })

  it("权限闭包：scope 外节点 → SCOPE_NODE_MISSING", () => {
    const { plan } = compilePlan(baseInput)
    const scope = { allowedNodeIds: [], allowedToolScopes: [], maxCostUsd: 10, maxExternalActions: 3 }
    const result = validatePlan({ plan, scope })
    expect(result.errors.some((e) => e.code === "SCOPE_NODE_MISSING")).toBe(true)
  })

  it("权限闭包：scope 覆盖全部节点 → ok", () => {
    const { plan } = compilePlan(baseInput)
    const scope = {
      allowedNodeIds: plan.nodes.map((n) => n.nodeId),
      allowedToolScopes: [],
      maxCostUsd: 10,
      maxExternalActions: 3,
    }
    const result = validatePlan({ plan, scope })
    expect(result.ok).toBe(true)
  })

  it("预算闭包：成本超预算 → BUDGET_COST_EXCEEDED", () => {
    const { plan } = compilePlan(baseInput)
    const scope = {
      allowedNodeIds: plan.nodes.map((n) => n.nodeId),
      allowedToolScopes: [],
      maxCostUsd: 1,
      maxExternalActions: 3,
    }
    const nodeCosts = Object.fromEntries(plan.nodes.map((n) => [n.nodeId, 5]))
    const result = validatePlan({ plan, scope, nodeCosts })
    expect(result.errors.some((e) => e.code === "BUDGET_COST_EXCEEDED")).toBe(true)
  })

  it("F6：cross-check 计划冻结双实现版本 → validatePlan 通过", () => {
    const crossCap = {
      capabilityId: "trade.quote.generate",
      implementationId: "pack.foreign-trade.quote.generate.v1",
      implementationVersion: "1.0.0",
      entryRef: "x",
      outputSchemaRef: "s",
      mode: "top-2-cross-check" as const,
      riskCeiling: "L2" as const,
      sideEffect: "proposal" as const,
      approvalRequired: false,
      packId: "foreign-trade",
    }
    const { plan } = compilePlan({ ...baseInput, selections: [crossCap] })
    const result = validatePlan({ plan })
    expect(result.ok).toBe(true)
  })
})
