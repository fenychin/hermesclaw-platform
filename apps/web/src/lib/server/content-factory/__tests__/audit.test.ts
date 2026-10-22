// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { computeInputHash, recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"

const mockWriteAuditLog = vi.fn()

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}))

const KEY_INPUT = {
  sourceUrl: "https://example.com/video",
  licenseNote: "授权声明",
  targetDurationSec: 15,
}

describe("computeInputHash（inputHash 往返测试）", () => {
  it("同输入同 hash（往返稳定）", () => {
    expect(computeInputHash(KEY_INPUT)).toBe(computeInputHash(KEY_INPUT))
  })

  it("键序不同但语义相同的输入 → 同 hash（键排序规范化）", () => {
    expect(computeInputHash({ a: 1, b: { c: 2, d: 3 } })).toBe(
      computeInputHash({ b: { d: 3, c: 2 }, a: 1 })
    )
  })

  it("篡改任一关键字段 → hash 变化", () => {
    const base = computeInputHash(KEY_INPUT)
    expect(computeInputHash({ ...KEY_INPUT, targetDurationSec: 30 })).not.toBe(base)
    expect(computeInputHash({ ...KEY_INPUT, extra: "x" })).not.toBe(base)
  })

  it("输出为 64 位十六进制 sha256", () => {
    expect(computeInputHash(KEY_INPUT)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("recordContentFactoryAudit（AuditEvent 最小接口映射）", () => {
  beforeEach(() => {
    mockWriteAuditLog.mockReset()
    mockWriteAuditLog.mockResolvedValue(undefined)
  })

  it("actorId→actor、entityType→targetType、entityId→targetId、metadata→contextSnapshot、keyInput→inputHash", async () => {
    await recordContentFactoryAudit({
      workspaceId: "ws-test-123",
      actorId: "member@hermesclaw.ai",
      action: AuditAction.GROWTH_BRIEF_GENERATE,
      entityType: "campaign-brief",
      entityId: "brief-001",
      keyInput: KEY_INPUT,
      metadata: { channel: "tiktok" },
      riskLevel: "medium",
      detail: "生成 Brief",
      workflowRunId: "run-001",
    })

    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1)
    const arg = mockWriteAuditLog.mock.calls[0][0] as Record<string, unknown>
    expect(arg.actor).toBe("member@hermesclaw.ai")
    expect(arg.action).toBe("growth.brief.generate")
    expect(arg.targetType).toBe("campaign-brief")
    expect(arg.targetId).toBe("brief-001")
    expect(arg.contextSnapshot).toEqual({ channel: "tiktok" })
    expect(arg.workspaceId).toBe("ws-test-123")
    expect(arg.riskLevel).toBe("medium")
    expect(arg.detail).toBe("生成 Brief")
    expect(arg.workflowRunId).toBe("run-001")
    expect(arg.inputHash).toBe(computeInputHash(KEY_INPUT))
  })

  it("未提供 keyInput 时不写入 inputHash（可空语义，落库为 null）", async () => {
    await recordContentFactoryAudit({
      workspaceId: "ws-test-123",
      actorId: "member@hermesclaw.ai",
      action: AuditAction.GROWTH_CAMPAIGN_CREATE,
      entityType: "campaign",
      entityId: "camp-001",
    })

    const arg = mockWriteAuditLog.mock.calls[0][0] as Record<string, unknown>
    expect(arg.inputHash).toBeUndefined()
    expect(arg.contextSnapshot).toBeUndefined()
  })

  it("同 keyInput 两次审计 → inputHash 一致（幂等追溯）", async () => {
    await recordContentFactoryAudit({
      workspaceId: "ws-test-123",
      actorId: "a@x.com",
      action: AuditAction.GROWTH_SCRIPT_GENERATE,
      entityType: "promo-script",
      entityId: "script-001",
      keyInput: KEY_INPUT,
    })
    await recordContentFactoryAudit({
      workspaceId: "ws-test-123",
      actorId: "a@x.com",
      action: AuditAction.GROWTH_SCRIPT_GENERATE,
      entityType: "promo-script",
      entityId: "script-002",
      keyInput: { targetDurationSec: 15, licenseNote: "授权声明", sourceUrl: "https://example.com/video" },
    })

    const h1 = (mockWriteAuditLog.mock.calls[0][0] as Record<string, unknown>).inputHash
    const h2 = (mockWriteAuditLog.mock.calls[1][0] as Record<string, unknown>).inputHash
    expect(h1).toBe(h2)
  })
})
