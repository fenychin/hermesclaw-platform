// @vitest-environment node
/**
 * isInviteExpiredAccount 回归测试（2026-11-06 ADMIN 反馈）
 *
 * 背景：邀约已关闭/过期的账户被治理联动禁用后，登录只看到通用「账户已被禁用」，
 * 用户误以为是平台 bug。登录闸门据此判定返回专属文案「账户已过期，请联系管理员」。
 *
 * [长期红线] 断言要点：
 *   1. binding 形态：binding 挂终态 campaign（CLOSED/EXPIRED）→ true；
 *   2. waitlist 形态：无 binding + TESTER ws 直挂终态 campaign → true；
 *   3. campaign 仍 ACTIVE（binding 或 waitlist 形态）→ false（未过期不禁提示）；
 *   4. 仅持 STANDARD 成员关系（真实付费用户/治理方账户）→ false（防误报）；
 *   5. 无任何邀约痕迹 → false（其他禁用来源回退通用文案，不误报「已过期」）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  bindingFindMany: vi.fn(),
  memberFindMany: vi.fn(),
  campaignFindFirst: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    testerWorkspaceBinding: { findMany: mocks.bindingFindMany },
    workspaceMember: { findMany: mocks.memberFindMany },
    inviteCampaign: { findFirst: mocks.campaignFindFirst },
  },
}))

import { isInviteExpiredAccount } from "@/lib/server/invite/disabled-account-reason"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("isInviteExpiredAccount（邀约过期禁用原因判定）", () => {
  it("[长期红线] binding 形态：campaign CLOSED（手动关闭补刀）→ true", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([
      { campaign: { status: "CLOSED" } },
    ])

    await expect(isInviteExpiredAccount("u-1")).resolves.toBe(true)
  })

  it("[长期红线] binding 形态：campaign EXPIRED（cron 过期联动）→ true", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([
      { campaign: { status: "EXPIRED" } },
    ])

    await expect(isInviteExpiredAccount("u-1")).resolves.toBe(true)
  })

  it("binding 挂 ACTIVE campaign 时不提前命中，回退 waitlist 判定", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([
      { campaign: { status: "ACTIVE" } },
    ])
    mocks.memberFindMany.mockResolvedValueOnce([])

    await expect(isInviteExpiredAccount("u-1")).resolves.toBe(false)
    // 必须继续执行形态 B 查询（TESTER ws 成员关系）
    expect(mocks.memberFindMany).toHaveBeenCalled()
  })

  it("[长期红线] waitlist 形态：无 binding + TESTER ws 直挂终态 campaign → true", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([{ workspaceId: "ws-t1" }])
    mocks.campaignFindFirst.mockResolvedValueOnce({ campaignId: "cmp-1" })

    await expect(isInviteExpiredAccount("u-2")).resolves.toBe(true)
    // 形态 B 查询必须限定 kind=TESTER（防治理方 STANDARD ws 误判）
    expect(mocks.memberFindMany).toHaveBeenCalledWith({
      where: { userId: "u-2", workspace: { kind: "TESTER" } },
      select: { workspaceId: true },
    })
  })

  it("waitlist 形态：TESTER ws 上 campaign 均非终态 → false", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([{ workspaceId: "ws-t1" }])
    mocks.campaignFindFirst.mockResolvedValueOnce(null)

    await expect(isInviteExpiredAccount("u-2")).resolves.toBe(false)
  })

  it("[长期红线] 仅持 STANDARD 成员关系（真实付费用户）→ false（防误报）", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([])

    await expect(isInviteExpiredAccount("u-3")).resolves.toBe(false)
    expect(mocks.campaignFindFirst).not.toHaveBeenCalled()
  })

  it("[长期红线] 无任何邀约痕迹（其他禁用来源）→ false（回退通用文案）", async () => {
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([])

    await expect(isInviteExpiredAccount("u-4")).resolves.toBe(false)
  })
})
