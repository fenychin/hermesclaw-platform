import { describe, it, expect } from "vitest"
import { compilePlan, isHighRiskCapability, type ResolvedCapability } from "../compiler"

function cap(overrides: Partial<ResolvedCapability> = {}): ResolvedCapability {
  return {
    capabilityId: "trade.quote.generate",
    implementationId: "pack.foreign-trade.quote.generate.v1",
    implementationVersion: "1.0.0",
    entryRef: "industry-packs/foreign-trade/skills/generate-quotation.yaml",
    outputSchemaRef: "schema://foreign-trade/QuoteDraft@1",
    mode: "top-1",
    riskCeiling: "L2",
    sideEffect: "proposal",
    approvalRequired: false,
    packId: "foreign-trade",
    ...overrides,
  }
}

const input = (selections: ResolvedCapability[]) => ({
  taskId: "task-1",
  workspaceId: "ws-1",
  policySnapshotVersion: "snap-1",
  packVersions: { "foreign-trade": "1.0.0" },
  selections,
})

describe("compiler（N3-3）", () => {
  it("top-1 → 单 CAPABILITY 节点", () => {
    const { plan } = compilePlan(input([cap()]))
    expect(plan.nodes).toHaveLength(1)
    expect(plan.nodes[0].type).toBe("CAPABILITY")
    expect(plan.approvalGateRequired).toBe(false)
  })

  it("top-2-cross-check → 双 CAPABILITY + 1 VALIDATOR", () => {
    const { plan } = compilePlan(input([cap({ mode: "top-2-cross-check" })]))
    const types = plan.nodes.map((n) => n.type)
    expect(types.filter((t) => t === "CAPABILITY")).toHaveLength(2)
    expect(types.filter((t) => t === "VALIDATOR")).toHaveLength(1)
    const validator = plan.nodes.find((n) => n.type === "VALIDATOR")!
    expect(validator.convergenceTypes).toContain("conflict")
  })

  it("minimal-dag → 单 CAPABILITY 节点（DAG 编译推迟 N4）", () => {
    const { plan } = compilePlan(input([cap({ mode: "minimal-dag" })]))
    expect(plan.nodes).toHaveLength(1)
  })

  it("高风险（external-write）→ 前置 APPROVAL_GATE", () => {
    const { plan } = compilePlan(input([cap({ sideEffect: "external-write" })]))
    expect(plan.nodes.some((n) => n.type === "APPROVAL_GATE")).toBe(true)
    expect(plan.approvalGateRequired).toBe(true)
    const capNode = plan.nodes.find((n) => n.type === "CAPABILITY")!
    const gateNode = plan.nodes.find((n) => n.type === "APPROVAL_GATE")!
    expect(capNode.dependsOn).toContain(gateNode.nodeId)
  })

  it("低风险（none/proposal L2）→ 无 APPROVAL_GATE", () => {
    const { plan } = compilePlan(input([cap()]))
    expect(plan.nodes.some((n) => n.type === "APPROVAL_GATE")).toBe(false)
  })

  it("多能力链式依赖（前一个的末节点 → 后一个的首节点）", () => {
    const { plan } = compilePlan(
      input([cap({ capabilityId: "a.b.c" }), cap({ capabilityId: "d.e.f", implementationId: "d.e.f.v1" })]),
    )
    expect(plan.nodes).toHaveLength(2)
    expect(plan.nodes[1].dependsOn).toContain(plan.nodes[0].nodeId)
  })

  it("版本冻结完整（frozenVersions.capabilityVersions 覆盖所有实现）", () => {
    const { plan } = compilePlan(input([cap()]))
    expect(plan.frozenVersions.capabilityVersions["pack.foreign-trade.quote.generate.v1"]).toBe("1.0.0")
    expect(plan.frozenVersions.packVersions["foreign-trade"]).toBe("1.0.0")
  })

  it("planHash 确定性（同输入同哈希）", () => {
    const a = compilePlan(input([cap()]))
    const b = compilePlan(input([cap()]))
    expect(a.plan.planHash).toBe(b.plan.planHash)
  })

  it("空选择 → 最小性剔除记录", () => {
    const empty = { ...cap(), implementationId: "", implementationVersion: "" }
    const { removedNodes, plan } = compilePlan(input([empty]))
    expect(removedNodes).toHaveLength(1)
    expect(removedNodes[0].reason).toBe("EMPTY_SELECTION")
    expect(plan.nodes).toHaveLength(0)
  })

  it("isHighRiskCapability 判定", () => {
    expect(isHighRiskCapability(cap())).toBe(false)
    expect(isHighRiskCapability(cap({ sideEffect: "irreversible" }))).toBe(true)
    expect(isHighRiskCapability(cap({ riskCeiling: "L4" }))).toBe(true)
    expect(isHighRiskCapability(cap({ approvalRequired: true }))).toBe(true)
  })

  it("F2：高风险 top-2-cross-check 也生成 APPROVAL_GATE（不绕过审批）", () => {
    const { plan } = compilePlan(input([cap({ mode: "top-2-cross-check", sideEffect: "external-write" })]))
    expect(plan.nodes.some((n) => n.type === "APPROVAL_GATE")).toBe(true)
    expect(plan.approvalGateRequired).toBe(true)
  })
})
