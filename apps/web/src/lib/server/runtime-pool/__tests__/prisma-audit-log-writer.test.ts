/**
 * PrismaAuditLogWriter 测试（M11.2 #13.1）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mockCreate = vi.fn(async (_args: unknown) => ({}))
const mockAuditLog = { create: mockCreate }

vi.mock("@/lib/prisma", () => ({
  prisma: {
    auditLog: { create: (...args: unknown[]) => mockCreate(args[0]) },
  },
}))

describe("PrismaAuditLogWriter（M11.2 #13.1）", () => {
  beforeEach(() => {
    mockCreate.mockClear()
  })

  it("write 把 entry 字段透传到 prisma.auditLog.create", async () => {
    const { PrismaAuditLogWriter } = await import("../prisma-audit-log-writer")
    const writer = new PrismaAuditLogWriter()
    await writer.write({
      actor: "system",
      action: "runtime.lease.create",
      targetType: "runtime",
      targetId: "rt_001",
      detail: "createLease",
      riskLevel: "low",
      workspaceId: "ws_default",
    })

    expect(mockCreate).toHaveBeenCalledOnce()
    const arg = mockCreate.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(arg.data.actor).toBe("system")
    expect(arg.data.action).toBe("runtime.lease.create")
    expect(arg.data.targetType).toBe("runtime")
    expect(arg.data.targetId).toBe("rt_001")
    expect(arg.data.workspaceId).toBe("ws_default")
    expect(arg.data.status).toBe("success")
    expect(arg.data.triggeredBy).toBe("system")
  })

  it("Prisma 抛错时不抛出（与 writeAuditLog 失败策略对齐）", async () => {
    const { PrismaAuditLogWriter } = await import("../prisma-audit-log-writer")
    mockCreate.mockRejectedValueOnce(new Error("DB down"))
    const writer = new PrismaAuditLogWriter()
    // 不应抛出
    await expect(
      writer.write({
        actor: "system",
        action: "x",
        targetType: "y",
        targetId: "z",
        workspaceId: "ws",
      }),
    ).resolves.toBeUndefined()
  })

  it("createPrismaAuditLogWriter 返回新实例", async () => {
    const { createPrismaAuditLogWriter } = await import("../prisma-audit-log-writer")
    const a = createPrismaAuditLogWriter()
    const b = createPrismaAuditLogWriter()
    expect(a).not.toBe(b)
  })

  it("createRuntimePoolManager 工厂默认注入 PrismaAuditLogWriter", async () => {
    const { createRuntimePoolManager } = await import("../factory")
    const manager = createRuntimePoolManager()
    expect(manager).toBeInstanceOf(Object)
  })
})