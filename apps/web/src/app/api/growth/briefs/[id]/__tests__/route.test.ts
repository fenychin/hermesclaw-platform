// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { GET, PATCH } from "../route"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"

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
    creativeBrief: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    campaign: { findFirst: vi.fn() },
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
const campaign = vi.mocked(prisma.campaign, true)

const BRIEF_ROW = {
  id: "b-1",
  workspaceId: "ws-test-123",
  campaignId: "c-1",
  briefNo: 1,
  status: "draft",
  creativeAngle: "真人口播场景",
  hook: null,
  keyMessage: null,
  proof: null,
  cta: null,
  riskNotes: null,
  channelSpec: {},
  version: 1,
}

const CAMPAIGN_ROW = {
  id: "c-1",
  workspaceId: "ws-test-123",
  status: "PLANNED",
}

function makeRequest(method: "GET" | "PATCH", body?: unknown): Request {
  return new Request(`http://localhost/api/growth/briefs/b-1`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

const routeContext = { params: Promise.resolve({ id: "b-1" }) }

describe("GET /api/growth/briefs/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("返回草案详情，查询强制 workspaceId 隔离", async () => {
    creativeBrief.findFirst.mockResolvedValue(BRIEF_ROW as never)

    const res = await GET(makeRequest("GET"), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.brief.id).toBe("b-1")
    expect(creativeBrief.findFirst).toHaveBeenCalledWith({
      where: { id: "b-1", workspaceId: "ws-test-123" },
    })
  })

  it("草案不存在 → 404 BRIEF_NOT_FOUND", async () => {
    creativeBrief.findFirst.mockResolvedValue(null as never)

    const res = await GET(makeRequest("GET"), routeContext)
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.code).toBe("BRIEF_NOT_FOUND")
  })
})

describe("PATCH /api/growth/briefs/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    creativeBrief.findFirst.mockResolvedValue(BRIEF_ROW as never)
    campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    creativeBrief.update.mockResolvedValue({
      ...BRIEF_ROW,
      creativeAngle: "伪纪录开箱场景",
      version: 2,
    } as never)
  })

  it("draft 状态合法编辑 → 200，version 乐观递增 + growth.brief.update 审计", async () => {
    const res = await PATCH(
      makeRequest("PATCH", { creativeAngle: "伪纪录开箱场景", hook: "前 3 秒反转" }),
      routeContext
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.brief.creativeAngle).toBe("伪纪录开箱场景")
    expect(creativeBrief.update).toHaveBeenCalledWith({
      where: { id: "b-1" },
      data: expect.objectContaining({
        creativeAngle: "伪纪录开箱场景",
        hook: "前 3 秒反转",
        version: { increment: 1 },
      }),
    })
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.brief.update",
        entityType: "brief",
        entityId: "b-1",
      })
    )
  })

  it("空 PATCH 体 → 400 BRIEF_INPUT_INVALID，服务层零触达", async () => {
    const res = await PATCH(makeRequest("PATCH", {}), routeContext)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.code).toBe("BRIEF_INPUT_INVALID")
    expect(creativeBrief.findFirst).not.toHaveBeenCalled()
    expect(creativeBrief.update).not.toHaveBeenCalled()
  })
})
