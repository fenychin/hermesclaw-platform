/**
 * 晋升提案生成器单测（N5-4，验收 §10 #6/#7）
 *
 * 覆盖：门禁判定（eligible/硬门禁/样本不足）、提案组装（EvolutionProposal 复用）、
 *       编排（达标产提案 + 审批单 / 不达标拒绝不产审批单）。
 */
import { describe, it, expect, vi } from "vitest"
import type { CapabilityRuntimeStatusV1 } from "@orrix/agent-os/event-contracts"
import { EvolutionProposalSchema } from "@orrix/agent-os/event-contracts"
import {
  buildPromotionProposal,
  buildRevocationProposal,
  proposePromotion,
  shouldProposePromotion,
  shouldProposeRevocation,
  type PromotionWriteDeps,
} from "../promotion-proposal"
import type { ScorecardConfig, ScorecardDataSource, ScorecardResult } from "../scorecard-builder"

function makeStatus(overrides: Partial<CapabilityRuntimeStatusV1> = {}): CapabilityRuntimeStatusV1 {
  return {
    implementationId: "pack.foreign-trade.quote.generate.v1",
    observedAt: "2026-08-13T00:00:00.000Z",
    availability: "healthy",
    activeInstances: 1,
    rollingWindow: {
      windowMinutes: 60,
      sampleSize: 100,
      successRate: 0.99,
      schemaPassRate: 0.95,
      evidenceCoverage: 0.85,
      policyViolationRate: 0.01,
      p50LatencyMs: 200,
      p95LatencyMs: 400,
      avgCostUsd: 0.5,
      humanOverrideRate: 0.02,
    },
    circuitBreaker: { state: "closed", openedAt: null, reason: null },
    ...overrides,
  }
}

const thresholds: ScorecardConfig["thresholds"] = {
  minSchemaPassRate: 0.9,
  minEvidenceCoverage: 0.8,
  maxPolicyViolationRate: 0.05,
  maxHumanOverrideRate: 0.1,
  maxP95LatencyMs: 800,
  maxAvgCostUsd: 1.0,
}

function makeScorecard(overrides: Partial<ScorecardResult> = {}): ScorecardResult {
  return {
    workspaceId: "ws-1",
    capabilityId: "cap.a",
    implementationId: "impl.a",
    evaluatedAt: "2026-08-14T00:00:00.000Z",
    sampleSize: 100,
    successRate: 0.99,
    windowMinutes: 60,
    dimensions: [
      { dimension: "quality", status: "measured", value: 0.9 },
      { dimension: "safety", status: "measured", value: 0.98 },
      { dimension: "efficiency", status: "measured", value: 0.9 },
      { dimension: "routing", status: "measured", value: 0.99 },
      { dimension: "contribution", status: "measured", value: 0.6 },
    ],
    gate: {
      eligible: true,
      blockedReasons: [],
      gateResults: [],
      insufficientData: false,
    },
    attribution: [],
    weightSuggestion: { weights: {} as never, basis: "insufficient_data", reason: "" },
    ...overrides,
  }
}

describe("shouldProposePromotion（门禁 → 提案决策）", () => {
  it("eligible → propose", () => {
    const r = shouldProposePromotion({ eligible: true, blockedReasons: [], gateResults: [], insufficientData: false })
    expect(r.propose).toBe(true)
    expect(r.reasons).toEqual([])
  })

  it("硬门禁 → 不提案", () => {
    const r = shouldProposePromotion({
      eligible: false,
      blockedReasons: ["HARD_BLOCK:security"],
      gateResults: [],
      insufficientData: false,
    })
    expect(r.propose).toBe(false)
    expect(r.reasons).toContain("HARD_BLOCK:security")
  })

  it("样本不足 → 不提案（insufficient_data 是正确产出，非凑数放行）", () => {
    const r = shouldProposePromotion({
      eligible: false,
      blockedReasons: ["INSUFFICIENT_DATA"],
      gateResults: [],
      insufficientData: true,
    })
    expect(r.propose).toBe(false)
    expect(r.reasons).toContain("INSUFFICIENT_DATA")
  })
})

describe("buildPromotionProposal（复用 EvolutionProposal）", () => {
  it("组装为 EvolutionProposal，targetObjectType=CapabilityImplementation，通过契约校验", () => {
    const proposal = buildPromotionProposal(makeScorecard(), {
      implementationId: "impl.a",
      capabilityId: "cap.a",
      from: "canary",
      to: "active",
      proposalId: "PRO-impl.a-123",
      createdAt: "2026-08-14T00:00:00.000Z",
    })
    expect(proposal.targetObjectType).toBe("CapabilityImplementation")
    expect(proposal.proposedState).toEqual({ lifecycle: "active" })
    expect(proposal.previousState).toEqual({ lifecycle: "canary" })
    expect(proposal.requiresHumanApproval).toBe(true)
    expect(proposal.status).toBe("pending")
    expect(() => EvolutionProposalSchema.parse(proposal)).not.toThrow()
  })
})

