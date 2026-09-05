/**
 * Invite Token / Campaign 过期清扫 —— Stage 7 补齐
 *
 * 三域归属：Hermes / Governance
 *
 * 设计：
 *   - Token 过期（expiresAt <= now）：
 *     UPDATE WHERE status='ISSUED' SET status='EXPIRED', expiredAt=now
 *     写 AuditLog(invite.token.expired, emailFingerprint)
 *   - Campaign 过期（expiresAt <= now AND status='ACTIVE'）：
 *     UPDATE SET status='EXPIRED', closedAt=now, closedReason='auto-expired-by-cron'
 *     写 AuditLog(invite.campaign.close)
 *
 * 调用方：P1 cron 路由 /api/cron/invite-sweep-expiry（与现有
 *   /api/cron/expire-approvals 等风格一致；不在 P0 范围；本函数是离线可
 *   单元测试的服务函数，路由可在 P1 接入）。
 *
 * 不实现：
 *   - countdown 提前通知（P2）
 *   - 给已过期但已 redeem 的 token 二次标记（P0 已通过 redeemTransaction
 *     内条件 UPDATE 覆盖）
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { writeAuditLog } from "@/lib/server/audit"

export interface SweepResult {
  expiredTokens: number
  expiredCampaigns: number
  scannedAt: string
}

export async function sweepExpiredInviteAssets(
  options?: { batchLimit?: number },
): Promise<SweepResult> {
  const batchLimit = options?.batchLimit ?? 500
  const now = new Date()
  const result: SweepResult = {
    expiredTokens: 0,
    expiredCampaigns: 0,
    scannedAt: now.toISOString(),
  }

  // ─── Token 过期扫描 ───
  // 仅扫描 expiresAt < now 且仍 ISSUED；REDEEMED/REVOKED 已是终态
  const expiredTokenRows = await prisma.inviteToken.findMany({
    where: {
      status: "ISSUED",
      expiresAt: { lt: now },
    },
    select: {
      tokenId: true,
      campaignId: true,
      email: true,
      emailFingerprint: true,
    },
    take: batchLimit,
  })

  // 一次取出所有相关 campaign 的 workspaceId 映射
  const campaignIds = Array.from(
    new Set(expiredTokenRows.map((r) => r.campaignId)),
  )
  const campaignRows = await prisma.inviteCampaign.findMany({
    where: { campaignId: { in: campaignIds } },
    select: { campaignId: true, workspaceId: true },
  })
  const workspaceIdByCampaign = new Map(
    campaignRows.map((c) => [c.campaignId, c.workspaceId]),
  )

  for (const row of expiredTokenRows) {
    // 条件 UPDATE：仅当 status='ISSUED' 时才能转 EXPIRED
    const u = await prisma.inviteToken.updateMany({
      where: { tokenId: row.tokenId, status: "ISSUED" },
      data: {
        status: "EXPIRED",
        expiredAt: now,
      },
    })
    if (u.count > 0) {
      result.expiredTokens++
      const workspaceId = workspaceIdByCampaign.get(row.campaignId)
      // campaign 已删除无法归属租户 → 跳过审计（不误挂系统工作区）
      if (!workspaceId) continue
      // P0-D 修复：经 writeAuditLog 统一入口（status=success 由 writeAuditLog 内部设置）
      await writeAuditLog({
        workspaceId,
        actor: "system",
        action: AuditAction.INVITE_TOKEN_EXPIRED,
        targetType: "InviteToken",
        targetId: row.tokenId,
        detail: `InviteToken 自动过期`,
        riskLevel: "low",
        triggeredBy: "system",
        contextSnapshot: {
          campaignId: row.campaignId,
          emailFingerprint: row.emailFingerprint,
          expiredAt: now.toISOString(),
          trigger: "sweep-stale",
        },
      })
    }
  }

  // ─── Campaign 过期扫描 ───
  const expiredCampaignRows = await prisma.inviteCampaign.findMany({
    where: {
      status: "ACTIVE",
      expiresAt: { lt: now },
    },
    select: {
      campaignId: true,
      workspaceId: true,
    },
    take: batchLimit,
  })

  for (const row of expiredCampaignRows) {
    const u = await prisma.inviteCampaign.updateMany({
      where: { campaignId: row.campaignId, status: "ACTIVE" },
      data: {
        status: "EXPIRED",
        closedAt: now,
        closedReason: "auto-expired-by-cron",
      },
    })
    if (u.count > 0) {
      result.expiredCampaigns++
      await writeAuditLog({
        workspaceId: row.workspaceId,
        actor: "system",
        action: AuditAction.INVITE_CAMPAIGN_CLOSE,
        targetType: "InviteCampaign",
        targetId: row.campaignId,
        detail: `Campaign 自动过期`,
        riskLevel: "low",
        triggeredBy: "system",
        contextSnapshot: {
          previousStatus: "ACTIVE",
          expiredAt: now.toISOString(),
          reason: "auto-expired-by-cron",
        },
      })
      // 联动 1：该 Campaign 下所有 ISSUED token 一并 EXPIRED
      const tokenUpdate = await prisma.inviteToken.updateMany({
        where: { campaignId: row.campaignId, status: "ISSUED" },
        data: {
          status: "EXPIRED",
          expiredAt: now,
          revokedReason: "campaign_expired",
        },
      })
      if (tokenUpdate.count > 0) {
        result.expiredTokens += tokenUpdate.count
      }

      // 联动 2：该 Campaign 下所有未发送邮件 outbox → CANCELLED
      const emailCancelResult = await prisma.inviteEmailOutbox.updateMany({
        where: {
          campaignId: row.campaignId,
          status: { in: ["PENDING", "DISPATCHING"] },
        },
        data: {
          status: "CANCELLED",
          failureReason: "campaign_expired",
        },
      })
      if (emailCancelResult.count > 0) {
        await writeAuditLog({
          workspaceId: row.workspaceId,
          actor: "system",
          action: AuditAction.INVITE_EMAIL_OUTBOX_CANCELLED,
          targetType: "InviteEmailOutbox",
          targetId: row.campaignId,
          detail: `Campaign 过期，取消 ${emailCancelResult.count} 个未发送邮件 outbox`,
          riskLevel: "low",
          triggeredBy: "system",
          contextSnapshot: {
            campaignId: row.campaignId,
            cancelledCount: emailCancelResult.count,
            reason: "campaign_expired",
          },
        })
      }
    }
  }

  return result
}
