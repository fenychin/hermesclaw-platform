/**
 * InviteCampaign 延期 / 重开服务（2026-10-25）
 *
 * 三域归属：Hermes / Governance
 *
 * 需求：已过期（EXPIRED）或已关闭（CLOSED）的邀约可延期并重新开启使用权，
 * **每次延期上限一周**（MAX_EXTEND_DAYS=7），到期后由既有的
 * sweep-expiry 每小时巡检自动关闭（auto-expired-by-cron），形成
 * 「延期一周 → 自动关停」的循环以节约 token 成本。
 *
 * 状态语义：
 *   - ACTIVE  → 纯延期（expiresAt 顺延，状态不变，中风险门禁）；
 *   - EXPIRED/CLOSED → 重开（状态拨回 ACTIVE、清理 closedAt/closedReason，
 *     高风险门禁 + confirm），并联动恢复使用权：
 *     a) 批量 resume 该活动下所有 REVOKED 绑定（复用 resumeCampaignAccount，
 *        逐账户审计 tester.account.resume，幂等短路安全）；
 *     b) 为「已兑换建号但无绑定行」的历史用户补建 ACTIVE 绑定（治理闭环前的
 *        存量数据，如生产 2026-08~10 的兑换）—— 补建后这些账户才纳入
 *        suspend/resume/TESTER 绑定守卫的管辖，未来 sweep 才能正确关停。
 *
 * 绑定补建的 workspaceId 取 campaign.workspaceId：审批流把 Campaign 建在
 * 受邀人自己的工作区下（ws-user-*，kind=TESTER），经生产数据核实 12/12
 * 历史兑换用户均为该工作区成员，数据驱动无需特判。
 *
 * 审计：invite.campaign.extend（纯延期）/ invite.campaign.reopen（重开，
 * 事务内一条状态变更 + 联动完成后一条汇总），均为 append-only。
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"
import { resumeCampaignAccount } from "@/lib/server/account-suspend"

/** 单次延期上限（天）——到期后由 sweep-expiry 每小时巡检自动关闭 */
export const MAX_EXTEND_DAYS = 7

const REOPENABLE_STATUSES = new Set(["ACTIVE", "EXPIRED", "CLOSED"])

export type ExtendOrReopenOutcome =
  | {
      kind: "not-found"
    }
  | {
      kind: "invalid-status"
      status: string
    }
  | {
      kind: "invalid-days"
    }
  | {
      kind: "success"
      action: "extended" | "reopened"
      previousStatus: string
      newExpiresAt: string
      extendedTokens: number
      resumedBindings: number
      provisionedBindings: number
    }

