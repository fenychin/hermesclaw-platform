import { describe, it, expect } from "vitest"
import { verifyActionReceipt } from "../receipt-verify"
import type { ActionReceipt } from "@orrix/agent-os/event-contracts"

function receipt(overrides: Partial<ActionReceipt> = {}): ActionReceipt {
  return {
    receiptId: "rcpt-1",
    taskId: "task-1",
    workflowRunId: "wfr-1",
    connectorId: "conn-1",
    idempotencyKey: "idem-1",
    outcome: "success",
    executedAt: "2026-08-14T00:00:00.000Z",
    response: {},
    version: "1.0.0",
    ...overrides,
  }
}

describe("receipt-verify（N3-4）", () => {
  it("有成功回执且 taskId 匹配 → ok", () => {
    const r = verifyActionReceipt(receipt(), { taskId: "task-1", connectorId: "conn-1" })
    expect(r.ok).toBe(true)
  })

  it("无回执 → RECEIPT_MISSING", () => {
    const r = verifyActionReceipt(null, { taskId: "task-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_MISSING")
  })

  it("taskId 不匹配 → RECEIPT_MISMATCH", () => {
    const r = verifyActionReceipt(receipt({ taskId: "task-999" }), { taskId: "task-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_MISMATCH")
  })

  it("connectorId 不匹配 → RECEIPT_MISMATCH", () => {
    const r = verifyActionReceipt(receipt({ connectorId: "conn-other" }), { taskId: "task-1", connectorId: "conn-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_MISMATCH")
  })

  it("失败回执 → RECEIPT_FAILED", () => {
    const r = verifyActionReceipt(receipt({ outcome: "failure", failureReason: "发送失败" }), { taskId: "task-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_FAILED")
  })

  it("F4：幂等键不匹配（重放）→ RECEIPT_MISMATCH", () => {
    const r = verifyActionReceipt(receipt({ idempotencyKey: "idem-other" }), { taskId: "task-1", idempotencyKey: "idem-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_MISMATCH")
  })

  it("F4：receiptHash 不匹配 → RECEIPT_FORGED", () => {
    const r = verifyActionReceipt(receipt({ receiptHash: "deadbeef" }), { taskId: "task-1" })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe("RECEIPT_FORGED")
  })
})