describe("proposePromotion（编排）", () => {
  function stubDeps(status: CapabilityRuntimeStatusV1 | null, epochs: unknown[] = []): ScorecardDataSource {
    return {
      getRuntimeStatus: vi.fn().mockResolvedValue(status),
      getSafetyIncidents: vi.fn().mockResolvedValue([]),
      getHistoricalEpochs: vi.fn().mockResolvedValue(epochs),
    }
  }

  function stubWrites(): PromotionWriteDeps {
    return {
      createApprovalCheckpoint: vi.fn().mockResolvedValue({ checkpointId: "acp-1" }),
      writeAuditLog: vi.fn().mockResolvedValue(undefined),
    }
  }

  const config: ScorecardConfig = { minSampleSize: 100, thresholds }

  it("达标 → proposed=true，产提案 + 审批单（type=capability.promotion）", async () => {
    const deps = stubDeps(makeStatus(), [
      { capabilities: ["cap.a", "cap.b"], quality: 0.9 },
      { capabilities: ["cap.a", "cap.b"], quality: 0.85 },
      { capabilities: ["cap.a", "cap.b"], quality: 0.88 },
      { capabilities: ["cap.b"], quality: 0.6 },
      { capabilities: ["cap.b"], quality: 0.62 },
      { capabilities: ["cap.b"], quality: 0.58 },
    ])
    const writes = stubWrites()
    const result = await proposePromotion({
      deps,
      config,
      writes,
      ctx: { workspaceId: "ws-1", actorId: "admin", policySnapshotVersion: "snap-1" },
      input: { implementationId: "impl.a", capabilityId: "cap.a", from: "canary", to: "active" },
    })
    expect(result.proposed).toBe(true)
    expect(result.proposal?.targetObjectType).toBe("CapabilityImplementation")
    expect(result.approvalId).toBe("acp-1")
    expect(writes.createApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const approvalInput = (writes.createApprovalCheckpoint as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(approvalInput.inputSnapshot.type).toBe("capability.promotion")
    expect(approvalInput.inputSnapshot.to).toBe("active")
  })

  it("样本量不足 → proposed=false，拒绝产审批单，写 rejected 审计", async () => {
    const deps = stubDeps(null, [])
    const writes = stubWrites()
    const result = await proposePromotion({
      deps,
      config,
      writes,
      ctx: { workspaceId: "ws-1", actorId: "admin", policySnapshotVersion: "snap-1" },
      input: { implementationId: "impl.a", capabilityId: "cap.a", from: "canary", to: "active" },
    })
    expect(result.proposed).toBe(false)
    expect(result.blockedReasons).toContain("INSUFFICIENT_DATA")
    expect(writes.createApprovalCheckpoint).not.toHaveBeenCalled()
    expect(writes.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ eventType: "capability.promotion.rejected" }))
  })

  it("非法生命周期转换 → 抛错，禁止进入审批", async () => {
    const deps = stubDeps(makeStatus(), [])
    const writes = stubWrites()
    await expect(
      proposePromotion({
        deps,
        config,
        writes,
        ctx: { workspaceId: "ws-1", actorId: "admin", policySnapshotVersion: "snap-1" },
        input: { implementationId: "impl.a", capabilityId: "cap.a", from: "active", to: "shadow" },
      }),
    ).rejects.toThrow()
    expect(writes.createApprovalCheckpoint).not.toHaveBeenCalled()
  })
})

describe("退化撤销（§10 #7）", () => {
  it("shouldProposeRevocation：硬门禁事故 → 撤销提案", () => {
    const r = shouldProposeRevocation({
      eligible: false,
      blockedReasons: ["HARD_BLOCK:security"],
      gateResults: [],
      insufficientData: false,
    })
    expect(r.propose).toBe(true)
    expect(r.reasons).toContain("HARD_BLOCK:security")
  })

  it("shouldProposeRevocation：软门禁不足 / 样本不足 → 不撤销（暂缓晋升而非撤销）", () => {
    expect(shouldProposeRevocation({
      eligible: false,
      blockedReasons: ["SOFT_GATE:schema_pass_rate"],
      gateResults: [],
      insufficientData: false,
    }).propose).toBe(false)
    expect(shouldProposeRevocation({
      eligible: false,
      blockedReasons: ["INSUFFICIENT_DATA"],
      gateResults: [],
      insufficientData: true,
    }).propose).toBe(false)
  })

  it("buildRevocationProposal：目标 lifecycle=revoked，通过契约校验", () => {
    const proposal = buildRevocationProposal(makeScorecard(), {
      implementationId: "impl.a",
      capabilityId: "cap.a",
      from: "active",
      to: "revoked",
      proposalId: "PRO-impl.a-rev-1",
      createdAt: "2026-08-14T00:00:00.000Z",
    })
    expect(proposal.proposedState).toEqual({ lifecycle: "revoked" })
    expect(proposal.targetObjectType).toBe("CapabilityImplementation")
    expect(() => EvolutionProposalSchema.parse(proposal)).not.toThrow()
  })
})
