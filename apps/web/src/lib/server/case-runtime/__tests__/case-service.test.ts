import { describe, it, expect } from "vitest"
import { advanceCase, CaseTransitionError, TERMINAL_STATUSES, type CaseStatus } from "../case-service"
import { buildCheckpoint } from "../checkpoint-writer"
import {
  idempotencyKey,
  dedup,
  signalIdempotencyKey,
  timerIdempotencyKey,
  approvalIdempotencyKey,
} from "../idempotency"

describe("Case 状态机（N4-2）", () => {
  it("全部合法边通过", () => {
    expect(advanceCase("DRAFT", "activate")).toBe("ACTIVE")
    expect(advanceCase("ACTIVE", "await_approval")).toBe("WAITING_APPROVAL")
    expect(advanceCase("ACTIVE", "await_external")).toBe("WAITING_EXTERNAL")
    expect(advanceCase("WAITING_APPROVAL", "approval_approved")).toBe("ACTIVE")
    expect(advanceCase("WAITING_EXTERNAL", "external_received")).toBe("ACTIVE")
    expect(advanceCase("ACTIVE", "convergence_blocked")).toBe("AT_RISK")
    expect(advanceCase("AT_RISK", "compensate_needed")).toBe("COMPENSATING")
    expect(advanceCase("ACTIVE", "complete")).toBe("COMPLETED")
    expect(advanceCase("ACTIVE", "cancel")).toBe("CANCELLED")
    expect(advanceCase("ACTIVE", "fail")).toBe("FAILED")
  })

  it("非法边拒绝", () => {
    // DRAFT 不能直接 complete（须先 activate）
    expect(() => advanceCase("DRAFT", "complete")).toThrow(CaseTransitionError)
    // WAITING_APPROVAL 不能直接 complete（须 approval_approved 回 ACTIVE）
    expect(() => advanceCase("WAITING_APPROVAL", "complete")).toThrow(CaseTransitionError)
    // 终态不可再迁移
    expect(() => advanceCase("COMPLETED", "activate")).toThrow(CaseTransitionError)
    expect(() => advanceCase("FAILED", "activate")).toThrow(CaseTransitionError)
    // 非等待态不能收 approval
    expect(() => advanceCase("DRAFT", "approval_approved")).toThrow(CaseTransitionError)
  })

  it("终态集合正确", () => {
    expect(TERMINAL_STATUSES.has("COMPLETED")).toBe(true)
    expect(TERMINAL_STATUSES.has("ACTIVE" as CaseStatus)).toBe(false)
  })
})

describe("Checkpoint（N4-2）", () => {
  const frozenVersions = {
    capabilityVersions: { "pack.foreign-trade.inquiry.normalize.v1": "1.0.0" },
    packVersions: { "foreign-trade": "1.0.0" },
    promptVersions: {},
    schemaVersions: {},
  }

  it("版本冻结字段齐全 + 内容寻址", () => {
    const c = buildCheckpoint({
      caseId: "case-1",
      epochNo: 1,
      frozenVersions,
      contextSnapshot: { input: "inquiry" },
    })
    expect(c.caseId).toBe("case-1")
    expect(c.epochNo).toBe(1)
    expect(c.frozenVersions.capabilityVersions["pack.foreign-trade.inquiry.normalize.v1"]).toBe("1.0.0")
    expect(c.checkpointId).toMatch(/^ckpt-/)
  })

  it("同内容同 checkpointId（可回放），改内容改 id", () => {
    const a = buildCheckpoint({ caseId: "case-1", epochNo: 1, frozenVersions, contextSnapshot: {} })
    const b = buildCheckpoint({ caseId: "case-1", epochNo: 1, frozenVersions, contextSnapshot: {} })
    const c = buildCheckpoint({ caseId: "case-1", epochNo: 2, frozenVersions, contextSnapshot: {} })
    expect(a.checkpointId).toBe(b.checkpointId)
    expect(a.checkpointId).not.toBe(c.checkpointId)
  })
})

describe("幂等（N4-2）", () => {
  it("dedup 命中返回 true（重复）", () => {
    const seen = new Set<string>()
    expect(dedup(seen, "k1")).toBe(false)
    expect(dedup(seen, "k1")).toBe(true)
  })

  it("signal/timer/approval 幂等键确定性", () => {
    expect(signalIdempotencyKey("s1", "approval", "h1")).toBe(signalIdempotencyKey("s1", "approval", "h1"))
    expect(timerIdempotencyKey("case-1", "2026-08-20")).toBe(timerIdempotencyKey("case-1", "2026-08-20"))
    expect(approvalIdempotencyKey("case-1", "acp-1")).toBe(approvalIdempotencyKey("case-1", "acp-1"))
    // 不同参数不同键
    expect(idempotencyKey("a", "b")).not.toBe(idempotencyKey("a", "c"))
  })

  it("dry-run：完整 Case 生命周期（DRAFT→ACTIVE→WAITING_APPROVAL→ACTIVE→COMPLETED）+ 幂等", () => {
    const seen = new Set<string>()
    // 创建 Case（幂等去重：重复创建被拒）
    const caseKey = idempotencyKey("foreign_trade.inquiry_triage", "case-1")
    expect(dedup(seen, caseKey)).toBe(false)
    expect(dedup(seen, caseKey)).toBe(true)

    // Epoch 1 边界 checkpoint（版本冻结）
    const ckpt = buildCheckpoint({
      caseId: "case-1",
      epochNo: 1,
      frozenVersions: {
        capabilityVersions: { "pack.foreign-trade.inquiry.normalize.v1": "1.0.0" },
        packVersions: { "foreign-trade": "1.0.0" },
        promptVersions: {},
        schemaVersions: {},
      },
      contextSnapshot: { input: "inquiry" },
    })
    expect(ckpt.epochNo).toBe(1)

    // 状态迁移序列
    let status: CaseStatus = "DRAFT"
    status = advanceCase(status, "activate")
    status = advanceCase(status, "await_approval")
    // 审批 Signal（幂等去重：重复回调被拒）
    const approvalKey = approvalIdempotencyKey("case-1", "acp-1")
    expect(dedup(seen, approvalKey)).toBe(false)
    expect(dedup(seen, approvalKey)).toBe(true)
    status = advanceCase(status, "approval_approved")
    status = advanceCase(status, "complete")
    expect(status).toBe("COMPLETED")
    expect(TERMINAL_STATUSES.has(status)).toBe(true)
  })
})
