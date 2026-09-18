// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, POST } from "../route"
import { prisma } from "@/lib/prisma"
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
    campaign: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    brandKit: { findFirst: vi.fn() },
    industryPack: { findUnique: vi.fn() },
    product: { findMany: vi.fn() },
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

const campaign = vi.mocked(prisma.campaign, true)
const brandKit = vi.mocked(prisma.brandKit, true)
const industryPack = vi.mocked(prisma.industryPack, true)
const product = vi.mocked(prisma.product, true)

const CAMPAIGN_ROW = {
  id: "c-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  industryPackId: "ip-1",
  name: "夏季推广西域",
  description: null,
  businessGoal: "awareness",
  targetAudience: null,
  channels: [],
  locale: "US/en",
  budgetRange: null,
  deadline: null,
  productIds: ["p-1"],
  status: "DRAFT",
  version: 1,
  archivedAt: null,
  createdAt: new Date("2026-09-16T00:00:00Z"),
  updatedAt: new Date("2026-09-16T00:00:00Z"),
}

const BRANDKIT_ROW = { id: "bk-1", workspaceId: "ws-test-123", name: "测试品牌", archivedAt: null }
const PACK_ROW = { id: "ip-1", status: "active" }
const PRODUCT_ROW = { id: "p-1", workspaceId: "ws-test-123", brandKitId: "bk-1", name: "美容仪 Pro" }

function makeRequest(method: "GET" | "POST", body?: unknown, query = ""): Request {
  return new Request(`http://localhost/api/growth/campaigns${query}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe("GET /api/growth/campaigns", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    campaign.findMany.mockResolvedValue([CAMPAIGN_ROW] as never)
  })

  it("默认排除 ARCHIVED，强制 workspaceId 隔离", async () => {
    const res = await GET(makeRequest("GET"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.campaigns).toHaveLength(1)
    expect(campaign.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", status: { not: "ARCHIVED" } },
      orderBy: { createdAt: "desc" },
    })
  })

  it("status 与 includeArchived 查询参数透传服务层", async () => {
    const res = await GET(makeRequest("GET", undefined, "?status=PLANNED&includeArchived=true"))

    expect(res.status).toBe(200)
    expect(campaign.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", status: "PLANNED" },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("POST /api/growth/campaigns", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
    industryPack.findUnique.mockResolvedValue(PACK_ROW as never)
    product.findMany.mockResolvedValue([PRODUCT_ROW] as never)
    campaign.create.mockResolvedValue(CAMPAIGN_ROW as never)
  })

  const VALID_BODY = {
    brandKitId: "bk-1",
    industryPackId: "ip-1",
    name: "夏季推广西域",
    businessGoal: "awareness",
    productIds: ["p-1"],
  }

  it("创建成功返回 201，落库初始状态 DRAFT", async () => {
    const res = await POST(makeRequest("POST", VALID_BODY))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.campaign.name).toBe("夏季推广西域")
    const data = campaign.create.mock.calls[0][0].data
    expect(data.workspaceId).toBe("ws-test-123")
    expect(data.status).toBe("DRAFT")
    expect(data.productIds).toEqual(["p-1"])
  })

  it("brandKitId 缺失 → 400，服务层零触达", async () => {
    const res = await POST(makeRequest("POST", { name: "缺 brandKitId", businessGoal: "awareness", productIds: ["p-1"] }))

    expect(res.status).toBe(400)
    expect(brandKit.findFirst).not.toHaveBeenCalled()
    expect(campaign.create).not.toHaveBeenCalled()
  })

  it("productIds 空数组 → 400（Campaign 必须关联至少一个 Product）", async () => {
    const res = await POST(makeRequest("POST", { ...VALID_BODY, productIds: [] }))

    expect(res.status).toBe(400)
    expect(campaign.create).not.toHaveBeenCalled()
  })

  it("businessGoal 非法值 → 400", async () => {
    const res = await POST(makeRequest("POST", { ...VALID_BODY, businessGoal: "viral" }))

    expect(res.status).toBe(400)
    expect(campaign.create).not.toHaveBeenCalled()
  })

  it("VIEWER 角色无写权限 → 403 RBAC_DENIED，拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await POST(makeRequest("POST", VALID_BODY))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toBe("RBAC_DENIED")
    expect(campaign.create).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})
