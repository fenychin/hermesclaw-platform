import { describe, it, expect, vi } from "vitest"
import { compilePlan, type ResolvedCapability } from "../compiler"
import { validatePlan } from "../validate-plan"
import { convergeAll } from "../converge"
import { authorizePlan } from "../authorize"
import { executePlan } from "../executor"
import type { ActionReceipt } from "@orrix/agent-os/event-contracts"

/** 三个 foreign-trade 能力（询盘链：normalize → quote → compose）+ 一个高风险外发 ACTION。 */
function selections(): ResolvedCapability[] {
  const base = {
    entryRef: "industry-packs/foreign-trade/skills/x.yaml",
    mode: "top-1" as const,
    riskCeiling: "L2" as const,
    sideEffect: "proposal" as const,
    approvalRequired: false,
    packId: "foreign-trade",
  }
  return [
    { ...base, capabilityId: "trade.inquiry.normalize", implementationId: "pack.foreign-trade.inquiry.normalize.v1", implementationVersion: "1.0.0", outputSchemaRef: "schema://foreign-trade/InquiryGrade@1" },
    { ...base, capabilityId: "trade.quote.generate", implementationId: "pack.foreign-trade.quote.generate.v1", implementationVersion: "1.0.0", outputSchemaRef: "schema://foreign-trade/QuoteDraft@1" },
    { ...base, capabilityId: "trade.response.compose", implementationId: "pack.foreign-trade.response.compose.v1", implementationVersion: "1.0.0", outputSchemaRef: "schema://foreign-trade/ReplyDraft@1" },
  ]
}

function compileInput() {
  return {
    taskId: "task-golden-1",
    workspaceId: "ws-1",
    policySnapshotVersion: "snap-1",
    packVersions: { "foreign-trade": "1.0.0" },
    selections: selections(),
  }
}

const receipt = (): ActionReceipt => ({
  receiptId: "rcpt-golden-1",
  taskId: "task-golden-1",
  workflowRunId: "wfr-golden-1",
  connectorId: "conn-send",
  idempotencyKey: "idem-golden-1",
  outcome: "success",
  executedAt: "2026-08-14T00:00:00.000Z",
  response: {},
  version: "1.0.0",
})

describe("N3 golden path（全链路可回溯）", () => {
  it("编译→校验→授权→执行→收敛→ID 链 taskId→…→receiptId 完整", async () => {
    // 1. 编译
    const { plan, removedNodes } = compilePlan(compileInput())
    expect(removedNodes).toHaveLength(0)
    expect(plan.nodes.filter((n) => n.type === "CAPABILITY")).toHaveLength(3)

    // 2. 校验
    const validation = validatePlan({ plan })
    expect(validation.ok).toBe(true)

    // 3. 授权（低风险 → auto-policy）
    const auditEvents: Array<[string, Record<string, unknown>]> = []
    const authz = await authorizePlan(
      plan,
      { workspaceId: "ws-1", actorId: "u-1" },
      {
        createApprovalCheckpoint: vi.fn().mockResolvedValue({ checkpointId: "acp-1" }),
        writeAudit: async (e, p) => { auditEvents.push([e, p]) },
        now: () => new Date("2026-08-14T00:00:00.000Z"),
      },
    )
    expect(authz.issuanceMode).toBe("auto-policy")

    // 4. 执行（CAPABILITY 经 skill 执行入口 DI stub；加一个 ACTION 节点验证回执）
    const capNode = plan.nodes[0]
    const actionNode = {
      type: "ACTION" as const,
      nodeId: "n-act",
      executionProposalId: "prop-1",
      isExternalAction: true,
      isIrreversible: false,
      compensationStrategy: "manual",
      dependsOn: [capNode.nodeId],
    }
    const planWithAction = { ...plan, nodes: [...plan.nodes, actionNode] }
    const planWithActionHash = { ...planWithAction, planHash: "rehash" }
    const authz2 = {
      ...authz,
      planHash: planWithActionHash.planHash,
      scope: { ...authz.scope, allowedNodeIds: planWithActionHash.nodes.map((n) => n.nodeId) },
    }

    const execAudit: Array<[string, Record<string, unknown>]> = []
    const result = await executePlan(planWithActionHash, authz2, {
      executionId: "exec-golden-1",
      executeCapability: vi.fn().mockImplementation(async (node) => ({
        nodeId: node.nodeId,
        status: "success" as const,
        output: { draft: "hello", price: 100 },
        evidenceRefs: ["ev-1"],
        metrics: { durationMs: 5 },
        failureReason: null,
      })),
      executeAction: vi.fn().mockResolvedValue({ receipt: receipt() }),
      checkApproval: vi.fn().mockResolvedValue({ approved: true }),
      writeAudit: async (e, p) => { execAudit.push([e, p]) },
      now: () => new Date("2026-08-14T00:00:00.000Z"),
    })
    expect(result.completed).toBe(true)

    // 5. 收敛（只作用于 CAPABILITY 节点产出，ACTION 节点产出 receipt 不参与 schema 收敛）
    const capResults = result.nodeResults.filter((r) => r.nodeId !== "n-act")
    const convergence = convergeAll(capResults, {
      schemaRequiredKeys: ["draft"],
      evidenceRequiredTypes: ["ev-1"],
      evidenceMinCoverage: 1.0,
      conflictFields: ["price"],
      allowedToolScopes: [],
    })
    expect(convergence.disposition).toBe("complete")

    // 6. ID 链可回溯（断任何一环都不算跑通）
    expect(planWithActionHash.taskId).toBe("task-golden-1")
    expect(planWithActionHash.planId).toBe("plan-task-golden-1")
    expect(authz2.authorizationId).toBe("auth-plan-task-golden-1")
    expect(result.executionId).toBe("exec-golden-1")
    const receiptNode = result.nodeResults.find((r) => r.nodeId === "n-act")!
    expect(receiptNode.output.receiptId).toBe("rcpt-golden-1")
    // 完整链
    const chain = [
      planWithActionHash.taskId,
      planWithActionHash.planId,
      authz2.authorizationId,
      result.executionId,
      receiptNode.output.receiptId,
    ]
    expect(chain.every(Boolean)).toBe(true)

    // 审计链：plan.authorized + node.* 全写
    expect(auditEvents.some(([e]) => e === "harness.plan.authorized")).toBe(true)
    expect(execAudit.some(([e]) => e === "harness.node.started")).toBe(true)
    expect(execAudit.some(([e]) => e === "harness.node.completed")).toBe(true)
  })
})
