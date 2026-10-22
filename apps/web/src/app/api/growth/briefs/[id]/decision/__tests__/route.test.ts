// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import { decideBriefViaApproval } from "@/lib/server/content-factory/brief-approval-service"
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

const DECIDED_CHECKPOINT = {
  checkpointId: "acp-brief-b-1",
  status: "decided",
  decision: "approved",
}

function makeRequest(body: unknown): Request {
  return new Request(`http://localhost/api/growth/briefs/b-1/decision`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

const routeContext = { params: Promise.resolve({ id: "b-1" }) }

describe("POST /api/growth/briefs/[id]/decision", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("approved 裁决 → 200，参数透传（workspaceId/briefId/actorId/decision）", async () => {
    vi.mocked(decideBriefViaApproval).mockResolvedValue(DECIDED_CHECKPOINT as never)

    const res = await POST(makeRequest({ decision: "approved" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.checkpoint.decision).toBe("approved")
    expect(decideBriefViaApproval).toHaveBeenCalledWith(
      "ws-test-123",
      "b-1",
      "u-test-123",
      "approved",
      undefined
    )
  })

  it("rejected 裁决携带 reason → 完整透传", async () => {
    vi.mocked(decideBriefViaApproval).mockResolvedValue({
      ...DECIDED_CHECKPOINT,
      decision: "rejected",
    } as never)

    const res = await POST(
      makeRequest({ decision: "rejected", reason: "角度与品牌调性不符" }),
      routeContext
    )

    expect(res.status).toBe(200)
    expect(decideBriefViaApproval).toHaveBeenCalledWith(
      "ws-test-123",
      "b-1",
      "u-test-123",
      "rejected",
      "角度与品牌调性不符"
    )
  })

  it("decision 非法值 → 400 BRIEF_DECISION_INPUT_INVALID", async () => {
    const res = await POST(makeRequest({ decision: "maybe" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.code).toBe("BRIEF_DECISION_INPUT_INVALID")
    expect(decideBriefViaApproval).not.toHaveBeenCalled()
  })

  it("审批点已决/过期/缺失 → 服务层异常码透传", async () => {
    vi.mocked(decideBriefViaApproval).mockRejectedValue(
      new AppException("BRIEF_ALREADY_DECIDED", "CreativeBrief 已裁决，不可重复裁决", 409)
    )

    const res = await POST(makeRequest({ decision: "approved" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.code).toBe("BRIEF_ALREADY_DECIDED")
  })
})
