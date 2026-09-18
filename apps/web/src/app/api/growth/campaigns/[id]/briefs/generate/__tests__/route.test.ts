// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import { generateBriefs } from "@/lib/server/content-factory/strategy-service"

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

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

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

vi.mock("@/lib/server/content-factory/strategy-service", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/server/content-factory/strategy-service")
  >()
  return { ...actual, generateBriefs: vi.fn() }
})

const GENERATE_RESULT = {
  status: "generated" as const,
  briefs: [
    { id: "b-1", briefNo: 1, creativeAngle: "角度一" },
    { id: "b-2", briefNo: 2, creativeAngle: "角度二" },
    { id: "b-3", briefNo: 3, creativeAngle: "角度三" },
  ],
}

function makeRequest(body?: unknown): Request {
  return new Request(`http://localhost/api/growth/campaigns/c-1/briefs/generate`, {
    method: "POST",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

const routeContext = { params: Promise.resolve({ id: "c-1" }) }

describe("POST /api/growth/campaigns/[id]/briefs/generate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(generateBriefs).mockResolvedValue(GENERATE_RESULT as never)
  })

  it("携带 hotSummary 生成 → 200，参数透传（workspaceId/campaignId/actorId/input）", async () => {
    const res = await POST(makeRequest({ hotSummary: "本周热点：早C晚A" }), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.result.status).toBe("generated")
    expect(body.data.result.briefs).toHaveLength(3)
    expect(generateBriefs).toHaveBeenCalledWith("ws-test-123", "c-1", "u-test-123", {
      hotSummary: "本周热点：早C晚A",
    })
  })

  it("空 body → 兜底空对象透传（全部入参可选）", async () => {
    const res = await POST(makeRequest(), routeContext)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(generateBriefs).toHaveBeenCalledWith("ws-test-123", "c-1", "u-test-123", {})
  })

  it("战役状态不可生成 → 服务层异常码透传 400", async () => {
    const { AppException } = await import("@/lib/server/exceptions")
    vi.mocked(generateBriefs).mockRejectedValue(
      new AppException("CAMPAIGN_NOT_GENERATABLE", "Campaign 当前状态 IN_PRODUCTION 不允许生成 Brief", 400)
    )

    const res = await POST(makeRequest({}), routeContext)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(body.code).toBe("CAMPAIGN_NOT_GENERATABLE")
  })
})
