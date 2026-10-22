// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, PATCH, DELETE } from "../route"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import { writeAuditLog } from "@/lib/server/audit"
import { hasMinRole } from "@/lib/workspace"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandKit: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

vi.mock("@/lib/server/content-factory/audit", () => ({
  recordContentFactoryAudit: vi.fn().mockResolvedValue(undefined),
  computeInputHash: vi.fn().mockReturnValue("hash-stub"),
}))

const brandKit = vi.mocked(prisma.brandKit, true)

const ACTIVE_ROW = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  name: "测试品牌",
  description: "海外美妆品牌",
  targetMarkets: ["US", "DE"],
  toneOfVoice: "professional",
  primaryColor: "#1A73E8",
  secondaryColor: "#F5F5F5",
  logoUrl: null,
  disallowedTerms: ["最便宜"],
  sensitiveClaims: null,
  complianceNotes: null,
  defaultLocale: "zh-CN",
  version: 1,
  archivedAt: null,
  subtitleStyle: {},
  watermark: null,
  intro: null,
  outro: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

function makeRequest(method: string, body?: unknown): Request {
  return new Request(`http://localhost/api/content-factory/brand-kits/bk-1`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function makeRouteContext() {
  return { params: Promise.resolve({ id: "bk-1" }) }
}

describe("GET /api/content-factory/brand-kits/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
  })

  it("详情查询必须 id + workspaceId 双重隔离", async () => {
    brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)

    const res = await GET(makeRequest("GET"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.id).toBe("bk-1")
    expect(brandKit.findFirst).toHaveBeenCalledWith({
      where: { id: "bk-1", workspaceId: "ws-test-123" },
    })
  })

  it("不存在或跨 workspace → 404 BRANDKIT_NOT_FOUND", async () => {
    brandKit.findFirst.mockResolvedValue(null)

    const res = await GET(makeRequest("GET"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.success).toBe(false)
    expect(body.code).toBe("BRANDKIT_NOT_FOUND")
  })
})

describe("PATCH /api/content-factory/brand-kits/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)
    brandKit.update.mockResolvedValue({ ...ACTIVE_ROW, name: "新名字", version: 2 } as never)
  })

  it("更新成功返回 200，version 乐观递增", async () => {
    const res = await PATCH(makeRequest("PATCH", { name: "新名字" }), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.version).toBe(2)
    expect(brandKit.update).toHaveBeenCalledWith({
      where: { id: "bk-1" },
      data: expect.objectContaining({ name: "新名字", version: { increment: 1 } }),
    })
  })

  it("更新成功必须记录 GROWTH_BRANDKIT_UPDATE 审计事件", async () => {
    await PATCH(makeRequest("PATCH", { name: "新名字" }), makeRouteContext())

    expect(recordContentFactoryAudit).toHaveBeenCalledTimes(1)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.brandkit.update",
        entityType: "brandKit",
        entityId: "bk-1",
      })
    )
  })

  it("空 PATCH body → 400", async () => {
    const res = await PATCH(makeRequest("PATCH", {}), makeRouteContext())

    expect(res.status).toBe(400)
    expect(brandKit.update).not.toHaveBeenCalled()
  })

  it("已归档 BrandKit 禁止编辑 → 409 BRANDKIT_ARCHIVED", async () => {
    brandKit.findFirst.mockResolvedValue({ ...ACTIVE_ROW, archivedAt: new Date() } as never)

    const res = await PATCH(makeRequest("PATCH", { name: "新名字" }), makeRouteContext())

    expect(res.status).toBe(409)
    expect(brandKit.update).not.toHaveBeenCalled()
  })

  it("MEMBER 角色无编辑权限 → 403，拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await PATCH(makeRequest("PATCH", { name: "新名字" }), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("RBAC_DENIED")
    expect(brandKit.update).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})

describe("DELETE /api/content-factory/brand-kits/[id]（归档语义）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.findFirst.mockResolvedValue(ACTIVE_ROW as never)
    brandKit.update.mockResolvedValue({ ...ACTIVE_ROW, archivedAt: new Date() } as never)
  })

  it("DELETE = 软删除：只写 archivedAt，绝不调用 prisma.brandKit.delete", async () => {
    const res = await DELETE(makeRequest("DELETE"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(brandKit.update).toHaveBeenCalledWith({
      where: { id: "bk-1" },
      data: { archivedAt: expect.any(Date) },
    })
    expect(brandKit.delete).not.toHaveBeenCalled()
    expect(body.success).toBe(true)
  })

  it("归档必须记录 GROWTH_BRANDKIT_ARCHIVE 审计事件", async () => {
    await DELETE(makeRequest("DELETE"), makeRouteContext())

    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.brandkit.archive",
        entityType: "brandKit",
        entityId: "bk-1",
      })
    )
  })

  it("重复归档幂等：返回 200 且无第二次写", async () => {
    const archivedRow = { ...ACTIVE_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
    brandKit.findFirst.mockResolvedValue(archivedRow as never)

    const res = await DELETE(makeRequest("DELETE"), makeRouteContext())

    expect(res.status).toBe(200)
    expect(brandKit.update).not.toHaveBeenCalled()
  })
})
