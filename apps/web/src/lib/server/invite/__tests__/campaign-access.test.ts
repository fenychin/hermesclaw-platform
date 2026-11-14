// @vitest-environment node
/**
 * resolveInviteCampaignAccess 授权口径测试（2026-11-14 复审补强）
 *
 * [长期红线] 断言要点：
 *   1. 本 workspace 命中 → 直接放行；
 *   2. 跨 workspace 全局管理员 + 目标 ws.kind=TESTER → 放行（公开 CTA 申请的
 *      WaitlistEntry 落在 ws-system 时仍可治理，iSOURCE 邀约回归）；
 *   3. 跨 workspace 全局管理员 + 目标 ws.kind=STANDARD → 404（禁止借道读取
 *      任意组织数据）；
 *   4. 非全局管理员仍只认「调用方 workspace 下存在 APPROVED WaitlistEntry」；
 *   5. campaign 不存在 → 404 统一文案。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  campaignFindUnique: vi.fn(),
  waitlistFindFirst: vi.fn(),
  userFindUnique: vi.fn(),
  workspaceFindUnique: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inviteCampaign: { findUnique: mocks.campaignFindUnique },
    waitlistEntry: { findFirst: mocks.waitlistFindFirst },
    user: { findUnique: mocks.userFindUnique },
    workspace: { findUnique: mocks.workspaceFindUnique },
  },
}))

import { resolveInviteCampaignAccess } from "../campaign-access"
import type { WorkspaceContext } from "@/lib/workspace"

const CAMPAIGN = {
  campaignId: "camp-1",
  workspaceId: "ws-user-tester",
  status: "ACTIVE",
  expiresAt: new Date("2026-11-21T00:00:00Z"),
  archivedAt: null,
  archivedBy: null,
  archivedPrevStatus: null,
  name: "邀约-测试",
}

function ctxOf(overrides: Partial<WorkspaceContext> = {}): WorkspaceContext {
  return {
    workspaceId: "default",
    role: "OWNER",
    userId: "admin-1",
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.campaignFindUnique.mockResolvedValue(CAMPAIGN)
  mocks.waitlistFindFirst.mockResolvedValue(null)
  mocks.userFindUnique.mockResolvedValue({ role: "admin" })
  mocks.workspaceFindUnique.mockResolvedValue({ kind: "TESTER" })
})

describe("resolveInviteCampaignAccess", () => {
  it("本 workspace 命中 → 放行，且不做额外查询", async () => {
    const result = await resolveInviteCampaignAccess(
      "camp-1",
      ctxOf({ workspaceId: "ws-user-tester" }),
    )

    expect(result.ok).toBe(true)
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
    expect(mocks.waitlistFindFirst).not.toHaveBeenCalled()
  })

  it("全局管理员 + 目标 TESTER ws 跨 workspace → 放行（WaitlistEntry 在 ws-system 也不受影响）", async () => {
    const result = await resolveInviteCampaignAccess("camp-1", ctxOf())

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.campaign.campaignWorkspaceId).toBe("ws-user-tester")
    }
    expect(mocks.workspaceFindUnique).toHaveBeenCalledWith({
      where: { id: "ws-user-tester" },
      select: { kind: true },
    })
  })

  it("全局管理员 + 目标 STANDARD ws 跨 workspace → 404（禁止越权）", async () => {
    mocks.workspaceFindUnique.mockResolvedValue({ kind: "STANDARD" })

    const result = await resolveInviteCampaignAccess("camp-1", ctxOf())

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.response.status).toBe(404)
  })

  it("非全局管理员 + 调用方 ws 下存在 APPROVED 关联 → 放行", async () => {
    mocks.userFindUnique.mockResolvedValue({ role: "member" })
    mocks.waitlistFindFirst.mockResolvedValue({ id: "entry-1" })

    const result = await resolveInviteCampaignAccess("camp-1", ctxOf())

    expect(result.ok).toBe(true)
    expect(mocks.waitlistFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "default",
          approvedCampaignId: "camp-1",
          status: "APPROVED",
        }),
      }),
    )
  })

  it("非全局管理员 + 无关联 → 404", async () => {
    mocks.userFindUnique.mockResolvedValue({ role: "member" })

    const result = await resolveInviteCampaignAccess("camp-1", ctxOf())

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.response.status).toBe(404)
  })

  it("campaign 不存在 → 404（统一文案防枚举）", async () => {
    mocks.campaignFindUnique.mockResolvedValue(null)

    const result = await resolveInviteCampaignAccess("nope", ctxOf())

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(404)
      const body = await result.response.json()
      expect(body.message).toContain("不存在或无权访问")
    }
  })
})
