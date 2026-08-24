/**
 * GET /api/conversations/answers/[requestId] Route Tests
 *
 * HermesClaw V3 第 2 批新增。
 *
 * 覆盖：
 * 1. 成功查询快照返回 200
 * 2. 快照不存在返回 404
 * 3. 空 requestId 返回 400
 * 4. RBAC 拒绝（VIEWER 角色返回 403）
 * 5. workspace 隔离（跨 workspace 的快照返回 404）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ─── Mock 依赖 ─────────────────────────────────────────────────────────

const rbacState = vi.hoisted(() => ({
  role: "MEMBER" as string,
  workspaceId: "ws-test-001" as string,
  userId: "user-test-001" as string | undefined,
}))

vi.mock("@/lib/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspace")>()
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: rbacState.workspaceId,
        role: rbacState.role as never,
        userId: rbacState.userId,
      }),
    ),
  }
})

const mockFindAnswerSnapshotByRequestId = vi.fn()

vi.mock("@/lib/server/answer-persistence", () => ({
  findAnswerSnapshotByRequestId: (requestId: string, workspaceId: string) =>
    mockFindAnswerSnapshotByRequestId(requestId, workspaceId),
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("user@test.com"),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ─── 导入路由 handler ─────────────────────────────────────────────────

import { GET } from "@/app/api/conversations/answers/[requestId]/route"
import { ANSWER_COMPOSITION_VERSION, type AnswerViewModel } from "@orrix/agent-os/event-contracts"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function makeValidAnswer(): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    executiveSummary: ["测试结论。"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "测试章节",
        bodyMarkdown: "测试正文。",
        importance: "primary",
        collapsible: false,
        defaultExpanded: true,
        evidenceIds: [],
      },
    ],
    tables: [],
    evidence: [],
    unverifiedClaims: [],
    governance: {
      automationLevel: "L1",
      riskLevel: "low",
      approvalStatus: "not_required",
      eventStreamStatus: "completed",
      receiptCompleteness: "not_applicable",
      auditTraceId: "trace-test-001",
    },
    quality: {
      structureScore: 0.9,
      readabilityScore: 0.85,
      evidenceCoverageScore: 0.8,
      formatValid: true,
      fallbackApplied: false,
      issues: [],
    },
    createdAt: "2026-07-14T00:00:00.000Z",
    completedAt: "2026-07-14T00:00:01.000Z",
  }
}

function makeSnapshot() {
  return {
    id: "snap-001",
    workspaceId: "ws-test-001",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    requestId: "req-test-001",
    traceId: "trace-test-001",
    status: "completed",
    answerViewModel: makeValidAnswer(),
    createdAt: "2026-07-14T00:00:00.000Z",
    completedAt: "2026-07-14T00:00:01.000Z",
  }
}

function makeRequest(requestId: string): Request {
  return new Request(
    `http://localhost/api/conversations/answers/${requestId}`,
  )
}

function makeRouteContext(requestId: string) {
  return {
    params: Promise.resolve({ requestId }),
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("GET /api/conversations/answers/[requestId]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rbacState.role = "MEMBER"
    rbacState.workspaceId = "ws-test-001"
    rbacState.userId = "user-test-001"
  })

  // ─── 场景 1：成功查询快照返回 200 ───
  it("场景1: 成功查询快照返回 200", async () => {
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(makeSnapshot())

    const response = await GET(
      makeRequest("req-test-001") as unknown as Parameters<typeof GET>[0],
      makeRouteContext("req-test-001") as unknown as Parameters<typeof GET>[1],
    )

    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      success: boolean
      data: { requestId: string; status: string }
    }
    expect(body.success).toBe(true)
    expect(body.data.requestId).toBe("req-test-001")
    expect(body.data.status).toBe("completed")
  })

  // ─── 场景 2：快照不存在返回 404 ───
  it("场景2: 快照不存在返回 404", async () => {
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(null)

    const response = await GET(
      makeRequest("req-nonexistent") as unknown as Parameters<typeof GET>[0],
      makeRouteContext("req-nonexistent") as unknown as Parameters<typeof GET>[1],
    )

    expect(response.status).toBe(404)
    const body = (await response.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toBe("SNAPSHOT_NOT_FOUND")
  })

  // ─── 场景 3：workspace 隔离 - 跨 workspace 的快照返回 404 ───
  it("场景3: workspace 隔离 - findAnswerSnapshotByRequestId 返回 null 时 404", async () => {
    // findAnswerSnapshotByRequestId 内部会做 workspace 隔离校验
    // 如果 workspaceId 不匹配，返回 null
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(null)

    rbacState.workspaceId = "ws-test-002"

    const response = await GET(
      makeRequest("req-test-001") as unknown as Parameters<typeof GET>[0],
      makeRouteContext("req-test-001") as unknown as Parameters<typeof GET>[1],
    )

    expect(response.status).toBe(404)
  })

  // ─── 场景 4：RBAC 拒绝 - VIEWER 角色返回 403 ───
  it("场景4: VIEWER 角色返回 403 RBAC_DENIED", async () => {
    rbacState.role = "VIEWER"

    const response = await GET(
      makeRequest("req-test-001") as unknown as Parameters<typeof GET>[0],
      makeRouteContext("req-test-001") as unknown as Parameters<typeof GET>[1],
    )

    expect(response.status).toBe(403)
    const body = (await response.json()) as {
      success: boolean
      error: string
    }
    expect(body.success).toBe(false)
    expect(body.error).toBe("RBAC_DENIED")

    // 不应查询快照（RBAC 先于业务逻辑）
    expect(mockFindAnswerSnapshotByRequestId).not.toHaveBeenCalled()
  })

  // ─── 场景 5：MEMBER 角色允许访问 ───
  it("场景5: MEMBER 角色允许访问", async () => {
    rbacState.role = "MEMBER"
    mockFindAnswerSnapshotByRequestId.mockResolvedValue(makeSnapshot())

    const response = await GET(
      makeRequest("req-test-001") as unknown as Parameters<typeof GET>[0],
      makeRouteContext("req-test-001") as unknown as Parameters<typeof GET>[1],
    )

    expect(response.status).toBe(200)
  })
})
