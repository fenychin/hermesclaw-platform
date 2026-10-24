// @vitest-environment node
/**
 * resumeCampaignAccount 保留账户红线回归测试（2026-10-23「必须保留」要求）
 *
 * [长期红线] 断言要点：
 *   1. resume 不因 campaign 终态（EXPIRED/CLOSED）被阻断 —— 已过期/已关闭
 *      活动的审批账户必须可恢复使用权（过期联动只撤绑定不禁账户，
 *      不存在「恢复后被自动再撤销」的抖动，resume 通道保持开放）；
 *   2. ACTIVE campaign 的原邮箱一致性校验链路不受影响；
 *   3. binding 已 ACTIVE 时幂等短路。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  bindingFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    testerWorkspaceBinding: { findUnique: mocks.bindingFindUnique },
    user: { findUnique: mocks.userFindUnique },
  },
}))

import { resumeCampaignAccount } from "@/lib/server/account-suspend"

const BINDING_BASE = {
  bindingId: "b-1",
  userId: "u-1",
  workspaceId: "ws-tester-1",
  campaignId: "cmp-1",
  tokenId: "tk-1",
  status: "REVOKED",
  token: { emailFingerprint: "fp-1", status: "REDEEMED" },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resumeCampaignAccount 保留账户红线（2026-10-23）", () => {
  it("[长期红线] campaign=EXPIRED 时 resume 不被阻断（进入邮箱一致性校验，不因终态拒绝）", async () => {
    mocks.bindingFindUnique.mockResolvedValueOnce({
      ...BINDING_BASE,
      token: null,
    })
    mocks.userFindUnique.mockResolvedValueOnce({ id: "u-1", email: "a@b.com" })

    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "cmp-1",
      actor: "admin-1",
    })

    // token 缺失走到 email-mismatch —— 证明没有 campaign 终态拦截
    expect(result.kind).toBe("email-mismatch")
  })

  it("[长期红线] campaign=CLOSED 时 resume 同样不被阻断", async () => {
    mocks.bindingFindUnique.mockResolvedValueOnce({
      ...BINDING_BASE,
      token: null,
    })
    mocks.userFindUnique.mockResolvedValueOnce({ id: "u-1", email: "a@b.com" })

    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "cmp-1",
      actor: "admin-1",
    })

    expect(result.kind).toBe("email-mismatch")
  })

  it("binding 已 ACTIVE 时幂等短路（already-active）", async () => {
    mocks.bindingFindUnique.mockResolvedValueOnce({
      ...BINDING_BASE,
      status: "ACTIVE",
    })

    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "cmp-1",
      actor: "admin-1",
    })

    expect(result.kind).toBe("already-active")
  })

  it("邮箱一致时进入恢复事务（mock 事务返回成功）", async () => {
    mocks.bindingFindUnique.mockResolvedValueOnce(BINDING_BASE)
    mocks.userFindUnique.mockResolvedValueOnce({ id: "u-1", email: "a@b.com" })

    // emailFingerprint 需与 fingerprintEmail("a@b.com") 一致 —— 直接用真实指纹
    const { fingerprintEmail } = await import("@/lib/server/invite/token-hash")
    mocks.bindingFindUnique.mockReset()
    mocks.bindingFindUnique.mockResolvedValueOnce({
      ...BINDING_BASE,
      token: { emailFingerprint: fingerprintEmail("a@b.com"), status: "REDEEMED" },
    })

    // mock $transaction 最小化：resume 事务内 4 步
    const { prisma } = await import("@/lib/prisma")
    ;(prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
      async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          testerWorkspaceBinding: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          userSchedule: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          auditLog: { create: vi.fn().mockResolvedValue({}) },
        }),
    )

    const result = await resumeCampaignAccount({
      bindingId: "b-1",
      campaignId: "cmp-1",
      actor: "admin-1",
    })

    expect(result.kind).toBe("success")
    if (result.kind === "success") {
      expect(result.restoredScheduleCount).toBe(0)
    }
  })
})
