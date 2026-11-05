// @vitest-environment node
/**
 * sweep-expiry 过期联动回归测试（2026-10-23 修复「已过期仍可用」缺口 1；
 * 2026-11-05 治理修订「过期即禁登录」—— Workspace ADMIN 批准，
 * 根因：disableUser=false 依赖请求级守卫阻断，但守卫覆盖不了无 binding
 * 账户与未包装路由，生产出现过期邀约账户仍可登录旧工作区的治理事故）
 *
 * [长期红线] 断言要点：
 *   1. Campaign 过期（ACTIVE→EXPIRED）必须联动终止其下所有 ACTIVE binding 的
 *      使用权（撤销绑定 + 停调度，复用 suspendCampaignAccount）；
 *   2. [过期即禁登录红线] 联动必须传 disableUser=true —— 邀约过期 = 使用权
 *      终止，账户必须同步失去登录能力（数据保留，resume / 重开可恢复），
 *      禁止过期路径保留可登录状态；
 *   3. 不做存量自愈：已处于 EXPIRED 的历史 campaign 一律不被自动触碰
 *      （不产生任何额外 binding 扫描/suspend 调用）；
 *   4. 无 ACTIVE binding 时零调用（不误伤）；
 *   5. 单账户失败不阻断 sweep 整体（下轮 tick 幂等重试）。
 *
 * 单元测试走 mock prisma + mock account-suspend（与 governance-accounts-p1.test.ts 同模式）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  tokenFindMany: vi.fn(),
  tokenUpdateMany: vi.fn(),
  campaignFindMany: vi.fn(),
  campaignUpdateMany: vi.fn(),
  emailOutboxUpdateMany: vi.fn(),
  bindingFindMany: vi.fn(),
  writeAuditLog: vi.fn(),
  suspendCampaignAccount: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inviteToken: {
      findMany: mocks.tokenFindMany,
      updateMany: mocks.tokenUpdateMany,
    },
    inviteCampaign: {
      findMany: mocks.campaignFindMany,
      updateMany: mocks.campaignUpdateMany,
    },
    inviteEmailOutbox: {
      updateMany: mocks.emailOutboxUpdateMany,
    },
    testerWorkspaceBinding: {
      findMany: mocks.bindingFindMany,
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
}))

vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.loggerError, warn: mocks.loggerWarn },
}))

vi.mock("@/lib/server/account-suspend", () => ({
  suspendCampaignAccount: mocks.suspendCampaignAccount,
}))

import { sweepExpiredInviteAssets } from "@/lib/server/invite/sweep-expiry"

/** 排列 sweep 内的 mock 调用顺序：无过期 token、指定过期 campaign */
function arrangeExpiredCampaign(campaignId: string, workspaceId: string) {
  // 1) 过期 token 扫描为空
  mocks.tokenFindMany.mockResolvedValueOnce([])
  // 1b) token workspaceId 映射查询（campaignIds 为空集）
  mocks.campaignFindMany.mockResolvedValueOnce([])
  // 2) 过期 campaign 扫描命中
  mocks.campaignFindMany.mockResolvedValueOnce([
    { campaignId, workspaceId },
  ])
  // 2b) campaign 条件更新成功（未竞态）
  mocks.campaignUpdateMany.mockResolvedValueOnce({ count: 1 })
  // 2c) 联动 revoke ISSUED token（已过期场景为 0）
  mocks.tokenUpdateMany.mockResolvedValueOnce({ count: 0 })
  // 2d) 联动取消未发送 outbox
  mocks.emailOutboxUpdateMany.mockResolvedValueOnce({ count: 0 })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.writeAuditLog.mockResolvedValue(undefined)
})

describe("sweepExpiredInviteAssets 过期联动（过期即禁登录版，2026-11-05）", () => {
  it("[长期红线] 新过期 campaign 的 ACTIVE binding 必须联动终止使用权，且 disableUser=true（过期即禁登录红线）", async () => {
    arrangeExpiredCampaign("cmp-1", "ws-1")
    // 联动 3：campaign 下的 ACTIVE binding
    mocks.bindingFindMany.mockResolvedValueOnce([{ bindingId: "b-1" }])
    mocks.suspendCampaignAccount.mockResolvedValueOnce({
      kind: "success",
      disabledUserCount: 1,
    })

    const result = await sweepExpiredInviteAssets()

    expect(result.expiredCampaigns).toBe(1)
    expect(result.suspendedAccounts).toBe(1)
    expect(mocks.suspendCampaignAccount).toHaveBeenCalledTimes(1)
    expect(mocks.suspendCampaignAccount).toHaveBeenCalledWith({
      bindingId: "b-1",
      campaignId: "cmp-1",
      actor: "system",
      reason: "campaign_expired",
      disableUser: true,
    })
  })

  it("[长期红线] 不做存量自愈：EXPIRED 历史 campaign 的漏网 binding 不会被自动触碰", async () => {
    arrangeExpiredCampaign("cmp-1", "ws-1")
    mocks.bindingFindMany.mockResolvedValueOnce([])

    const result = await sweepExpiredInviteAssets()

    // testerWorkspaceBinding 仅在联动 3 查询一次（无 relation 过滤的存量扫描）
    expect(mocks.bindingFindMany).toHaveBeenCalledTimes(1)
    expect(mocks.bindingFindMany).toHaveBeenCalledWith({
      where: { campaignId: "cmp-1", status: "ACTIVE" },
      select: { bindingId: true },
    })
    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.suspendCampaignAccount).not.toHaveBeenCalled()
  })

  it("campaign 无 ACTIVE binding 时不调用 suspend（不误伤）", async () => {
    arrangeExpiredCampaign("cmp-2", "ws-2")
    mocks.bindingFindMany.mockResolvedValueOnce([])

    const result = await sweepExpiredInviteAssets()

    expect(result.expiredCampaigns).toBe(1)
    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.suspendCampaignAccount).not.toHaveBeenCalled()
  })

  it("单账户失败不阻断 sweep 整体（下轮 tick 幂等重试）", async () => {
    arrangeExpiredCampaign("cmp-3", "ws-3")
    mocks.bindingFindMany.mockResolvedValueOnce([
      { bindingId: "b-fail" },
      { bindingId: "b-ok" },
    ])
    mocks.suspendCampaignAccount
      .mockRejectedValueOnce(new Error("db boom"))
      .mockResolvedValueOnce({ kind: "success", disabledUserCount: 0 })

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(1)
    expect(mocks.suspendCampaignAccount).toHaveBeenCalledTimes(2)
    expect(mocks.loggerError).toHaveBeenCalled()
  })

  it("campaign 条件更新竞态失败（count=0）时不联动终止使用权", async () => {
    mocks.tokenFindMany.mockResolvedValueOnce([])
    mocks.campaignFindMany.mockResolvedValueOnce([])
    mocks.campaignFindMany.mockResolvedValueOnce([
      { campaignId: "cmp-race", workspaceId: "ws-race" },
    ])
    mocks.campaignUpdateMany.mockResolvedValueOnce({ count: 0 })

    const result = await sweepExpiredInviteAssets()

    expect(result.expiredCampaigns).toBe(0)
    expect(mocks.bindingFindMany).not.toHaveBeenCalled()
    expect(mocks.suspendCampaignAccount).not.toHaveBeenCalled()
  })
})
