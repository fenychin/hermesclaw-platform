// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET } from "../route"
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
    creativeBrief: { findMany: vi.fn() },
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

const creativeBrief = vi.mocked(prisma.creativeBrief, true)

const BRIEF_ROW = {
  id: "b-1",
  workspaceId: "ws-test-123",
  campaignId: "c-1",
  briefNo: 1,
  status: "draft",
  creativeAngle: "真人口播场景",
  version: 1,
}

function makeRequest(): Request {
  return new Request(`http://localhost/api/growth/campaigns/c-1/briefs`, { method: "GET" })
}

const routeContext = { params: Promise.resolve({ id: "c-1" }) }

describe("GET /api/growth/campaigns/[id]/briefs", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("返回战役下全部草案，campaignId 透传并按 briefNo 升序", async () => {
    creativeBrief.findMany.mockResolvedValue([BRIEF_ROW] as never)

    const res = await GET(makeRequest(), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.briefs).toHaveLength(1)
    expect(body.data.briefs[0].creativeAngle).toBe("真人口播场景")
    expect(creativeBrief.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-test-123", campaignId: "c-1" },
      orderBy: { briefNo: "asc" },
    })
  })

  it("战役无草案 → 200 空数组", async () => {
    creativeBrief.findMany.mockResolvedValue([] as never)

    const res = await GET(makeRequest(), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.briefs).toEqual([])
  })
})
