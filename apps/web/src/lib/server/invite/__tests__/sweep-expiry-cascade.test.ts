// @vitest-environment node
/**
 * sweep-expiry 过期联动回归测试（2026-10-23 修复「已过期仍可用」缺口 1；
 * 2026-11-05 治理修订「过期即禁登录」—— Workspace ADMIN 批准，
 * 根因：disableUser=false 依赖请求级守卫阻断，但守卫覆盖不了无 binding
 * 账户与未包装路由，生产出现过期邀约账户仍可登录旧工作区的治理事故；
 * 2026-11-06 ADMIN 反馈补联动 3b：waitlist 审批创建的账户天然无 binding 行
 * （campaign.workspaceId 即用户 TESTER ws），不经过联动 3 的 binding 扫描，
 * 过期后账户仍 ACTIVE 可登录、仅被请求级守卫拦住装包 —— 生产实测表现为
 * 「能登录但无法安装行业包」的治理误解）
 *
 * [长期红线] 断言要点：
 *   1. Campaign 过期（ACTIVE→EXPIRED）必须联动终止其下所有 ACTIVE binding 的
 *      使用权（撤销绑定 + 停调度，复用 suspendCampaignAccount）；
 *   2. [过期即禁登录红线] 联动必须传 disableUser=true —— 邀约过期 = 使用权
 *      终止，账户必须同步失去登录能力（数据保留，resume / 重开可恢复），
 *      禁止过期路径保留可登录状态；
 *   3. 不做存量自愈：已处于 EXPIRED 的历史 campaign 一律不被自动触碰
 *      （不产生任何额外 binding 扫描/suspend 调用）；
 *   4. 无 ACTIVE binding 时零 suspend 调用（binding 路径不误伤）；
 *   5. 单账户失败不阻断 sweep 整体（下轮 tick 幂等重试）；
 *   6. [waitlist 补刀红线，2026-11-06] kind=TESTER 的 campaign ws 上无 binding
 *      行的 ACTIVE 成员必须被禁用（User→DISABLED + 调度置停 + 逐户审计）；
 *      kind≠TESTER（治理方 STANDARD ws）/ 同 ws 另有在授 campaign / 成员拥有
 *      STANDARD 成员关系（真实付费用户）/ 已 DISABLED 时一律零触碰（不误伤）。
 *
 * 单元测试走 mock prisma + mock account-suspend（与 governance-accounts-p1.test.ts 同模式）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  tokenFindMany: vi.fn(),
  tokenUpdateMany: vi.fn(),
  campaignFindMany: vi.fn(),
  campaignFindFirst: vi.fn(),
  campaignUpdateMany: vi.fn(),
  emailOutboxUpdateMany: vi.fn(),
  bindingFindMany: vi.fn(),
  workspaceFindUnique: vi.fn(),
  memberFindMany: vi.fn(),
  userUpdateMany: vi.fn(),
  scheduleUpdateMany: vi.fn(),
  transaction: vi.fn(),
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
      findFirst: mocks.campaignFindFirst,
      updateMany: mocks.campaignUpdateMany,
    },
    inviteEmailOutbox: {
      updateMany: mocks.emailOutboxUpdateMany,
    },
    testerWorkspaceBinding: {
      findMany: mocks.bindingFindMany,
    },
    workspace: {
      findUnique: mocks.workspaceFindUnique,
    },
    workspaceMember: {
      findMany: mocks.memberFindMany,
    },
    user: {
      updateMany: mocks.userUpdateMany,
    },
    userSchedule: {
      updateMany: mocks.scheduleUpdateMany,
    },
    $transaction: mocks.transaction,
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
  // 联动 3b（waitlist 补刀）默认路径：TESTER ws、无在授 campaign、无成员、
  // 事务不产生禁用（各用例按需用 mockResolvedValueOnce 覆盖）
  mocks.workspaceFindUnique.mockResolvedValue({ kind: "TESTER" })
  mocks.campaignFindFirst.mockResolvedValue(null)
  mocks.memberFindMany.mockResolvedValue([])
  mocks.userUpdateMany.mockResolvedValue({ count: 0 })
  mocks.scheduleUpdateMany.mockResolvedValue({ count: 0 })
  mocks.transaction.mockResolvedValue([{ count: 0 }, { count: 0 }])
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

    // testerWorkspaceBinding 仅在联动 3 查询一次（无 relation 过滤的存量扫描；
    // 联动 3b 的成员排除查询仅在 ws 有成员时触发，此处默认成员为空）
    expect(mocks.bindingFindMany).toHaveBeenCalledTimes(1)
    expect(mocks.bindingFindMany).toHaveBeenCalledWith({
      where: { campaignId: "cmp-1", status: "ACTIVE" },
      select: { bindingId: true },
    })
    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.suspendCampaignAccount).not.toHaveBeenCalled()
  })

  it("campaign 无 ACTIVE binding 时不调用 suspend（binding 路径不误伤）", async () => {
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

describe("sweepExpiredInviteAssets 联动 3b：waitlist 无 binding 账户补刀（2026-11-06）", () => {
  it("[长期红线] waitlist 无 binding 的 TESTER 成员必须被禁用 + 调度置停 + 逐户审计（补刀红线）", async () => {
    arrangeExpiredCampaign("cmp-wl", "ws-wl")
    // 联动 3：无 ACTIVE binding（waitlist 形态天然无 binding 行）
    mocks.bindingFindMany.mockResolvedValueOnce([])
    // 联动 3b：ws 成员 1 人、该 campaign 下无任何 binding 行
    mocks.memberFindMany.mockResolvedValueOnce([{ userId: "u-wait" }])
    mocks.bindingFindMany.mockResolvedValueOnce([])
    // 成员全部成员关系均为 TESTER（纯邀约账户）
    mocks.memberFindMany.mockResolvedValueOnce([
      { workspace: { kind: "TESTER" } },
    ])
    // 事务：User 禁用成功 + 调度置停
    mocks.transaction.mockResolvedValueOnce([{ count: 1 }, { count: 2 }])

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(1)
    expect(mocks.userUpdateMany).toHaveBeenCalledWith({
      where: { id: "u-wait", status: "ACTIVE" },
      data: { status: "DISABLED" },
    })
    expect(mocks.scheduleUpdateMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-wl", enabled: true },
      data: { enabled: false },
    })
    // 逐户 high 审计（M-12 口径），且不误触 suspendCampaignAccount（无 binding 行）
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-wl",
        actor: "system",
        action: "tester.account.suspend",
        targetType: "User",
        targetId: "u-wait",
        riskLevel: "high",
      }),
    )
    expect(mocks.suspendCampaignAccount).not.toHaveBeenCalled()
  })

  it("[长期红线] campaign ws kind≠TESTER（治理方 STANDARD ws）时零触碰（防误伤治理方账户）", async () => {
    arrangeExpiredCampaign("cmp-std", "ws-admin")
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.workspaceFindUnique.mockResolvedValueOnce({ kind: "STANDARD" })

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.memberFindMany).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
    // campaign 关闭审计照常；不得出现补刀禁用审计
    expect(mocks.writeAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tester.account.suspend" }),
    )
  })

  it("[长期红线] 同 ws 另有 ACTIVE 未过期 campaign（在授窗口）时整体跳过（不破坏在授资格）", async () => {
    arrangeExpiredCampaign("cmp-both", "ws-both")
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.campaignFindFirst.mockResolvedValueOnce({ campaignId: "cmp-active-2" })

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.memberFindMany).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tester.account.suspend" }),
    )
  })

  it("[长期红线] 成员拥有 STANDARD 成员关系（真实付费用户）时跳过该成员（不误伤付费用户）", async () => {
    arrangeExpiredCampaign("cmp-mix", "ws-mix")
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([{ userId: "u-paid" }])
    mocks.bindingFindMany.mockResolvedValueOnce([])
    // 该用户另持 STANDARD 成员关系 → 非纯邀约账户
    mocks.memberFindMany.mockResolvedValueOnce([
      { workspace: { kind: "STANDARD" } },
    ])

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
    expect(mocks.scheduleUpdateMany).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tester.account.suspend" }),
    )
  })

  it("成员已被禁用（事务 count=0）时幂等跳过、不写审计", async () => {
    arrangeExpiredCampaign("cmp-dup", "ws-dup")
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([{ userId: "u-already" }])
    mocks.bindingFindMany.mockResolvedValueOnce([])
    mocks.memberFindMany.mockResolvedValueOnce([
      { workspace: { kind: "TESTER" } },
    ])
    mocks.transaction.mockResolvedValueOnce([{ count: 0 }, { count: 0 }])

    const result = await sweepExpiredInviteAssets()

    expect(result.suspendedAccounts).toBe(0)
    expect(mocks.userUpdateMany).toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tester.account.suspend" }),
    )
  })

  it("有 binding 行的成员不重复补刀（联动 3 已处理 ACTIVE、REVOKED 存量归 backfill）", async () => {
    arrangeExpiredCampaign("cmp-bound", "ws-bound")
    mocks.bindingFindMany.mockResolvedValueOnce([{ bindingId: "b-active" }])
    mocks.suspendCampaignAccount.mockResolvedValueOnce({
      kind: "success",
      disabledUserCount: 1,
    })
    // 联动 3b：ws 成员与 binding 属同一用户 → 排除，不重复禁用
    mocks.memberFindMany.mockResolvedValueOnce([{ userId: "u-bound" }])
    mocks.bindingFindMany.mockResolvedValueOnce([{ userId: "u-bound" }])

    const result = await sweepExpiredInviteAssets()

    // 仅联动 3 的 1 次（binding 路径），补刀不重复计数
    expect(result.suspendedAccounts).toBe(1)
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tester.account.suspend" }),
    )
  })
})
