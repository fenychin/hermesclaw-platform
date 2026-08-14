import { describe, it, expect, vi } from "vitest"
import { handleSignal, type CaseSignal } from "../signal-handler"
import { runEpoch } from "../epoch-runner"
import type { ResolvedCapability } from "../harness-plan/compiler"

function cap(overrides: Partial<ResolvedCapability> = {}): ResolvedCapability {
  return {
    capabilityId: "trade.inquiry.normalize",
    implementationId: "pack.foreign-trade.inquiry.normalize.v1",
    implementationVersion: "1.0.0",
    entryRef: "industry-packs/foreign-trade/skills/inquiry-grade.yaml",
    outputSchemaRef: "schema://foreign-trade/InquiryGrade@1",
    mode: "top-1",
    riskCeiling: "L2",
    sideEffect: "proposal",
    approvalRequired: false,
    packId: "foreign-trade",
    ...overrides,
  }
}

function signal(overrides: Partial<CaseSignal> = {}): CaseSignal {
  return {
    signalId: "sig-1",
    caseId: "case-1",
    type: "approval",
    idempotencyKey: "key-1",
    payload: { approved: true },
    ...overrides,
  }
}

describe("signal-handler（N4-3）", () => {
  it("approval approved → approval_approved", () => {
    const r = handleSignal(signal({ payload: { approved: true } }), new Set())
    expect(r.transition).toBe("approval_approved")
    expect(r.deduped).toBe(false)
  })

  it("approval rejected → cancel", () => {
    const r = handleSignal(signal({ payload: { approved: false } }), new Set())
    expect(r.transition).toBe("cancel")
    expect(r.reason).toBe("APPROVAL_REJECTED")
  })

  it("重复 Signal → deduped", () => {
    const seen = new Set<string>()
    handleSignal(signal(), seen)
    const r = handleSignal(signal(), seen)
    expect(r.deduped).toBe(true)
    expect(r.transition).toBeNull()
  })

  it("timeout → 需 Core 评估（不直接推进）", () => {
    const r = handleSignal(signal({ type: "timeout" }), new Set())
    expect(r.transition).toBeNull()
    expect(r.reason).toBe("TIMEOUT_NEEDS_CORE_EVALUATION")
  })

  it("external → external_received", () => {
    const r = handleSignal(signal({ type: "external" }), new Set())
    expect(r.transition).toBe("external_received")
  })
})

describe("epoch-runner（N4-3）", () => {
  it("runEpoch 串联编译→授权→真实执行→Checkpoint", async () => {
    const audit: string[] = []
    const result = await runEpoch("case-1", 1, "task-1", [cap()], {
      writeAudit: async (e) => { audit.push(e) },
      now: () => new Date("2026-08-14T00:00:00.000Z"),
    })
    expect(result.epochNo).toBe(1)
    expect(result.planId).toBe("plan-task-1")
    expect(result.authorizationId).toBe("auth-plan-task-1")
    expect(result.executionId).toBe("exec-case-1-1")
    expect(result.completed).toBe(true)
    expect(result.checkpointId).toMatch(/^ckpt-/)
    // 真实 skill 执行（非 stub）：inquiry-grade
    expect(result.nodeResults).toHaveLength(1)
    expect(result.nodeResults[0].output.skillId).toBe("inquiry-grade")
    // 审计链
    expect(audit).toContain("harness.plan.authorized")
    expect(audit).toContain("harness.node.completed")
  })
})
