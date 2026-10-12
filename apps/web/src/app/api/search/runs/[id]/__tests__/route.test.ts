// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { GET } from "../route"

// mock workspace context
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({
      workspaceId: "ws-test-789",
      role: "VIEWER",
      userId: "u-test-789",
    }),
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() =>
    Promise.resolve({ user: { email: "viewer@hermesclaw.ai" } }),
  ),
}))

const mockFindFirst = vi.fn()
const mockApprovalCheckpointFindFirst = vi.fn()
const mockAuditLogFindMany = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
    approvalCheckpoint: {
      findFirst: (...args: unknown[]) =>
        mockApprovalCheckpointFindFirst(...args),
    },
    auditLog: {
      findMany: (...args: unknown[]) => mockAuditLogFindMany(...args),
    },
  },
}))

describe("GET /api/search/runs/[id] —— MVP run 状态查询端点", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("缺 id → 400", async () => {
    const req = new Request("http://x/", { method: "GET" })
    const res = await GET(req, {
      params: Promise.resolve({ id: "" }),
    })
    expect(res.status).toBe(400)
  })

  it("找不到 SearchTask → 404", async () => {
    mockFindFirst.mockResolvedValueOnce(null)
    const req = new Request("http://x/api/search/runs/missing", {
      method: "GET",
    })
    const res = await GET(req, {
      params: Promise.resolve({ id: "missing" }),
    })
    expect(res.status).toBe(404)
    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-test-789",
          OR: expect.any(Array),
        }),
      }),
    )
  })

  it("成功查询: 返回 9 字段 (taskId/riskLevel/evidencePackLinks/executionSummary 等)", async () => {
    mockFindFirst.mockResolvedValueOnce({
      taskId: "search-r9",
      workflowRunId: "run-r9",
      traceId: "trace-r9",
      executionStatus: "succeeded",
      approvalStatus: "approved",
      riskLevel: "L1_low",
      engineType: "general",
      intentType: "keyword_search",
      query: "Tesla",
      planJson: { stepIds: ["step-1", "step-2"] },
      receipts: [
        {
          receiptId: "r1",
          engineType: "general",
          outcome: "success",
          executedAt: new Date(),
        },
      ],
      evidence: {
        evidencePackId: "ep-r9",
        sourceUrls: JSON.stringify(["https://a.com"]),
        resultSnippets: JSON.stringify([]),
        generatedAt: new Date(),
        version: "1.0.0",
      },
      createdAt: new Date(),
      completedAt: new Date(),
      attempts: 1,
      lastFailureReason: null,
      lastErrorMessage: null,
    })
    mockApprovalCheckpointFindFirst.mockResolvedValueOnce(null)
    mockAuditLogFindMany.mockResolvedValueOnce([])

    const req = new Request("http://x/api/search/runs/search-r9", {
      method: "GET",
    })
    const res = await GET(req, {
      params: Promise.resolve({ id: "search-r9" }),
    })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.taskId).toBe("search-r9")
    expect(body.data.executionStatus).toBe("succeeded")
    expect(body.data.riskLevel).toBe("L1_low")
    expect(body.data.receiptCompleteness).toEqual({
      expected: 2,
      completed: 1,
      ratio: 0.5,
    })
    expect(body.data.evidencePackLinks).toBeTruthy()
    expect(body.data.evidencePackLinks.sourceUrls).toEqual(["https://a.com"])
  })

  it("关联 approvalCheckpoint → approvals 字段返回", async () => {
    mockFindFirst.mockResolvedValueOnce({
      taskId: "search-r10",
      workflowRunId: null,
      traceId: "trace-r10",
      executionStatus: "failed",
      approvalStatus: "pending",
      riskLevel: "L3_high",
      engineType: "playwright-stealth",
      intentType: "captcha_handoff",
      query: "x",
      planJson: null,
      receipts: [],
      evidence: null,
      createdAt: new Date(),
      completedAt: null,
      attempts: 1,
      lastFailureReason: "captcha_handoff_triggered",
      lastErrorMessage: "需要您接管",
    })
    mockApprovalCheckpointFindFirst.mockResolvedValueOnce({
      checkpointId: "cp-r10",
      decision: "pending",
      triggerReason: ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
      riskLevel: "L3_high",
      actionSummary: "captcha handoff",
      expiresAt: new Date(),
      decidedAt: null,
      decidedBy: null,
    })
    mockAuditLogFindMany.mockResolvedValueOnce([])

    const req = new Request("http://x/api/search/runs/search-r10", {
      method: "GET",
    })
    const res = await GET(req, {
      params: Promise.resolve({ id: "search-r10" }),
    })
    const body = await res.json()

    expect(body.data.approvals).toBeTruthy()
    expect(body.data.approvals.checkpointId).toBe("cp-r10")
    expect(body.data.approvals.decision).toBe("pending")
  })
})
