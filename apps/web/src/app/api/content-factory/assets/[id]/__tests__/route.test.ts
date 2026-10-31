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
    asset: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    brandKit: {
      findFirst: vi.fn(),
    },
    product: {
      findFirst: vi.fn(),
    },
    // DELETE 归档后级联清理媒体收藏（数据闭环），避免收藏 tab 残留死链
    studioMediaFavorite: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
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

const asset = vi.mocked(prisma.asset, true)

const ASSET_ROW = {
  id: "a-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  productId: null,
  fileName: "hero-banner.png",
  fileType: "image/png",
  fileSize: 204800,
  fileUrl: "/uploads/hero-banner.png",
  purpose: "封面主图",
  source: "官方设计包",
  licenseStatus: "undecided",
  licenseNote: null,
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

function makeRequest(method: string, body?: unknown): Request {
  return new Request(`http://localhost/api/content-factory/assets/a-1`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function makeRouteContext() {
  return { params: Promise.resolve({ id: "a-1" }) }
}

describe("GET /api/content-factory/assets/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
  })

  it("详情查询必须 id + workspaceId 双重隔离", async () => {
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)

    const res = await GET(makeRequest("GET"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.id).toBe("a-1")
    expect(asset.findFirst).toHaveBeenCalledWith({
      where: { id: "a-1", workspaceId: "ws-test-123" },
    })
  })

  it("不存在或跨 workspace → 404 ASSET_NOT_FOUND", async () => {
    asset.findFirst.mockResolvedValue(null)

    const res = await GET(makeRequest("GET"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.success).toBe(false)
    expect(body.code).toBe("ASSET_NOT_FOUND")
  })
})

describe("PATCH /api/content-factory/assets/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    asset.update.mockResolvedValue({
      ...ASSET_ROW,
      licenseStatus: "declared",
      licenseNote: "已补充授权凭证",
      version: 2,
    } as never)
  })

  it("授权声明更新成功返回 200，version 乐观递增", async () => {
    const res = await PATCH(
      makeRequest("PATCH", { licenseStatus: "declared", licenseNote: "已补充授权凭证" }),
      makeRouteContext()
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.licenseStatus).toBe("declared")
    expect(asset.update).toHaveBeenCalledWith({
      where: { id: "a-1" },
      data: expect.objectContaining({
        licenseStatus: "declared",
        version: { increment: 1 },
      }),
    })
  })

  it("更新成功必须记录 GROWTH_ASSET_UPDATE 审计事件", async () => {
    await PATCH(
      makeRequest("PATCH", { licenseStatus: "declared" }),
      makeRouteContext()
    )

    expect(recordContentFactoryAudit).toHaveBeenCalledTimes(1)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.asset.update",
        entityType: "asset",
        entityId: "a-1",
      })
    )
  })

  it("空 PATCH body → 400", async () => {
    const res = await PATCH(makeRequest("PATCH", {}), makeRouteContext())

    expect(res.status).toBe(400)
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("licenseStatus 非法值 → 400", async () => {
    const res = await PATCH(makeRequest("PATCH", { licenseStatus: "maybe" }), makeRouteContext())

    expect(res.status).toBe(400)
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("已归档 Asset 禁止编辑 → 409 ASSET_ARCHIVED", async () => {
    asset.findFirst.mockResolvedValue({ ...ASSET_ROW, archivedAt: new Date() } as never)

    const res = await PATCH(makeRequest("PATCH", { purpose: "新用途" }), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.code).toBe("ASSET_ARCHIVED")
    expect(asset.update).not.toHaveBeenCalled()
  })

  it("MEMBER 角色无编辑权限 → 403，拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await PATCH(makeRequest("PATCH", { purpose: "新用途" }), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("RBAC_DENIED")
    expect(asset.update).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})

describe("DELETE /api/content-factory/assets/[id]（归档语义）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    asset.findFirst.mockResolvedValue(ASSET_ROW as never)
    asset.update.mockResolvedValue({ ...ASSET_ROW, archivedAt: new Date() } as never)
  })

  it("DELETE = 软删除：只写 archivedAt，绝不调用 prisma.asset.delete", async () => {
    const res = await DELETE(makeRequest("DELETE"), makeRouteContext())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(asset.update).toHaveBeenCalledWith({
      where: { id: "a-1" },
      data: { archivedAt: expect.any(Date) },
    })
    expect(asset.delete).not.toHaveBeenCalled()
    expect(body.success).toBe(true)
  })

  it("归档必须记录 GROWTH_ASSET_ARCHIVE 审计事件", async () => {
    await DELETE(makeRequest("DELETE"), makeRouteContext())

    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.asset.archive",
        entityType: "asset",
        entityId: "a-1",
      })
    )
  })

  it("重复归档幂等：返回 200 且无第二次写", async () => {
    const archivedRow = { ...ASSET_ROW, archivedAt: new Date("2026-09-16T01:00:00Z") }
    asset.findFirst.mockResolvedValue(archivedRow as never)

    const res = await DELETE(makeRequest("DELETE"), makeRouteContext())

    expect(res.status).toBe(200)
    expect(asset.update).not.toHaveBeenCalled()
  })
})
