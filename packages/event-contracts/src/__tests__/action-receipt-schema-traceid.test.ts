/**
 * M11.2 #1：ActionReceiptSchema 验证 traceId 字段（v0.2 契约升级）
 *
 * 验证：
 * - traceId 是 optional 字段（与 Prisma schema 一致）
 * - 提供 traceId 时通过校验
 * - 缺 traceId 时仍通过校验
 * - traceId 非法类型（非 string）被拒绝
 * - 与其他字段共存
 */
import { describe, it, expect } from "vitest"
import { ActionReceiptSchema, type ActionReceipt } from "../action-receipt"
import { CONTRACT_VERSION } from "../shared"

const baseValid: ActionReceipt = {
  receiptId: "rcpt_trace_1",
  taskId: "task_trace_1",
  workflowRunId: "run_trace_1",
  connectorId: "conn_email",
  idempotencyKey: "idem_trace_1",
  outcome: "success",
  executedAt: "2026-07-06T10:00:00Z",
  response: { messageId: "m_1" },
  version: CONTRACT_VERSION,
}

describe("ActionReceiptSchema.traceId（M11.2 #1）", () => {
  it("合法 ActionReceipt 缺 traceId 仍通过校验（optional 字段）", () => {
    const parsed = ActionReceiptSchema.parse(baseValid)
    expect(parsed.traceId).toBeUndefined()
  })

  it("提供 traceId 时正确解析并保留", () => {
    const receipt: ActionReceipt = {
      ...baseValid,
      traceId: "trace-m11-2-001",
    }
    const parsed = ActionReceiptSchema.parse(receipt)
    expect(parsed.traceId).toBe("trace-m11-2-001")
  })

  it("traceId 与其他 optional 字段共存", () => {
    const receipt: ActionReceipt = {
      ...baseValid,
      outcome: "failure",
      errorCode: "SMTP_TIMEOUT",
      failureReason: "connection refused",
      retryable: true,
      durationMs: 1234,
      compensationStrategy: "retry-then-alert",
      receiptHash: "abc123def456",
      traceId: "trace-m11-2-002",
    }
    const parsed = ActionReceiptSchema.parse(receipt)
    expect(parsed.traceId).toBe("trace-m11-2-002")
    expect(parsed.outcome).toBe("failure")
    expect(parsed.errorCode).toBe("SMTP_TIMEOUT")
    expect(parsed.compensationStrategy).toBe("retry-then-alert")
    expect(parsed.receiptHash).toBe("abc123def456")
  })

  it("traceId 为空字符串仍接受（schema 不强制非空）", () => {
    const receipt = { ...baseValid, traceId: "" } as unknown as ActionReceipt
    const parsed = ActionReceiptSchema.parse(receipt)
    expect(parsed.traceId).toBe("")
  })

  it("traceId 非法类型被拒（非 string）", () => {
    const receipt = {
      ...baseValid,
      traceId: 12345, // 错误类型
    }
    const result = ActionReceiptSchema.safeParse(receipt)
    expect(result.success).toBe(false)
  })

  it("JSON 序列化 round-trip 保留 traceId", () => {
    const original: ActionReceipt = { ...baseValid, traceId: "trace-m11-2-roundtrip" }
    const restored = ActionReceiptSchema.parse(JSON.parse(JSON.stringify(original)))
    expect(restored.traceId).toBe("trace-m11-2-roundtrip")
    expect(restored.receiptId).toBe(original.receiptId)
  })
})
