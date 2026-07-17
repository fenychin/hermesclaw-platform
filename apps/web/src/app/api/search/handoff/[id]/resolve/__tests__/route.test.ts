// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

const mockCheckpointFindFirst = vi.fn()
const mockCheckpointUpdate = vi.fn()
const mockTaskFindFirst = vi.fn()
const mockTaskUpdate = vi.fn()
const mockTaskUpdateMany = vi.fn()
const mockEvidenceUpsert = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findFirst: (...args: unknown[]) => mockCheckpointFindFirst(...args),
      update: (...args: unknown[]) => mockCheckpointUpdate(...args),
    },
    searchTask: {
      findFirst: (...args: unknown[]) => mockTaskFindFirst(...args),
      update: (...args: unknown[]) => mockTaskUpdate(...args),
      updateMany: (...args: unknown[]) => mockTaskUpdateMany(...args),
    },
    searchEvidenceRecord: {
      upsert: (...args: unknown[]) => mockEvidenceUpsert(...args),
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

const stubCheckpoint = {
  id: "cp-row-1",
  checkpointId: "cp-abc",
  decision: "pending",
  workflowRunId: "run-1",
}

const stubTask = {
  id: "task-row-1",
  workspaceId: "ws-test-123",
  workflowRunId: "run-1",
  traceId: "trace-1",
  engineType: "general",
}

describe("POST /api/search/handoff/[id]/resolve — P2-2.1 非阻塞改造", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockTaskFindFirst.mockResolvedValue(stubTask)
    mockTaskUpdate.mockResolvedValue({})
    mockTaskUpdateMany.mockResolvedValue({ count: 1 })
    mockEvidenceUpsert.mockResolvedValue({})
  })

  it("找不到 checkpoint 时返回 404", async () => {
    mockCheckpointFindFirst.mockResolvedValue(null)
    const res = await POST(makeRequest({ decision: "approved" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(404)
  })

  it("合法 approved + capturedHtml → SearchEvidenceRecord upsert + SearchTask 改 succeeded", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const capturedHtml = "<html><body>用户已接管：示例正文</body></html>"
    const res = await POST(
      makeRequest({
        decision: "approved",
        capturedHtml,
        finalUrl: "https://example.com/resolved",
      }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.decision).toBe("approved")

    // checkpoint 更新
    expect(mockCheckpointUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cp-row-1" },
        data: expect.objectContaining({ decision: "approved" }),
      }),
    )

    // SearchEvidenceRecord upsert (captured HTML → resultSnippets 正常字段)
    expect(mockEvidenceUpsert).toHaveBeenCalledTimes(1)
    const upsertArgs = mockEvidenceUpsert.mock.calls[0]?.[0] as {
      create: { resultSnippets: string; sourceUrls: string }
    }
    const snippets = JSON.parse(upsertArgs.create.resultSnippets) as Array<{
      url: string
      title: string
      snippet: string
      sourceKind: string
      accessMode: string
    }>
    expect(snippets).toHaveLength(1)
    expect(snippets[0]?.snippet).toBe(capturedHtml.slice(0, 3000))
    expect(snippets[0]?.sourceKind).toBe("human-handoff")
    expect(snippets[0]?.accessMode).toBe("human-handoff")
    expect(JSON.parse(upsertArgs.create.sourceUrls)).toEqual(["https://example.com/resolved"])

    // SearchTask 改 succeeded
    expect(mockTaskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stubTask.id },
        data: expect.objectContaining({
          executionStatus: "succeeded",
          lastFailureReason: null,
        }),
      }),
    )
  })

  it("approved 但无 capturedHtml → SearchTask 改 failed (接受失败优于接受谎言)", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(
      makeRequest({ decision: "approved" }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    expect(res.status).toBe(200)

    // 不应 upsert evidence (无 captured content)
    expect(mockEvidenceUpsert).not.toHaveBeenCalled()

    // SearchTask 应被置为 failed (不是 succeeded, 也不是 handoff_pending)
    expect(mockTaskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stubTask.id },
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "browser_session_lost",
        }),
      }),
    )
  })

  it("rejected → SearchTask 改 failed (cancelled_by_user)", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(
      makeRequest({ decision: "rejected", note: "页面无法访问" }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    expect(res.status).toBe(200)

    // 不应 upsert evidence
    expect(mockEvidenceUpsert).not.toHaveBeenCalled()

    // SearchTask 应被置为 failed (用 updateMany, 因无 task.id 查询)
    expect(mockTaskUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: "search-abc", workspaceId: "ws-test-123" },
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "cancelled_by_user",
        }),
      }),
    )
  })

  it("重复 resolve 已在终态的 checkpoint 返回 409", async () => {
    mockCheckpointFindFirst.mockResolvedValue({
      ...stubCheckpoint,
      decision: "approved",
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

  // P2-3.1: inline 接管 - 「继续尝试」分支
  it("continue 无 capturedHtml → SearchTask 改 succeeded + 写 continue_accepted 审计", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(
      makeRequest({ decision: "continue" }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.decision).toBe("continue")

    // checkpoint 标 continue (不标 expired)
    expect(mockCheckpointUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cp-row-1" },
        data: expect.objectContaining({ decision: "continue" }),
      }),
    )

    // 无 capturedHtml 不应 upsert evidence
    expect(mockEvidenceUpsert).not.toHaveBeenCalled()

    // SearchTask 应被置为 succeeded
    expect(mockTaskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stubTask.id },
        data: expect.objectContaining({
          executionStatus: "succeeded",
          lastFailureReason: null,
        }),
      }),
    )

    // 审计 action = search.handoff.continue_accepted
    const { writeAuditLog } = await import("@/lib/server/audit")
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "search.handoff.continue_accepted",
        riskLevel: "medium",
        targetId: "search-abc",
      }),
    )
  })

  // P2-3.1: inline 接管 - 「继续尝试」+ capturedHtml → 仍然 upsert evidence
  it("continue + capturedHtml → SearchEvidenceRecord upsert + SearchTask 改 succeeded", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const capturedHtml = "<html><body>用户已接管：示例正文</body></html>"
    const res = await POST(
      makeRequest({
        decision: "continue",
        capturedHtml,
        finalUrl: "https://example.com/resolved",
      }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    expect(res.status).toBe(200)

    // 仍 upsert evidence (复用 approved 路径的 sourceKind=human-handoff)
    expect(mockEvidenceUpsert).toHaveBeenCalledTimes(1)
    const upsertArgs = mockEvidenceUpsert.mock.calls[0]?.[0] as {
      create: { resultSnippets: string; sourceUrls: string }
    }
    const snippets = JSON.parse(upsertArgs.create.resultSnippets) as Array<{
      sourceKind: string
    }>
    expect(snippets[0]?.sourceKind).toBe("human-handoff")

    // SearchTask 改 succeeded
    expect(mockTaskUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ executionStatus: "succeeded" }),
      }),
    )
  })

  // P2-3.1: inline 接管 - 「取消搜索」分支
  it("cancel → SearchTask 改 failed (cancelled_by_user) + 写 cancelled 审计", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ ...stubCheckpoint })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(
      makeRequest({ decision: "cancel" }),
      { params: Promise.resolve({ id: "search-abc" }) },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.decision).toBe("cancel")

    // checkpoint 标 cancel (不标 expired)
    expect(mockCheckpointUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ decision: "cancel" }),
      }),
    )

    // 不应 upsert evidence
    expect(mockEvidenceUpsert).not.toHaveBeenCalled()

    // SearchTask 应被置为 failed, lastFailureReason=cancelled_by_user
    expect(mockTaskUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: "search-abc", workspaceId: "ws-test-123" },
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "cancelled_by_user",
          lastErrorMessage: "用户取消搜索",
        }),
      }),
    )

    // 审计 action = search.handoff.cancelled
    const { writeAuditLog } = await import("@/lib/server/audit")
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "search.handoff.cancelled",
        riskLevel: "medium",
        targetId: "search-abc",
      }),
    )
  })
})
