/**
 * P0-1 回归测试：POST /api/skill-drafts/[id]/reject
 *
 * 验证点：
 *   1. body.rejectedBy 被忽略，审计 actor 强制为 ctx.userId
 *   2. reviewedBy 字段写入 ctx.userId
 *   3. writeAuditLog 的 actor 字段为 ctx.userId
 *   4. 拒绝原因（reason）必填 → 400
 *   5. 跨 workspace 误拒 → 403
 *   6. 已 approved 的 draft 不可直接 reject → 409
 *   7. 幂等：已 rejected 的 draft 再次 reject → 200
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import type { RouteContext } from "@/lib/server/api-handler"

const mockDraft = {
  skillDraftId: "draft-1",
  sourceSkillId: "skill-1",
  sourceWorkflowRunId: "wr-1",
  proposedBy: "agent" as const,
  trigger: "执行工作流时发现技能不足",
  rationale: "需要增强邮件解析能力",
  status: "pending_review" as const,
  approvalCheckpointId: "chk-1",
  workspaceId: "ws-test-123",
  createdAt: new Date(),
  updatedAt: new Date(),
}

const mocks = vi.hoisted(() => ({
  prismaFindUnique: vi.fn(),
  prismaUpdate: vi.fn(),
  prismaAuditFindFirst: vi.fn(),
  decideApprovalCheckpoint: vi.fn(),
  checkAutomationGate: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    learnedSkillDraft: {
      findUnique: (...args: any[]) => mocks.prismaFindUnique(...args),
      update: (...args: any[]) => mocks.prismaUpdate(...args),
    },
    auditLog: {
      findFirst: (...args: any[]) => mocks.prismaAuditFindFirst(...args),
    },
  },
}))

vi.mock("@/lib/server/approval", () => ({
  decideApprovalCheckpoint: mocks.decideApprovalCheckpoint,
  ApprovalConfirmationRequiredError: class extends Error {
    response: Response
    constructor(message: string) {
      super(message)
      this.name = "ApprovalConfirmationRequiredError"
      this.response = new Response(JSON.stringify({ success: false, error: message }), { status: 400 })
    }
  },
}))

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: mocks.checkAutomationGate,
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => handler,
}))

function buildRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/skill-drafts/draft-1/reject", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

function buildRouteCtx(id: string): RouteContext<{ id: string }> {
  return { params: Promise.resolve({ id }) } as unknown as RouteContext<{ id: string }>
}

describe("POST /api/skill-drafts/[id]/reject", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaFindUnique.mockResolvedValue(mockDraft)
    mocks.prismaUpdate.mockImplementation(async ({ data }: any) => ({
      ...mockDraft,
      status: data.status,
      reviewedBy: data.reviewedBy,
      reviewedAt: data.reviewedAt,
      rejectedReason: data.rejectedReason,
    }))
    mocks.decideApprovalCheckpoint.mockResolvedValue(undefined)
    mocks.checkAutomationGate.mockResolvedValue({ ok: true })
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.prismaAuditFindFirst.mockResolvedValue(null)
  })

  it("P0-1 核心断言：body.rejectedBy 被忽略，审计 actor 强制为 ctx.userId", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "real-user-001", role: "ADMIN" }
    const req = buildRequest({
      rejectedBy: "current-user", // ← 伪造值，必须被忽略
      reason: "测试能力不足",
    })

    const res = await POST(req, ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)

    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "rejected",
          reviewedBy: "real-user-001", // ← ctx.userId
        }),
      }),
    )
    expect(mocks.prismaUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reviewedBy: "current-user" }),
      }),
    )

    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "real-user-001", // ← ctx.userId
        action: "skill.draft.rejected",
      }),
    )
  })

  it("拒绝原因（reason）必填 → 400", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }
    const req = buildRequest({ rejectedBy: "current-user" }) // 无 reason

    const res = await POST(req, ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.error).toMatch(/拒绝原因.*必填/)
  })

  it("空字符串 reason 也视为缺失 → 400", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }
    const req = buildRequest({ reason: "   " })

    const res = await POST(req, ctx, buildRouteCtx("draft-1"))

    expect(res.status).toBe(400)
  })

  it("跨 workspace 误拒 → 403", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, workspaceId: "ws-other-999" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }

    const res = await POST(buildRequest({ reason: "test" }), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toMatch(/不属于当前 workspace/)
  })

  it("已 approved 的 draft 不可直接 reject → 409", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, status: "approved" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }

    const res = await POST(buildRequest({ reason: "test" }), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toMatch(/不可直接拒绝/)
  })

  it("幂等：已 rejected 的 draft 再次 reject → 200", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, status: "rejected" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }

    const res = await POST(buildRequest({ reason: "test" }), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.status).toBe("rejected")
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("rejectedReason 写入 prisma.update.data", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }
    const req = buildRequest({ reason: "能力测试未通过" })

    await POST(req, ctx, buildRouteCtx("draft-1"))

    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rejectedReason: "能力测试未通过",
        }),
      }),
    )
  })
})
