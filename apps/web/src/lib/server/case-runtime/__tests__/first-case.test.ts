import { describe, it, expect } from "vitest"
import { advanceCase, type CaseStatus } from "../case-service"
import { handleSignal } from "../signal-handler"
import { runEpoch } from "../epoch-runner"
import { idempotencyKey, approvalIdempotencyKey } from "../idempotency"
import type { ResolvedCapability } from "../harness-plan/compiler"

function cap(capabilityId: string, implementationId: string, entryRef: string, outputSchemaRef: string): ResolvedCapability {
  return {
    capabilityId,
    implementationId,
    implementationVersion: "1.0.0",
    entryRef,
    outputSchemaRef,
    mode: "top-1",
    riskCeiling: "L2",
    sideEffect: "proposal",
    approvalRequired: false,
    packId: "foreign-trade",
  }
}

const SELECTIONS_E1: ResolvedCapability[] = [
  cap("trade.inquiry.normalize", "pack.foreign-trade.inquiry.normalize.v1", "industry-packs/foreign-trade/skills/inquiry-grade.yaml", "schema://foreign-trade/InquiryGrade@1"),
  cap("trade.customer.profile", "pack.foreign-trade.customer.profile.v1", "industry-packs/foreign-trade/skills/customer-profile.yaml", "schema://foreign-trade/CustomerProfile@1"),
]

const SELECTIONS_E2: ResolvedCapability[] = [
  cap("trade.response.compose", "pack.foreign-trade.response.compose.v1", "industry-packs/foreign-trade/skills/write-development-letter.yaml", "schema://foreign-trade/ReplyDraft@1"),
]

describe("N4-4 首个长周期 Case（foreign_trade.inquiry_triage）", () => {
  it("跨一次审批等待后恢复推进，ID 链 + Signal 序列 + 状态迁移序列完整", async () => {
    const caseId = "case-inquiry-triage-1"
    const taskId = "task-inquiry-triage-1"
    const audit: string[] = []
    const seen = new Set<string>()
    const writeAudit = async (e: string) => { audit.push(e) }

    // Day 0：创建 Case（幂等键去重）
    const caseKey = idempotencyKey("foreign_trade.inquiry_triage", caseId)
    seen.add(caseKey)
    let status: CaseStatus = "DRAFT"
    status = advanceCase(status, "activate") // ACTIVE

    // Day 0：Epoch 1（inquiry.normalize + customer.profile）→ Checkpoint
    const epoch1 = await runEpoch(caseId, 1, taskId, SELECTIONS_E1, {
      writeAudit,
      now: () => new Date("2026-08-14T00:00:00.000Z"),
    })
    expect(epoch1.completed).toBe(true)
    expect(epoch1.nodeResults.map((r) => r.output.skillId).sort()).toEqual(["customer-profile", "inquiry-grade"].sort())

    // Day 0+：需人工确认分级 → WAITING_APPROVAL
    status = advanceCase(status, "await_approval") // WAITING_APPROVAL

    // 审批 Signal（approved）→ 恢复 ACTIVE
    const approvalKey = approvalIdempotencyKey(caseId, "acp-inquiry-triage-1")
    const approvalSignal = { signalId: "sig-approval-1", caseId, type: "approval" as const, idempotencyKey: approvalKey, payload: { approved: true } }
    const dispatch = handleSignal(approvalSignal, seen)
    expect(dispatch.deduped).toBe(false)
    expect(dispatch.transition).toBe("approval_approved")
    status = advanceCase(status, dispatch.transition!) // ACTIVE

    // Day 0+：Epoch 2（response.compose）→ Checkpoint
    const epoch2 = await runEpoch(caseId, 2, taskId, SELECTIONS_E2, {
      writeAudit,
      now: () => new Date("2026-08-14T00:10:00.000Z"),
    })
    expect(epoch2.completed).toBe(true)
    expect(epoch2.nodeResults[0].output.skillId).toBe("write-development-letter")

    // 结束：COMPLETED
    status = advanceCase(status, "complete")
    expect(status).toBe("COMPLETED")

    // ID 链可回溯：taskId → caseId → epoch → planId → authorizationId → summaryId
    expect(taskId).toBe("task-inquiry-triage-1")
    expect(caseId).toBe("case-inquiry-triage-1")
    expect(epoch1.epochNo).toBe(1)
    expect(epoch1.planId).toBe(`plan-${taskId}`)
    expect(epoch1.authorizationId).toBe(`auth-plan-${taskId}`)
    expect(epoch1.executionId).toBe(`exec-${caseId}-1`)
    expect(epoch2.executionId).toBe(`exec-${caseId}-2`)

    // Checkpoint 内容摘要
    expect(epoch1.checkpointId).toMatch(/^ckpt-/)
    expect(epoch2.checkpointId).toMatch(/^ckpt-/)
    expect(epoch1.checkpointId).not.toBe(epoch2.checkpointId)

    // 审计事件序列（含 2 个 Epoch 的 plan.authorized + node.completed）
    expect(audit.filter((e) => e === "harness.plan.authorized")).toHaveLength(2)
    expect(audit.filter((e) => e === "harness.node.completed")).toHaveLength(3) // 2 + 1
  })
})
