// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import { assertTransition } from "@/lib/server/content-factory/campaign-state"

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
      findFirst: vi.fn(),
      update: vi.fn(),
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

vi.mock("@/lib/server/content-factory/campaign-state", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/server/content-factory/campaign-state")
  >()
  return { ...actual, assertTransition: vi.fn() }
})

const campaign = vi.mocked(prisma.campaign, true)

const CAMPAIGN_ROW = {
  id: "c-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  industryPackId: "ip-1",
  name: "夏季推广西域",
  status: "DRAFT",
  version: 1,
  archivedAt: null,
}

function makeRequest(body: unknown): Request {
  return new Request(`http://localhost/api/growth/campaigns/c-1/transition`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

const routeContext = { params: Promise.resolve({ id: "c-1" }) }

describe("POST /api/growth/campaigns/[id]/transition", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    campaign.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    campaign.update.mockResolvedValue({ ...CAMPAIGN_ROW, status: "PLANNED", version: 2 } as never)
  })

  it("合法流转返回 200，落 toStatus 并记录 growth.campaign.update 审计", async () => {
    const res = await POST(makeRequest({ toStatus: "PLANNED" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.campaign.status).toBe("PLANNED")
    expect(campaign.update).toHaveBeenCalledWith({
      where: { id: "c-1" },
      data: expect.objectContaining({ status: "PLANNED", version: { increment: 1 } }),
    })
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        action: "growth.campaign.update",
        entityId: "c-1",
        keyInput: { campaignId: "c-1", from: "DRAFT", to: "PLANNED" },
        riskLevel: "low",
      })
    )
  })

  it("toStatus 非法值 → 400 CAMPAIGN_INPUT_INVALID，状态机零触达", async () => {
    const res = await POST(makeRequest({ toStatus: "FLYING" }), routeContext)

    expect(res.status).toBe(400)
    expect(assertTransition).not.toHaveBeenCalled()
    expect(campaign.update).not.toHaveBeenCalled()
  })

  it("状态机拒绝 → 服务层异常码透传（非法跳转 medium 审计留痕）", async () => {
    const { AppException } = await import("@/lib/server/exceptions")
    vi.mocked(assertTransition).mockImplementation(() => {
      throw new AppException("CAMPAIGN_TRANSITION_INVALID", "非法跳转", 400)
    })

    const res = await POST(makeRequest({ toStatus: "IN_PRODUCTION" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(recordContentFactoryAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.campaign.update",
        metadata: expect.objectContaining({ rejected: true }),
        riskLevel: "medium",
      })
    )
    expect(campaign.update).not.toHaveBeenCalled()
  })
})