export async function extendOrReopenInviteCampaign(input: {
  campaignId: string
  actor: string
  extendDays: number
}): Promise<ExtendOrReopenOutcome> {
  const { campaignId, actor, extendDays } = input

  if (!Number.isInteger(extendDays) || extendDays < 1 || extendDays > MAX_EXTEND_DAYS) {
    return { kind: "invalid-days" }
  }

  const campaign = await prisma.inviteCampaign.findUnique({
    where: { campaignId },
    select: { campaignId: true, status: true, expiresAt: true, workspaceId: true },
  })
  if (!campaign) return { kind: "not-found" }
  if (!REOPENABLE_STATUSES.has(campaign.status)) {
    return { kind: "invalid-status", status: campaign.status }
  }

  const reopened = campaign.status !== "ACTIVE"
  const now = new Date()
  // ACTIVE 延期以现过期时间为基准；已过期/关闭（或 ACTIVE 但 sweep 尚未巡检到）
  // 以当前时间为基准 —— 保证重开后必然获得完整的延期窗口
  const base = campaign.expiresAt > now ? campaign.expiresAt : now
  const newExpiresAt = new Date(base)
  newExpiresAt.setDate(newExpiresAt.getDate() + extendDays)

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.inviteCampaign.update({
      where: { campaignId },
      data: {
        expiresAt: newExpiresAt,
        ...(reopened ? { status: "ACTIVE", closedAt: null, closedReason: null } : {}),
      },
    })

    await tx.auditLog.create({
      data: {
        workspaceId: campaign.workspaceId,
        actor,
        action: reopened ? AuditAction.INVITE_CAMPAIGN_REOPEN : AuditAction.INVITE_CAMPAIGN_EXTEND,
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: reopened
          ? `重开邀约（原状态 ${campaign.status}）+延期 ${extendDays} 天 → ${newExpiresAt.toISOString()}`
          : `延长有效期 +${extendDays} 天 → ${newExpiresAt.toISOString()}`,
        riskLevel: reopened ? "high" : "medium",
        status: "success",
        contextSnapshot: {
          campaignId,
          previousStatus: campaign.status,
          previousExpiresAt: campaign.expiresAt.toISOString(),
          newExpiresAt: newExpiresAt.toISOString(),
          extendDays,
        },
      },
    })

    // 联动延长所有未兑换（ISSUED）Token 的过期时间
    const updatedTokens = await tx.inviteToken.updateMany({
      where: { campaignId, status: "ISSUED" },
      data: { expiresAt: newExpiresAt },
    })

    return { updated, extendedTokens: updatedTokens.count }
  })

  let resumedBindings = 0
  let provisionedBindings = 0

  if (reopened) {
    // 联动 a：批量 resume 被暂停（REVOKED）的绑定 —— 逐账户走共享服务
    // （自带邮箱指纹校验 + tester.account.resume 审计 + 调度恢复），幂等短路安全；
    // 单账户失败不阻断其余账户（与 sweep 联动同风格，下轮重开可重试）。
    const revokedBindings = await prisma.testerWorkspaceBinding.findMany({
      where: { campaignId, status: "REVOKED" },
      select: { bindingId: true },
    })
    for (const binding of revokedBindings) {
      try {
        const r = await resumeCampaignAccount({
          bindingId: binding.bindingId,
          campaignId,
          actor,
          reason: "campaign_reopened",
        })
        if (r.kind === "success" || r.kind === "already-active") resumedBindings++
      } catch (error) {
        logger.error("[reopen-extend] 批量 resume 失败", {
          campaignId,
          bindingId: binding.bindingId,
          error: error instanceof Error ? error.message : "未知错误",
        })
      }
    }

    // 联动 b：为「已兑换建号但无绑定行」的历史用户补建 ACTIVE 绑定
    // （治理闭环前的存量数据；@@unique([userId, campaignId]) + skipDuplicates 幂等）
    const [redeemedTokens, existingBindings] = await Promise.all([
      prisma.inviteToken.findMany({
        where: { campaignId, redeemedByUserId: { not: null } },
        select: { redeemedByUserId: true, tokenId: true },
      }),
      prisma.testerWorkspaceBinding.findMany({
        where: { campaignId },
        select: { userId: true },
      }),
    ])
    const boundUserIds = new Set(existingBindings.map((b) => b.userId))
    const missing = redeemedTokens.filter(
      (t) => t.redeemedByUserId && !boundUserIds.has(t.redeemedByUserId),
    )
    if (missing.length > 0) {
      const created = await prisma.testerWorkspaceBinding.createMany({
        data: missing.map((t) => ({
          userId: t.redeemedByUserId!,
          workspaceId: campaign.workspaceId,
          campaignId,
          tokenId: t.tokenId,
          role: "MEMBER",
          status: "ACTIVE",
        })),
        skipDuplicates: true,
      })
      provisionedBindings = created.count
    }

    // 联动汇总审计（append-only，与事务内状态变更审计分离）
    try {
      await prisma.auditLog.create({
        data: {
          workspaceId: campaign.workspaceId,
          actor,
          action: AuditAction.INVITE_CAMPAIGN_REOPEN,
          targetType: "InviteCampaign",
          targetId: campaignId,
          detail: `重开联动: 恢复绑定 ${resumedBindings} 个, 补建历史绑定 ${provisionedBindings} 个`,
          riskLevel: "medium",
          status: "success",
          contextSnapshot: {
            campaignId,
            resumedBindings,
            provisionedBindings,
            revokedBindingCandidates: revokedBindings.length,
          },
        },
      })
    } catch (error) {
      logger.error("[reopen-extend] 联动汇总审计写入失败", {
        campaignId,
        error: error instanceof Error ? error.message : "未知错误",
      })
    }
  }

  logger.info("[reopen-extend] 完成", {
    campaignId,
    action: reopened ? "reopened" : "extended",
    extendDays,
    newExpiresAt: newExpiresAt.toISOString(),
    extendedTokens: result.extendedTokens,
    resumedBindings,
    provisionedBindings,
  })

  return {
    kind: "success",
    action: reopened ? "reopened" : "extended",
    previousStatus: campaign.status,
    newExpiresAt: newExpiresAt.toISOString(),
    extendedTokens: result.extendedTokens,
    resumedBindings,
    provisionedBindings,
  }
}
