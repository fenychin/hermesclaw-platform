// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, PATCH } from "../route"
import { prisma } from "@/lib/prisma"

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

const PRODUCT_ROW = { id: "p-1", workspaceId: "ws-test-123", brandKitId: "bk-1", name: "美容仪 Pro" }

function makeRequest(method: "GET" | "PATCH", body?: unknown): Request {
  return new Request(`http://localhost/api/growth/campaigns/c-1`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

const routeContext = { params: Promise.resolve({ id: "c-1" }) }

describe("GET /api/growth/campaigns/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("返回战役详情，查询强制 workspaceId 隔离", async () => {
    campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)

    const res = await GET(makeRequest("GET"), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.campaign.id).toBe("c-1")
    expect(campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "c-1", workspaceId: "ws-test-123" },
    })
  })

  it("战役不存在 → 404 CAMPAIGN_NOT_FOUND", async () => {
    campaign.findFirst.mockResolvedValue(null as never)

    const res = await GET(makeRequest("GET"), routeContext)
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.success).toBe(false)
    expect(body.code).toBe("CAMPAIGN_NOT_FOUND")
  })
})

describe("PATCH /api/growth/campaigns/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    campaign.update.mockResolvedValue({ ...CAMPAIGN_ROW, name: "改名后的战役", version: 2 } as never)
  })

  it("合法编辑返回 200，version 乐观递增", async () => {
    const res = await PATCH(makeRequest("PATCH", { name: "改名后的战役" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.campaign.name).toBe("改名后的战役")
    expect(campaign.update).toHaveBeenCalledWith({
      where: { id: "c-1" },
      data: expect.objectContaining({ name: "改名后的战役", version: { increment: 1 } }),
    })
  })

  it("productIds 变更触发商品可用性校验", async () => {
    product.findMany.mockResolvedValue([PRODUCT_ROW] as never)

    await PATCH(makeRequest("PATCH", { productIds: ["p-1"] }), routeContext)

    expect(product.findMany).toHaveBeenCalled()
    expect(campaign.update).toHaveBeenCalled()
  })

  it("空 PATCH 体 → 400 CAMPAIGN_INPUT_INVALID，服务层零触达", async () => {
    const res = await PATCH(makeRequest("PATCH", {}), routeContext)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.code).toBe("CAMPAIGN_INPUT_INVALID")
    expect(campaign.findFirst).not.toHaveBeenCalled()
    expect(campaign.update).not.toHaveBeenCalled()
  })
})
