import { describe, it, expect, vi } from "vitest"
import { compilePlan, type ResolvedCapability } from "../compiler"
import { validatePlan } from "../validate-plan"
import { convergeAll } from "../converge"
import { authorizePlan } from "../authorize"
import { executePlan } from "../executor"
import { executeCapabilitySkill } from "../capability-executor"

/** 三个 foreign-trade 能力（真实 entryRef，来自 manifest.yaml）。 */
function selections(): ResolvedCapability[] {
  const base = {
    mode: "top-1" as const,
    riskCeiling: "L2" as const,
    sideEffect: "proposal" as const,
    approvalRequired: false,
    packId: "foreign-trade",
  }
  return [
    { ...base, capabilityId: "trade.inquiry.normalize", implementationId: "pack.foreign-trade.inquiry.normalize.v1", implementationVersion: "1.0.0", entryRef: "industry-packs/foreign-trade/skills/inquiry-grade.yaml", outputSchemaRef: "schema://foreign-trade/InquiryGrade@1" },
    { ...base, capabilityId: "trade.quote.generate", implementationId: "pack.foreign-trade.quote.generate.v1", implementationVersion: "1.0.0", entryRef: "industry-packs/foreign-trade/skills/generate-quotation.yaml", outputSchemaRef: "schema://foreign-trade/QuoteDraft@1" },
    { ...base, capabilityId: "trade.response.compose", implementationId: "pack.foreign-trade.response.compose.v1", implementationVersion: "1.0.0", entryRef: "industry-packs/foreign-trade/skills/write-development-letter.yaml", outputSchemaRef: "schema://foreign-trade/ReplyDraft@1" },
  ]
}

describe("N3 真实执行 golden path（无 DI stub）", () => {
  it("真实读 YAML 执行三能力，ID 链完整 + 产出真实 skill 元数据", async () => {
    const taskId = "task-real-1"
    const { plan } = compilePlan({
      taskId,
      workspaceId: "ws-1",
      policySnapshotVersion: "snap-1",
      packVersions: { "foreign-trade": "1.0.0" },
      selections: selections(),
    })

    expect(validatePlan({ plan }).ok).toBe(true)

    const authz = await authorizePlan(plan, { workspaceId: "ws-1", actorId: "u-1" }, {
      createApprovalCheckpoint: vi.fn().mockResolvedValue({ checkpointId: "acp-1" }),
      writeAudit: vi.fn().mockResolvedValue(undefined),
      now: () => new Date("2026-08-14T00:00:00.000Z"),
    })

    const result = await executePlan(plan, authz, {
      executionId: "exec-real-1",
      actorId: "u-1",
      // 真实执行：resolve entryRef → 读 YAML → 解析 skill（非 DI stub）
      executeCapability: async (node) => executeCapabilitySkill(
        selections().find((s) => s.implementationId === node.implementationId)?.entryRef ?? "",
        node.nodeId,
      ),
      executeAction: vi.fn().mockResolvedValue({ receipt: null }),
      checkApproval: vi.fn().mockResolvedValue({ approved: true }),
      writeAudit: vi.fn().mockResolvedValue(undefined),
      now: () => new Date("2026-08-14T00:00:00.000Z"),
    })

    expect(result.completed).toBe(true)
    expect(result.nodeResults).toHaveLength(3)

    // 真实 skill 元数据（非 stub）
    const capResults = result.nodeResults.filter(
      (r) => r.output && typeof (r.output as Record<string, unknown>).skillId === "string",
    )
    expect(capResults).toHaveLength(3)
    const skillIds = capResults
      .map((r) => (r.output as Record<string, unknown>).skillId as string)
      .sort()
    expect(skillIds).toEqual(["generate-quotation", "inquiry-grade", "write-development-letter"].sort())

    // 收敛（真实输出含 outputContract，无 conflictFields 时 pass）
    const convergence = convergeAll(capResults, {
      schemaRequiredKeys: ["skillId"],
      evidenceRequiredTypes: ["skill"],
      evidenceMinCoverage: 1.0,
      conflictFields: [],
      allowedToolScopes: [],
    })
    expect(convergence.disposition).toBe("complete")

    // ID 链完整
    expect(plan.taskId).toBe(taskId)
    expect(plan.planId).toBe(`plan-${taskId}`)
    expect(authz.authorizationId).toBe(`auth-plan-${taskId}`)
    expect(result.executionId).toBe("exec-real-1")
    expect(capResults.every((r) => r.evidenceRefs.length > 0)).toBe(true)
  })
})
