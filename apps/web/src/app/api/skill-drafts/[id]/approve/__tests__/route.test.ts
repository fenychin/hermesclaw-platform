/**
 * P0-1 回归测试：POST /api/skill-drafts/[id]/approve
 *
 * 验证点：
 *   1. body.approvedBy 被忽略，审计 actor 强制为 ctx.userId（防止前端硬编码污染）
 *   2. reviewedBy 字段写入 ctx.userId，而非 body.approvedBy
 *   3. writeAuditLog 的 actor 字段为 ctx.userId
 *   4. 跨 workspace 误批 → 403
 *   5. 已 rejected 的 draft 不可再 approve → 409
 *   6. MEMBER 跨人审批防御
 *   7. 幂等：已 approved 的 draft 再次 approve → 200
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"
import type { RouteContext } from "@/lib/server/api-handler"

// ===== Mock 数据 =====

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

// ===== Mock 声明（hoisted 以便引用） =====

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

// ★ withRBAC mock：脱壳为直接透传 context（含 userId/role/workspaceId）
vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => {
    return handler
  },
}))

// ===== Request 构造 helper =====

function buildRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/skill-drafts/draft-1/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

function buildRouteCtx(id: string): RouteContext<{ id: string }> {
  return { params: Promise.resolve({ id }) } as unknown as RouteContext<{ id: string }>
}

// ===== 测试用例 =====

describe("POST /api/skill-drafts/[id]/approve", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prismaFindUnique.mockResolvedValue(mockDraft)
    mocks.prismaUpdate.mockImplementation(async ({ data }: any) => ({
      ...mockDraft,
      status: data.status,
      reviewedBy: data.reviewedBy,
      reviewedAt: data.reviewedAt,
    }))
    mocks.decideApprovalCheckpoint.mockResolvedValue(undefined)
    mocks.checkAutomationGate.mockResolvedValue({ ok: true })
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.prismaAuditFindFirst.mockResolvedValue(null)
  })

  it("P0-1 核心断言：body.approvedBy 被忽略，审计 actor 强制为 ctx.userId", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "real-user-001", role: "ADMIN" }
    // 前端硬编码伪造 approvedBy
    const req = buildRequest({
      approvedBy: "current-user", // ← 伪造值，必须被忽略
      comment: "Approved",
    })

    const res = await POST(req, ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)

    // 断言 prisma.update 写入的 reviewedBy 是 ctx.userId，而非 body.approvedBy
    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { skillDraftId: "draft-1" },
        data: expect.objectContaining({
          status: "approved",
          reviewedBy: "real-user-001", // ← ctx.userId
        }),
      }),
    )
    expect(mocks.prismaUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reviewedBy: "current-user" }),
      }),
    )

    // 断言 writeAuditLog 的 actor 字段是 ctx.userId
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "real-user-001", // ← ctx.userId
        action: "skill.draft.approved",
      }),
    )
  })

  it("P0-1：不传 approvedBy 时默认使用 ctx.userId", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: "admin-002", role: "ADMIN" }
    const req = buildRequest({ comment: "OK" })

    await POST(req, ctx, buildRouteCtx("draft-1"))

    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reviewedBy: "admin-002" }),
      }),
    )
  })

  it("P0-1：ctx.userId 缺失时降级为 'system'，不信任 body", async () => {
    const ctx = { workspaceId: "ws-test-123", userId: undefined, role: "ADMIN" }
    const req = buildRequest({ approvedBy: "malicious-user" })

    await POST(req, ctx as any, buildRouteCtx("draft-1"))

    expect(mocks.prismaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reviewedBy: "system" }),
      }),
    )
  })

  it("跨 workspace 误批 → 403", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, workspaceId: "ws-other-999" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }
    const req = buildRequest({})

    const res = await POST(req, ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error).toMatch(/不属于当前 workspace/)
  })

  it("已 rejected 的 draft 不可再 approve → 409", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, status: "rejected" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }

    const res = await POST(buildRequest({}), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toMatch(/不可再次审批通过/)
  })

  it("幂等：已 approved 的 draft 再次 approve → 200", async () => {
    mocks.prismaFindUnique.mockResolvedValue({ ...mockDraft, status: "approved" })
    const ctx = { workspaceId: "ws-test-123", userId: "u-1", role: "ADMIN" }

    const res = await POST(buildRequest({}), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.status).toBe("approved")
    // 幂等返回不应调用 update
    expect(mocks.prismaUpdate).not.toHaveBeenCalled()
  })

  it("MEMBER 跨人审批防御 → 403", async () => {
    // auditLog 查到 draft 由 other-user 发起
    mocks.prismaAuditFindFirst.mockResolvedValue({ actor: "other-user" })
    const ctx = { workspaceId: "ws-test-123", userId: "current-user", role: "MEMBER" }

    const res = await POST(buildRequest({}), ctx, buildRouteCtx("draft-1"))
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.error).toMatch(/只能审批自己发起/)
  })

  it("ADMIN 可审批他人发起的 draft（豁免跨人防御）", async () => {
    mocks.prismaAuditFindFirst.mockResolvedValue({ actor: "other-user" })
    const ctx = { workspaceId: "ws-test-123", userId: "admin-001", role: "ADMIN" }

    const res = await POST(buildRequest({}), ctx, buildRouteCtx("draft-1"))

    expect(res.status).toBe(200)
    expect(mocks.prismaUpdate).toHaveBeenCalled()
  })
})
