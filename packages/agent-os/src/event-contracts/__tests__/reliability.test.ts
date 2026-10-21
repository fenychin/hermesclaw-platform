/**
 * B2 契约测试：可靠性契约（Outbox / Idempotency / DeadLetter）
 */
import { describe, it, expect } from "vitest"
import {
  RELIABILITY_CONTRACT_VERSION,
  DeadLetterJobSchema,
  IdempotencyKeyRecordSchema,
  OperationOutboxRecordSchema,
  OutboxStatusSchema,
} from "../reliability"

describe("RELIABILITY_CONTRACT_VERSION", () => {
  it("为合法 semver", () => {
    expect(RELIABILITY_CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe("OperationOutboxRecordSchema", () => {
  const valid = {
    id: "obx_1",
    workspaceId: "ws_1",
    eventType: "connector.email.send",
    aggregateType: "task",
    aggregateId: "task_1",
    payload: { to: "a@example.com" },
    createdAt: "2026-10-21T08:00:00+08:00",
  }

  it("最小合法记录通过且默认 pending / attempts=0", () => {
    const parsed = OperationOutboxRecordSchema.parse(valid)
    expect(parsed.status).toBe("pending")
    expect(parsed.attempts).toBe(0)
    expect(parsed.sentAt).toBeUndefined()
  })

  it("可携带重试与失败信息", () => {
    const parsed = OperationOutboxRecordSchema.parse({
      ...valid,
      status: "failed",
      attempts: 3,
      nextRetryAt: "2026-10-21T08:05:00+08:00",
      lastError: "smtp timeout",
    })
    expect(parsed.attempts).toBe(3)
    expect(parsed.lastError).toBe("smtp timeout")
  })

  it("非法状态被拒", () => {
    expect(() =>
      OperationOutboxRecordSchema.parse({ ...valid, status: "done" }),
    ).toThrow()
  })

  it("缺少必需字段被拒", () => {
    expect(() => OperationOutboxRecordSchema.parse({})).toThrow()
  })

  it("OutboxStatusSchema 覆盖四种状态", () => {
    expect(OutboxStatusSchema.options).toEqual([
      "pending",
      "sent",
      "failed",
      "dead",
    ])
  })
})

describe("IdempotencyKeyRecordSchema", () => {
  it("合法记录通过", () => {
    const parsed = IdempotencyKeyRecordSchema.parse({
      id: "idem_1",
      workspaceId: "ws_1",
      scope: "packs.install",
      key: "5f2b...",
      requestHash: "sha256:abc",
      status: "completed",
      responseRef: "pack_installation:ins_1",
      expiresAt: "2026-10-22T08:00:00+08:00",
      createdAt: "2026-10-21T08:00:00+08:00",
    })
    expect(parsed.status).toBe("completed")
  })

  it("非法状态被拒", () => {
    expect(() =>
      IdempotencyKeyRecordSchema.parse({
        id: "idem_1",
        workspaceId: "ws_1",
        scope: "packs.install",
        key: "k",
        requestHash: "h",
        status: "replayed",
        expiresAt: "2026-10-22T08:00:00+08:00",
        createdAt: "2026-10-21T08:00:00+08:00",
      }),
    ).toThrow()
  })
})

describe("DeadLetterJobSchema", () => {
  it("最小记录默认 open / attempts=0", () => {
    const parsed = DeadLetterJobSchema.parse({
      id: "dlq_1",
      workspaceId: "ws_1",
      kind: "connector.email.send",
      payload: { taskId: "task_1" },
      error: "receipt missing",
      createdAt: "2026-10-21T08:00:00+08:00",
    })
    expect(parsed.status).toBe("open")
    expect(parsed.attempts).toBe(0)
  })

  it("可记录人工处置结果", () => {
    const parsed = DeadLetterJobSchema.parse({
      id: "dlq_1",
      workspaceId: "ws_1",
      kind: "connector.email.send",
      payload: {},
      error: "receipt missing",
      status: "resolved",
      resolvedAt: "2026-10-21T09:00:00+08:00",
      resolvedBy: "admin@example.com",
      createdAt: "2026-10-21T08:00:00+08:00",
    })
    expect(parsed.status).toBe("resolved")
    expect(parsed.resolvedBy).toBe("admin@example.com")
  })
})
