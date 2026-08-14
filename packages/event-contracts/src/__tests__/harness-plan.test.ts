import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  HarnessPlanSchema,
  HarnessAuthorizationSchema,
  HarnessNodeResultSchema,
  HarnessConvergenceResultSchema,
  CapabilityNodeSchema,
  ValidatorNodeSchema,
  ApprovalGateNodeSchema,
  ActionNodeSchema,
  HARNESS_AUDIT_EVENT,
  computePlanHash,
  HARNESS_PLAN_VERSION,
} from "../harness-plan"

function capNode(overrides: Record<string, unknown> = {}) {
  return {
    type: "CAPABILITY",
    nodeId: "n-cap",
    capabilityId: "trade.quote.generate",
    implementationId: "pack.foreign-trade.quote.generate.v1",
    implementationVersion: "1.0.0",
    inputRef: "capsule://inquiry",
    outputSchemaRef: "schema://orrix/trade/QuoteDraft@1",
    dependsOn: [],
    ...overrides,
  }
}

function validNode(overrides: Record<string, unknown> = {}) {
  return {
    type: "VALIDATOR",
    nodeId: "n-val",
    convergenceTypes: ["schema", "evidence"],
    dependsOn: ["n-cap"],
    ...overrides,
  }
}

function gateNode(overrides: Record<string, unknown> = {}) {
  return {
    type: "APPROVAL_GATE",
    nodeId: "n-gate",
    requiredRiskLevel: "high",
    approvalCheckpointId: null,
    dependsOn: ["n-val"],
    ...overrides,
  }
}

function actionNode(overrides: Record<string, unknown> = {}) {
  return {
    type: "ACTION",
    nodeId: "n-act",
    executionProposalId: "prop-1",
    isExternalAction: true,
    isIrreversible: false,
    compensationStrategy: "manual",
    dependsOn: ["n-gate"],
    ...overrides,
  }
}

function validPlan(overrides: Record<string, unknown> = {}) {
  const base = {
    version: HARNESS_PLAN_VERSION,
    planId: "plan-1",
    taskId: "task-1",
    workspaceId: "ws-1",
    policySnapshotVersion: "snap-1",
    frozenVersions: {
      capabilityVersions: { "pack.foreign-trade.quote.generate.v1": "1.0.0" },
      packVersions: { "foreign-trade": "1.0.0" },
      promptVersions: {},
      schemaVersions: { "schema://orrix/trade/QuoteDraft@1": "1" },
    },
    nodes: [capNode(), validNode(), gateNode(), actionNode()],
    budget: { maxCostUsd: 5, maxExternalActions: 1 },
    risk: "high",
    approvalGateRequired: true,
    planHash: "",
    ...overrides,
  }
  return { ...base, planHash: computePlanHash(base) }
}

