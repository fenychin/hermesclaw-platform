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
    product: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    brandKit: {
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

const product = vi.mocked(prisma.product, true)
const brandKit = vi.mocked(prisma.brandKit, true)

const ACTIVE_BRANDKIT = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  name: "测试品牌",
  archivedAt: null,
}

const PRODUCT_ROW = {
  id: "p-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  name: "美容仪 Pro",
  sku: "SKU-001",
  category: "美妆器械",
  productUrl: null,
  priceRange: "$199-$299",
  sellingPoints: ["家用射频"],
  targetUsers: ["25-40 女性"],
  useCases: ["日常护肤"],
  cta: "立即抢购",
  regionLanguage: "US/en",
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

function makeRequest(method: "GET" | "POST", body?: unknown, query = ""): Request {
  return new Request(`http://localhost/api/content-factory/products${query}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe("GET /api/content-factory/products", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    product.findMany.mockResolvedValue([PRODUCT_ROW] as never)
  })

  it("返回未归档 Product 列表，查询强制 workspaceId 隔离", async () => {
    const res = await GET(makeRequest("GET"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data).toHaveLength(1)
    expect(body.data[0].name).toBe("美容仪 Pro")
    expect(product.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null },
      orderBy: { createdAt: "desc" },
    })
  })

  it("brandKitId 查询参数必须透传到服务层（BrandKit 下查看关联产品）", async () => {
    const res = await GET(makeRequest("GET", undefined, "?brandKitId=bk-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(product.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null, brandKitId: "bk-1" },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("POST /api/content-factory/products", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.findFirst.mockResolvedValue(ACTIVE_BRANDKIT as never)
    product.create.mockResolvedValue(PRODUCT_ROW as never)
  })

  it("创建成功返回 201，绑定当前 workspace 与 brandKitId", async () => {
    const res = await POST(
      makeRequest("POST", { brandKitId: "bk-1", name: "美容仪 Pro", priceRange: "$199-$299" })
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.name).toBe("美容仪 Pro")
    const data = product.create.mock.calls[0][0].data
    expect(data.workspaceId).toBe("ws-test-123")
    expect(data.brandKitId).toBe("bk-1")
  })

  it("创建成功必须记录 GROWTH_PRODUCT_CREATE 审计事件", async () => {
    const res = await POST(makeRequest("POST", { brandKitId: "bk-1", name: "美容仪 Pro" }))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(recordContentFactoryAudit).toHaveBeenCalledTimes(1)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.product.create",
        entityType: "product",
        entityId: "p-1",
      })
    )
    void body
  })

  it("brandKitId 缺失 → 400，不产生写操作、不留业务审计（Product 不能脱离 BrandKit 存在）", async () => {
    const res = await POST(makeRequest("POST", { name: "缺 brandKitId" }))

    expect(res.status).toBe(400)
    expect(brandKit.findFirst).not.toHaveBeenCalled()
    expect(product.create).not.toHaveBeenCalled()
    expect(recordContentFactoryAudit).not.toHaveBeenCalled()
  })

  it("name 缺失 → 400，不产生写操作", async () => {
    const res = await POST(makeRequest("POST", { brandKitId: "bk-1", priceRange: "$9-$19" }))

    expect(res.status).toBe(400)
    expect(product.create).not.toHaveBeenCalled()
  })

  it("非法字段类型（sellingPoints 非数组）→ 400", async () => {
    const res = await POST(
      makeRequest("POST", { brandKitId: "bk-1", name: "美容仪 Pro", sellingPoints: "家用射频" })
    )

    expect(res.status).toBe(400)
    expect(product.create).not.toHaveBeenCalled()
  })

  it("MEMBER 角色无编辑权限 → 403 RBAC_DENIED，且拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await POST(makeRequest("POST", { brandKitId: "bk-1", name: "美容仪 Pro" }))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error).toBe("RBAC_DENIED")
    expect(product.create).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})
