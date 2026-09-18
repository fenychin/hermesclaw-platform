// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, POST } from "../route"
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
const brandKit = vi.mocked(prisma.brandKit, true)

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

function makeRequest(method: "GET" | "POST", body?: unknown, query = ""): Request {
  return new Request(`http://localhost/api/content-factory/assets${query}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe("GET /api/content-factory/assets", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    asset.findMany.mockResolvedValue([ASSET_ROW] as never)
  })

  it("返回未归档 Asset 列表，查询强制 workspaceId 隔离", async () => {
    const res = await GET(makeRequest("GET"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data).toHaveLength(1)
    expect(body.data[0].fileName).toBe("hero-banner.png")
    expect(asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null },
      orderBy: { createdAt: "desc" },
    })
  })

  it("brandKitId 查询参数必须透传到服务层（BrandKit 下查看关联资产）", async () => {
    const res = await GET(makeRequest("GET", undefined, "?brandKitId=bk-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null, brandKitId: "bk-1" },
      orderBy: { createdAt: "desc" },
    })
  })

  it("productId 查询参数必须透传到服务层（Product 下查看关联资产）", async () => {
    await GET(makeRequest("GET", undefined, "?productId=p-1"))

    expect(asset.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null, productId: "p-1" },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("POST /api/content-factory/assets", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.findFirst.mockResolvedValue({
      id: "bk-1",
      workspaceId: "ws-test-123",
      archivedAt: null,
    } as never)
    asset.create.mockResolvedValue(ASSET_ROW as never)
  })

  it("创建成功返回 201，绑定当前 workspace，licenseStatus 默认 undecided", async () => {
    const res = await POST(
      makeRequest("POST", { fileName: "hero-banner.png", brandKitId: "bk-1" })
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.fileName).toBe("hero-banner.png")
    const data = asset.create.mock.calls[0][0].data
    expect(data.workspaceId).toBe("ws-test-123")
    expect(data.licenseStatus).toBe("undecided")
  })

  it("创建成功必须记录 GROWTH_ASSET_UPLOAD 审计事件", async () => {
    const res = await POST(makeRequest("POST", { fileName: "hero-banner.png" }))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(recordContentFactoryAudit).toHaveBeenCalledTimes(1)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.asset.upload",
        entityType: "asset",
        entityId: "a-1",
      })
    )
    void body
  })

  it("fileName 缺失 → 400，不产生写操作、不留业务审计", async () => {
    const res = await POST(makeRequest("POST", { purpose: "缺文件名" }))

    expect(res.status).toBe(400)
    expect(asset.create).not.toHaveBeenCalled()
    expect(recordContentFactoryAudit).not.toHaveBeenCalled()
  })

  it("licenseStatus 非法值 → 400", async () => {
    const res = await POST(
      makeRequest("POST", { fileName: "a.png", licenseStatus: "maybe" })
    )

    expect(res.status).toBe(400)
    expect(asset.create).not.toHaveBeenCalled()
  })

  it("brandKitId 指向不存在的品牌 → 404，不产生写操作", async () => {
    brandKit.findFirst.mockResolvedValue(null)

    const res = await POST(
      makeRequest("POST", { fileName: "a.png", brandKitId: "bk-404" })
    )

    expect(res.status).toBe(404)
    expect(asset.create).not.toHaveBeenCalled()
    expect(recordContentFactoryAudit).not.toHaveBeenCalled()
  })

  it("MEMBER 角色无编辑权限 → 403 RBAC_DENIED，且拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await POST(makeRequest("POST", { fileName: "a.png" }))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error).toBe("RBAC_DENIED")
    expect(asset.create).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})
