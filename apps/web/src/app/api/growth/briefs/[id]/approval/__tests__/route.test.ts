// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import { createBriefDecisionCheckpoint } from "@/lib/server/content-factory/brief-approval-service"
import { AppException } from "@/lib/server/exceptions"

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

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

vi.mock("@/lib/server/content-factory/brief-approval-service", () => ({
  createBriefDecisionCheckpoint: vi.fn(),
  decideBriefViaApproval: vi.fn(),
}))

const CHECKPOINT = {
  checkpointId: "acp-brief-b-1",
  status: "pending",
  triggerReason: "brief.decision.review",
  riskLevel: "medium",
  automationLevel: "L2",
}

function makeRequest(): Request {
  return new Request(`http://localhost/api/growth/briefs/b-1/approval`, { method: "POST" })
}

const routeContext = { params: Promise.resolve({ id: "b-1" }) }

describe("POST /api/growth/briefs/[id]/approval", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("发起裁决审批点 → 201，参数透传（workspaceId/briefId/creator）", async () => {
    vi.mocked(createBriefDecisionCheckpoint).mockResolvedValue(CHECKPOINT as never)

    const res = await POST(makeRequest(), routeContext)
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.success).toBe(true)
    expect(body.data.checkpoint.checkpointId).toBe("acp-brief-b-1")
    expect(body.data.checkpoint.status).toBe("pending")
    expect(createBriefDecisionCheckpoint).toHaveBeenCalledWith(
      "ws-test-123",
      "b-1",
      "u-test-123"
    )
  })

  it("Brief 已裁决 → 服务层 409 透传", async () => {
    vi.mocked(createBriefDecisionCheckpoint).mockRejectedValue(
      new AppException("BRIEF_ALREADY_DECIDED", "CreativeBrief 当前状态 approved，无需再次发起裁决", 409)
    )

    const res = await POST(makeRequest(), routeContext)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.success).toBe(false)
    expect(body.code).toBe("BRIEF_ALREADY_DECIDED")
  })
})
