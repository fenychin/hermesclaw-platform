// @vitest-environment node
/**
 * extendOrReopenInviteCampaign 延期 / 重开服务测试（2026-10-25）
 *
 * [长期红线] 断言要点：
 *   1. EXPIRED/CLOSED 重开：状态拨回 ACTIVE + 清理 closedAt/closedReason +
 *      audit invite.campaign.reopen（high）+ 联动恢复使用权；
 *   2. 重开基准：原过期时间已过去 → 新过期时间 = now + extendDays（保证完整窗口）；
 *   3. 单次延期上限 7 天（>7 → invalid-days，零写操作）；
 *   4. ACTIVE 纯延期：状态不变、audit invite.campaign.extend（medium）、
 *      基准 = 原过期时间、无联动（不 resume / 不补建）；
 *   5. 重开联动：REVOKED 绑定逐个 resume（幂等短路计入）；binding 仍 ACTIVE
 *      但账户被禁用（存量补刀形态）的账户同样恢复（2026-11-14 修复）；已兑换
 *      但无绑定行的历史用户补建绑定（workspaceId = campaign.workspaceId，
 *      tokenId 关联，已绑定用户跳过）；单账户 resume 失败不阻断整体；
 *   6. REJECTED/DRAFT → invalid-status；not-found 短路。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  campaignFindUnique: vi.fn(),
  transaction: vi.fn(),
  bindingFindMany: vi.fn(),
  bindingCreateMany: vi.fn(),
  redeemedTokenFindMany: vi.fn(),
  userFindMany: vi.fn(),
  auditLogCreate: vi.fn(),
  resumeCampaignAccount: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inviteCampaign: { findUnique: mocks.campaignFindUnique },
    $transaction: mocks.transaction,
    testerWorkspaceBinding: {
      findMany: mocks.bindingFindMany,
      createMany: mocks.bindingCreateMany,
    },
    inviteToken: { findMany: mocks.redeemedTokenFindMany },
    user: { findMany: mocks.userFindMany },
    auditLog: { create: mocks.auditLogCreate },
  },
}))

vi.mock("@/lib/server/account-suspend", () => ({
  resumeCampaignAccount: mocks.resumeCampaignAccount,
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, error: mocks.loggerError, warn: vi.fn() },
}))

import {
  extendOrReopenInviteCampaign,
  MAX_EXTEND_DAYS,
} from "../reopen-extend"
import { AuditAction } from "@orrix/agent-os/event-contracts"

const NOW = new Date("2026-10-25T03:00:00Z")

const EXPIRED_CAMPAIGN = {
  campaignId: "camp-expired",
  status: "EXPIRED",
  expiresAt: new Date("2026-10-05T00:00:00Z"),
  workspaceId: "ws-user-abc",
}

function txMock() {
  return {
    inviteCampaign: { update: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    inviteToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
  }
}

function mockTransaction(tx: ReturnType<typeof txMock>) {
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  // 默认：campaign 下 2 个 REVOKED 绑定 + 1 个 ACTIVE（已绑定用户），无禁用账户
  mocks.bindingFindMany.mockResolvedValue([
    { bindingId: "b-1", userId: "u-1", status: "REVOKED" },
    { bindingId: "b-2", userId: "u-2", status: "REVOKED" },
    { bindingId: "b-3", userId: "u-already-bound", status: "ACTIVE" },
  ])
  mocks.userFindMany.mockResolvedValue([])
  mocks.redeemedTokenFindMany.mockResolvedValue([
    { redeemedByUserId: "u-hist-1", tokenId: "t-1" },
    { redeemedByUserId: "u-hist-2", tokenId: "t-2" },
    { redeemedByUserId: "u-already-bound", tokenId: "t-3" },
  ])
  mocks.resumeCampaignAccount.mockResolvedValue({ kind: "success", bindingId: "x" })
  mocks.bindingCreateMany.mockResolvedValue({ count: 2 })
})

describe("extendOrReopenInviteCampaign", () => {
  it("EXPIRED 重开：状态拨回 ACTIVE + 清理 closedAt/closedReason + reopen 审计", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue(EXPIRED_CAMPAIGN)

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.action).toBe("reopened")
    expect(r.previousStatus).toBe("EXPIRED")

    const updateArgs = tx.inviteCampaign.update.mock.calls[0][0]
    expect(updateArgs.where).toEqual({ campaignId: "camp-expired" })
    expect(updateArgs.data.status).toBe("ACTIVE")
    expect(updateArgs.data.closedAt).toBeNull()
    expect(updateArgs.data.closedReason).toBeNull()

    // 重开基准 = now（原过期时间已过去）→ 新过期 = now + 7 天
    const expected = new Date(NOW)
    expected.setDate(expected.getDate() + 7)
    expect(updateArgs.data.expiresAt.toISOString()).toBe(expected.toISOString())
    expect(r.newExpiresAt).toBe(expected.toISOString())

    // 事务内审计 = reopen（high）
    const txAudit = tx.auditLog.create.mock.calls[0][0]
    expect(txAudit.data.action).toBe(AuditAction.INVITE_CAMPAIGN_REOPEN)
    expect(txAudit.data.riskLevel).toBe("high")
    expect(txAudit.data.detail).toContain("原状态 EXPIRED")
    // 联动汇总审计
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1)
    expect(mocks.auditLogCreate.mock.calls[0][0].data.detail).toContain("补建历史绑定 2 个")
  })

  it("重开联动：REVOKED 绑定逐个 resume，历史兑换用户补建绑定（已绑定者跳过）", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue(EXPIRED_CAMPAIGN)

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.resumedBindings).toBe(2)
    expect(r.provisionedBindings).toBe(2)

    expect(mocks.resumeCampaignAccount).toHaveBeenCalledTimes(2)
    expect(mocks.resumeCampaignAccount).toHaveBeenCalledWith({
      bindingId: "b-1",
      campaignId: "camp-expired",
      actor: "admin-1",
      reason: "campaign_reopened",
    })

    const createArgs = mocks.bindingCreateMany.mock.calls[0][0]
    expect(createArgs.skipDuplicates).toBe(true)
    expect(createArgs.data).toHaveLength(2)
    expect(createArgs.data[0]).toEqual({
      userId: "u-hist-1",
      workspaceId: "ws-user-abc",
      campaignId: "camp-expired",
      tokenId: "t-1",
      role: "MEMBER",
      status: "ACTIVE",
    })
    expect(createArgs.data.map((x: { userId: string }) => x.userId)).not.toContain("u-already-bound")
  })

  it("重开联动：binding 仍 ACTIVE 但账户被禁用 → 同样走恢复（2026-11-14 修复）", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue(EXPIRED_CAMPAIGN)
    mocks.bindingFindMany.mockResolvedValue([
      { bindingId: "b-legacy", userId: "u-disabled", status: "ACTIVE" },
    ])
    mocks.userFindMany.mockResolvedValue([{ id: "u-disabled" }])
    mocks.redeemedTokenFindMany.mockResolvedValue([])

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.resumedBindings).toBe(1)
    expect(mocks.resumeCampaignAccount).toHaveBeenCalledWith({
      bindingId: "b-legacy",
      campaignId: "camp-expired",
      actor: "admin-1",
      reason: "campaign_reopened",
    })
    // 只查 campaign 内 DISABLED 用户
    expect(mocks.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "DISABLED" }),
      }),
    )
    // 该账户已有绑定，不得走「历史无绑定用户」补建
    expect(mocks.bindingCreateMany).not.toHaveBeenCalled()
  })

  it("重开联动（waitlist 形态）：先补建绑定再恢复，禁用账户重开后可真正登录", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue(EXPIRED_CAMPAIGN)
    // 首次查询：该活动此前没有任何 binding 行（waitlist 审批形态）
    // 补建后二次查询：返回新补建的 ACTIVE 绑定
    mocks.bindingFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { bindingId: "b-new", userId: "u-new", status: "ACTIVE" },
      ])
    mocks.redeemedTokenFindMany.mockResolvedValue([
      { redeemedByUserId: "u-new", tokenId: "t-new" },
    ])
    mocks.bindingCreateMany.mockResolvedValue({ count: 1 })
    mocks.userFindMany.mockResolvedValue([{ id: "u-new" }])

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.provisionedBindings).toBe(1)
    // 补建出的绑定也进入恢复候选集，账户才能真正从 DISABLED 恢复
    expect(r.resumedBindings).toBe(1)
    expect(mocks.resumeCampaignAccount).toHaveBeenCalledWith({
      bindingId: "b-new",
      campaignId: "camp-expired",
      actor: "admin-1",
      reason: "campaign_reopened",
    })
    // 顺序红线：必须先补建绑定，再执行 resume
    expect(mocks.bindingCreateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.resumeCampaignAccount.mock.invocationCallOrder[0],
    )
  })

  it("单账户 resume 失败不阻断其余账户与整体成功", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue(EXPIRED_CAMPAIGN)
    mocks.resumeCampaignAccount
      .mockRejectedValueOnce(new Error("db error"))
      .mockResolvedValueOnce({ kind: "success", bindingId: "b-2" })

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.resumedBindings).toBe(1)
    expect(mocks.loggerError).toHaveBeenCalled()
  })

  it("ACTIVE 纯延期：状态不变、extend 审计（medium）、基准 = 原过期时间、零联动", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue({
      campaignId: "camp-active",
      status: "ACTIVE",
      expiresAt: new Date("2026-11-20T00:00:00Z"),
      workspaceId: "ws-admin",
    })

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-active",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.action).toBe("extended")
    expect(r.resumedBindings).toBe(0)
    expect(r.provisionedBindings).toBe(0)

    const updateArgs = tx.inviteCampaign.update.mock.calls[0][0]
    expect(updateArgs.data.status).toBeUndefined()
    expect(updateArgs.data.closedAt).toBeUndefined()
    const expected = new Date("2026-11-20T00:00:00Z")
    expected.setDate(expected.getDate() + 7)
    expect(updateArgs.data.expiresAt.toISOString()).toBe(expected.toISOString())

    const txAudit = tx.auditLog.create.mock.calls[0][0]
    expect(txAudit.data.action).toBe(AuditAction.INVITE_CAMPAIGN_EXTEND)
    expect(txAudit.data.riskLevel).toBe("medium")

    expect(mocks.resumeCampaignAccount).not.toHaveBeenCalled()
    expect(mocks.bindingCreateMany).not.toHaveBeenCalled()
    expect(mocks.auditLogCreate).not.toHaveBeenCalled()
  })

  it("延期天数超过一周上限 → invalid-days 且零写操作", async () => {
    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-x",
      actor: "admin-1",
      extendDays: MAX_EXTEND_DAYS + 1,
    })
    expect(r).toEqual({ kind: "invalid-days" })
    expect(mocks.campaignFindUnique).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it("REJECTED / DRAFT 状态 → invalid-status", async () => {
    mocks.campaignFindUnique.mockResolvedValue({
      campaignId: "camp-rej",
      status: "REJECTED",
      expiresAt: NOW,
      workspaceId: "ws-x",
    })
    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-rej",
      actor: "admin-1",
      extendDays: 7,
    })
    expect(r).toEqual({ kind: "invalid-status", status: "REJECTED" })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it("campaign 不存在 → not-found", async () => {
    mocks.campaignFindUnique.mockResolvedValue(null)
    const r = await extendOrReopenInviteCampaign({
      campaignId: "nope",
      actor: "admin-1",
      extendDays: 7,
    })
    expect(r).toEqual({ kind: "not-found" })
  })

  it("CLOSED 重开与 EXPIRED 同语义", async () => {
    const tx = txMock()
    mockTransaction(tx)
    mocks.campaignFindUnique.mockResolvedValue({
      ...EXPIRED_CAMPAIGN,
      status: "CLOSED",
    })

    const r = await extendOrReopenInviteCampaign({
      campaignId: "camp-expired",
      actor: "admin-1",
      extendDays: 7,
    })

    expect(r.kind).toBe("success")
    if (r.kind !== "success") return
    expect(r.action).toBe("reopened")
    expect(r.previousStatus).toBe("CLOSED")
    const updateArgs = tx.inviteCampaign.update.mock.calls[0][0]
    expect(updateArgs.data.status).toBe("ACTIVE")
  })
})
