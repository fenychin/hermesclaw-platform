// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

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

const mockCheckpointFindFirst = vi.fn()
const mockCheckpointUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findFirst: (...args: unknown[]) => mockCheckpointFindFirst(...args),
      update: (...args: unknown[]) => mockCheckpointUpdate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
}))

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/search/handoff/search-abc/resolve", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

describe("POST /api/search/handoff/[id]/resolve", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("找不到 checkpoint 时返回 404", async () => {
    mockCheckpointFindFirst.mockResolvedValue(null)
    const res = await POST(makeRequest({ decision: "approved" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(404)
  })

  it("合法 approved 决策落库并返回 success", async () => {
    mockCheckpointFindFirst.mockResolvedValue({
      id: "cp-row-1",
      checkpointId: "cp-abc",
      decision: "pending",
      workflowRunId: "run-1",
    })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(makeRequest({ decision: "approved" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.decision).toBe("approved")
    expect(mockCheckpointUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cp-row-1" },
        data: expect.objectContaining({ decision: "approved" }),
      }),
    )
  })

  it("重复 resolve 已在终态的 checkpoint 返回 409", async () => {
    mockCheckpointFindFirst.mockResolvedValue({
      id: "cp-row-1",
      checkpointId: "cp-abc",
      decision: "approved",
      workflowRunId: "run-1",
    })
    const res = await POST(makeRequest({ decision: "rejected" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(409)
  })

  it("非法 decision 返回 400", async () => {
    const res = await POST(makeRequest({ decision: "weird" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(400)
  })
})
