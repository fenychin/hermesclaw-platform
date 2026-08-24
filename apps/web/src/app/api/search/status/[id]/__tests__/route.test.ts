// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { GET } from "../route"

// mock auth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "viewer@hermesclaw.ai" } })),
}))

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// mock workspace context —— VIEWER 满足 withRBAC
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "VIEWER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

// mock prisma —— status route 实际只查询 searchTask / approvalCheckpoint / auditLog
const mockSearchTaskFindFirst = vi.fn()
const mockApprovalFindFirst = vi.fn()
const mockAuditFindMany = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: { findFirst: (...args: unknown[]) => mockSearchTaskFindFirst(...args) },
    approvalCheckpoint: { findFirst: (...args: unknown[]) => mockApprovalFindFirst(...args) },
    auditLog: { findMany: (...args: unknown[]) => mockAuditFindMany(...args) },
  },
}))

function baseTask(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "search-abc",
    workspaceId: "ws-test-123",
    workflowRunId: "run-001",
    traceId: "trace-001",
    industryId: null,
    agentId: null,
    userId: "u-test-123",
    intentType: "direct_url_fetch",
    riskLevel: "L1_low",
    engineType: "general",
    approvalStatus: "approved",
    query: "https://example.com",
    executionStatus: "success",
    attempts: 1,
    lastFailureReason: null,
    lastErrorMessage: null,
    completedAt: new Date("2026-07-01T00:00:00Z"),
    createdAt: new Date("2026-07-01T00:00:00Z"),
    targetJson: "{}",
    planJson: { stepIds: ["step-1", "step-2"] },
    receipts: [
      {
        receiptId: "rcpt-1",
        taskId: "search-abc",
        workflowRunId: "run-001",
        engineType: "general",
        outcome: "success",
        executedAt: new Date("2026-07-01T00:00:01Z"),
        sourceUrls: ["https://example.com"],
        version: "1.0.0",
      },
    ],
    evidence: null,
    ...overrides,
  }
}

describe("GET /api/search/status/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockApprovalFindFirst.mockResolvedValue(null)
    mockAuditFindMany.mockResolvedValue([])
  })

  it("找不到任务时返回 404", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(null)
    const req = new Request("http://localhost/api/search/status/missing")
    const res = await GET(req, { params: Promise.resolve({ id: "missing" }) })
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.success).toBe(false)
    expect(String(body.error)).toContain("不存在")
  })

  it("按 taskId 命中时返回完整字段（executionStatus / approvalStatus / riskLevel / receiptCompleteness / auditTrace）", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(baseTask())
    mockAuditFindMany.mockResolvedValue([
      { id: "audit-1", actor: "viewer@hermesclaw.ai", action: "search.dispatch", detail: "派发", riskLevel: "medium", status: "success", createdAt: new Date() },
    ])
    const req = new Request("http://localhost/api/search/status/search-abc")
    const res = await GET(req, { params: Promise.resolve({ id: "search-abc" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.taskId).toBe("search-abc")
    expect(body.data.workflowRunId).toBe("run-001")
    expect(body.data.traceId).toBe("trace-001")
    expect(body.data.executionStatus).toBe("success")
    expect(body.data.approvalStatus).toBe("approved")
    expect(body.data.riskLevel).toBe("L1_low")
    expect(body.data.receiptCompleteness).toEqual({ expected: 2, completed: 1, ratio: 0.5 })
    expect(body.data.auditTrace.auditId).toBe("audit-1")
    expect(body.data.auditTrace.logs).toHaveLength(1)
    expect(body.data.evidencePackLinks).toBeNull()
    expect(body.data.executionSummary.status).toBe("success")
    expect(body.data.executionSummary.lastSuccessfulAt).toBeDefined()
  })

  it("planJson 缺失 stepIds 时 receiptCompleteness 退化为 ratio=1", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(baseTask({ planJson: {} }))
    const req = new Request("http://localhost/api/search/status/search-abc")
    const res = await GET(req, { params: Promise.resolve({ id: "search-abc" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.receiptCompleteness).toEqual({ expected: 0, completed: 1, ratio: 1 })
  })

  it("关联 approvalCheckpoint 时返回 approvals 详情", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(baseTask())
    mockApprovalFindFirst.mockResolvedValue({
      checkpointId: "cp-001",
      decision: "approved",
      triggerReason: ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
      expiresAt: new Date("2026-07-02T00:00:00Z"),
      decidedAt: new Date("2026-07-01T01:00:00Z"),
      decidedBy: "admin@hermesclaw.ai",
    })
    const req = new Request("http://localhost/api/search/status/search-abc")
    const res = await GET(req, { params: Promise.resolve({ id: "search-abc" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.approvalStatus).toBe("approved")
    expect(body.data.approvals).toMatchObject({
      checkpointId: "cp-001",
      decision: "approved",
      triggerReason: ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
    })
  })

  it("id 同时支持 taskId / id / workflowRunId / traceId 四种命中方式", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(baseTask())
    const req = new Request("http://localhost/api/search/status/trace-001")
    await GET(req, { params: Promise.resolve({ id: "trace-001" }) })

    expect(mockSearchTaskFindFirst).toHaveBeenCalledTimes(1)
    const args = mockSearchTaskFindFirst.mock.calls[0][0] as { where: { OR: Array<Record<string, string>> } }
    const keys = args.where.OR.flatMap((cond) => Object.keys(cond))
    expect(keys).toEqual(expect.arrayContaining(["taskId", "id", "workflowRunId", "traceId"]))
  })

  it("evidence 存在时返回 evidencePackLinks", async () => {
    mockSearchTaskFindFirst.mockResolvedValue(
      baseTask({
        evidence: {
          evidencePackId: "evp-001",
          sourceUrls: JSON.stringify(["https://example.com"]),
          generatedAt: new Date(),
          version: "1.0.0",
        },
      })
    )
    const req = new Request("http://localhost/api/search/status/search-abc")
    const res = await GET(req, { params: Promise.resolve({ id: "search-abc" }) })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.evidencePackLinks).toMatchObject({
      evidencePackId: "evp-001",
      apiUrl: "/api/search/status/search-abc/evidence",
      sourceUrls: ["https://example.com"],
    })
  })

  it("DB 异常时返回 500", async () => {
    mockSearchTaskFindFirst.mockRejectedValue(new Error("Connection refused"))
    const req = new Request("http://localhost/api/search/status/search-abc")
    const res = await GET(req, { params: Promise.resolve({ id: "search-abc" }) })
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.success).toBe(false)
  })
})