describe("harness-plan 契约（N3-2）", () => {
  describe("合法样本（≥15）", () => {
    const cases: Array<[string, () => unknown]> = [
      ["完整计划（四类节点）", () => HarnessPlanSchema.parse(validPlan())],
      ["单 CAPABILITY 节点计划", () => HarnessPlanSchema.parse(validPlan({ nodes: [capNode()], risk: "low", approvalGateRequired: false }))],
      ["CAPABILITY 节点", () => CapabilityNodeSchema.parse(capNode())],
      ["VALIDATOR 节点", () => ValidatorNodeSchema.parse(validNode())],
      ["VALIDATOR 四类收敛", () => ValidatorNodeSchema.parse(validNode({ convergenceTypes: ["schema", "evidence", "conflict", "policy"] }))],
      ["APPROVAL_GATE 节点", () => ApprovalGateNodeSchema.parse(gateNode())],
      ["APPROVAL_GATE 已回填审批引用", () => ApprovalGateNodeSchema.parse(gateNode({ approvalCheckpointId: "acp-1" }))],
      ["ACTION 节点", () => ActionNodeSchema.parse(actionNode())],
      ["ACTION 不可逆 + not_applicable 补偿", () => ActionNodeSchema.parse(actionNode({ isIrreversible: true, compensationStrategy: "not_applicable" }))],
      ["空冻结块", () => HarnessPlanSchema.parse(validPlan({ frozenVersions: { capabilityVersions: {}, packVersions: {}, promptVersions: {}, schemaVersions: {} } }))],
      ["双 CAPABILITY 节点", () => HarnessPlanSchema.parse(validPlan({ nodes: [capNode(), capNode({ nodeId: "n-cap2", implementationId: "x.y.z.v1" })], approvalGateRequired: false }))],
      ["授权 auto-policy", () => HarnessAuthorizationSchema.parse({ authorizationId: "auth-1", planId: "plan-1", planHash: "abc", scope: { allowedNodeIds: ["n-cap"], allowedToolScopes: [], maxCostUsd: 5, maxExternalActions: 0 }, expiresAt: "2026-09-01T00:00:00.000Z", approvalRef: null, issuanceMode: "auto-policy" })],
      ["授权 human-approval", () => HarnessAuthorizationSchema.parse({ authorizationId: "auth-2", planId: "plan-1", planHash: "abc", scope: { allowedNodeIds: ["n-act"], allowedToolScopes: ["send"], maxCostUsd: 5, maxExternalActions: 1 }, expiresAt: "2026-09-01T00:00:00.000Z", approvalRef: "acp-1", issuanceMode: "human-approval" })],
      ["节点结果 success", () => HarnessNodeResultSchema.parse({ nodeId: "n-cap", status: "success", output: { draft: {} }, evidenceRefs: ["ev-1"], metrics: { durationMs: 10 }, failureReason: null })],
      ["节点结果 failed", () => HarnessNodeResultSchema.parse({ nodeId: "n-cap", status: "failed", output: {}, evidenceRefs: [], metrics: {}, failureReason: "SKILL_MISSING" })],
      ["收敛结果 complete", () => HarnessConvergenceResultSchema.parse({ schema: "pass", evidence: "pass", conflict: "pass", policy: "pass", conflicts: [], disposition: "complete" })],
      ["收敛结果 blocked（冲突清单）", () => HarnessConvergenceResultSchema.parse({ schema: "fail", evidence: "pass", conflict: "fail", policy: "pass", conflicts: [{ nodeId: "n1", field: "price", values: [1, 2] }], disposition: "blocked" })],
    ]
    it.each(cases)("%s", (_name, build) => {
      expect(() => build()).not.toThrow()
    })
  })

  describe("非法样本（≥15）", () => {
    const cases: Array<[string, () => unknown]> = [
      ["空节点数组", () => HarnessPlanSchema.parse(validPlan({ nodes: [] }))],
      ["缺 planHash", () => HarnessPlanSchema.parse({ ...validPlan(), planHash: undefined })],
      ["缺 frozenVersions", () => HarnessPlanSchema.parse({ ...validPlan(), frozenVersions: undefined })],
      ["版本字面量错误", () => HarnessPlanSchema.parse({ ...validPlan(), version: "2.0.0" })],
      ["节点缺 nodeId", () => HarnessPlanSchema.parse(validPlan({ nodes: [{ type: "CAPABILITY", capabilityId: "x", implementationId: "y", implementationVersion: "1.0.0", inputRef: "r", outputSchemaRef: "s", dependsOn: [] }] }))],
      ["非法节点类型", () => HarnessPlanSchema.parse(validPlan({ nodes: [{ type: "WAIT", nodeId: "n-w", dependsOn: [] }] }))],
      ["CAPABILITY 缺 implementationId", () => CapabilityNodeSchema.parse(capNode({ implementationId: undefined }))],
      ["VALIDATOR 空 convergenceTypes", () => ValidatorNodeSchema.parse(validNode({ convergenceTypes: [] }))],
      ["VALIDATOR 非法收敛类型", () => ValidatorNodeSchema.parse(validNode({ convergenceTypes: ["magic"] }))],
      ["ACTION 缺 executionProposalId", () => ActionNodeSchema.parse(actionNode({ executionProposalId: undefined }))],
      ["ACTION 不可逆且空补偿", () => ActionNodeSchema.parse(actionNode({ isIrreversible: true, compensationStrategy: "" }))],
      ["APPROVAL_GATE 非法 riskLevel", () => ApprovalGateNodeSchema.parse(gateNode({ requiredRiskLevel: "extreme" }))],
      ["授权缺 scope", () => HarnessAuthorizationSchema.parse({ authorizationId: "a", planId: "p", planHash: "h", expiresAt: "2026-09-01T00:00:00.000Z", approvalRef: null, issuanceMode: "auto-policy" })],
      ["授权非法 issuanceMode", () => HarnessAuthorizationSchema.parse({ authorizationId: "a", planId: "p", planHash: "h", scope: { allowedNodeIds: [], allowedToolScopes: [], maxCostUsd: 0, maxExternalActions: 0 }, expiresAt: "2026-09-01T00:00:00.000Z", approvalRef: null, issuanceMode: "magic" })],
      ["节点结果非法 status", () => HarnessNodeResultSchema.parse({ nodeId: "n", status: "running", output: {}, evidenceRefs: [], metrics: {}, failureReason: null })],
      ["收敛结果非法 disposition", () => HarnessConvergenceResultSchema.parse({ schema: "pass", evidence: "pass", conflict: "pass", policy: "pass", conflicts: [], disposition: "magic" })],
      ["超 50 节点", () => HarnessPlanSchema.parse(validPlan({ nodes: Array.from({ length: 51 }, (_, i) => capNode({ nodeId: `n-${i}`, implementationId: `x.y.z.v${i}` })) }))],
    ]
    it.each(cases)("%s", (_name, build) => {
      expect(() => build()).toThrow()
    })
  })

  it("planHash 内容寻址稳定性（同输入同哈希）", () => {
    expect(computePlanHash(validPlan())).toBe(computePlanHash(validPlan()))
  })

  it("planHash 覆盖字段（改内容改哈希）", () => {
    expect(computePlanHash(validPlan())).not.toBe(computePlanHash(validPlan({ risk: "critical" })))
  })

  it("审计事件注册表含 9 类", () => {
    expect(Object.keys(HARNESS_AUDIT_EVENT)).toHaveLength(9)
    expect(HARNESS_AUDIT_EVENT.PLAN_COMPILED).toBe("harness.plan.compiled")
    expect(HARNESS_AUDIT_EVENT.EXECUTION_RECEIPT_MISSING).toBe("harness.execution.receipt_missing")
  })
})

describe("域边界（静态断言）", () => {
  it("harness-plan.ts 仅 import 同包 / zod / node:crypto", () => {
    const src = readFileSync(resolve(__dirname, "../harness-plan.ts"), "utf-8")
    const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1])
    for (const imp of imports) {
      expect(imp).not.toMatch(/openclaw-adapter/)
      expect(imp).not.toMatch(/apps\/web/)
      expect(imp).not.toMatch(/hermes-kernel\/src/)
      expect(imp).not.toMatch(/^@\/lib\//)
    }
  })
})
