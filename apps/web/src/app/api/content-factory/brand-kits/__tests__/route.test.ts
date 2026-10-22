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
  primaryColor: null,
  secondaryColor: null,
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

function makeRequest(method: "GET" | "POST", body?: unknown): Request {
  return new Request("http://localhost/api/content-factory/brand-kits", {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe("GET /api/content-factory/brand-kits", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    brandKit.findMany.mockResolvedValue([ACTIVE_ROW] as never)
  })

  it("返回未归档 BrandKit 列表，查询强制 workspaceId 隔离", async () => {
    const res = await GET(makeRequest("GET"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data).toHaveLength(1)
    expect(body.data[0].name).toBe("测试品牌")
    expect(brandKit.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", archivedAt: null },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("POST /api/content-factory/brand-kits", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasMinRole).mockReturnValue(true)
    brandKit.create.mockResolvedValue(ACTIVE_ROW as never)
  })

  it("创建成功返回 201，绑定当前 workspace", async () => {
    const res = await POST(
      makeRequest("POST", { name: "测试品牌", description: "海外美妆品牌", defaultLocale: "zh-CN" })
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.name).toBe("测试品牌")
    const data = brandKit.create.mock.calls[0][0].data
    expect(data.workspaceId).toBe("ws-test-123")
  })

  it("创建成功必须记录 GROWTH_BRANDKIT_CREATE 审计事件", async () => {
    const res = await POST(makeRequest("POST", { name: "测试品牌" }))
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(recordContentFactoryAudit).toHaveBeenCalledTimes(1)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.brandkit.create",
        entityType: "brandKit",
        entityId: "bk-1",
      })
    )
    void body
  })

  it("name 缺失 → 400，不产生写操作、不留业务审计", async () => {
    const res = await POST(makeRequest("POST", { description: "缺 name" }))

    expect(res.status).toBe(400)
    expect(brandKit.create).not.toHaveBeenCalled()
    expect(recordContentFactoryAudit).not.toHaveBeenCalled()
  })

  it("非法字段类型（targetMarkets 非数组）→ 400", async () => {
    const res = await POST(makeRequest("POST", { name: "测试品牌", targetMarkets: "US" }))

    expect(res.status).toBe(400)
    expect(brandKit.create).not.toHaveBeenCalled()
  })

  it("MEMBER 角色无编辑权限 → 403 RBAC_DENIED，且拒绝留痕", async () => {
    vi.mocked(hasMinRole).mockReturnValue(false)

    const res = await POST(makeRequest("POST", { name: "测试品牌" }))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error).toBe("RBAC_DENIED")
    expect(brandKit.create).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "RBAC_DENIED" })
    )
  })
})
