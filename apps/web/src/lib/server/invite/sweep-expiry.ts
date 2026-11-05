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
 *   - 联动终止使用权（2026-11-05 治理修订「过期即禁登录」版）：
 *     该 campaign 下所有 ACTIVE binding 走 suspendCampaignAccount（disableUser=true）
 *     —— 撤销绑定 + 停调度 + 取消进行中 run + **禁用 User 账户**：
 *     邀约过期 = 使用权终止，账户必须同步失去登录能力（auth 层 jwt 回调
 *     fail-closed），杜绝「邀约已过期仍可登录旧版本」的治理误解。
 *     账户数据完整保留；管理员可通过 resume / campaign 重开（reopen-extend）
 *     随时恢复（resume 自带 DISABLED→ACTIVE 重激活）。
 *     （2026-10-23 曾短暂采用 disableUser=false「保留账户」版，依赖请求级
 *     TESTER 绑定守卫阻断 —— 但守卫只覆盖 withRBAC 路由且对无 binding 账户
 *     fail-open，生产事实证明拦不住，2026-11-05 改回账户级禁用。）
 *   - 不做存量自愈：已处于 EXPIRED 的历史 campaign 一律不自动触碰，是否补刀
 *     由管理员在详情页「关闭并暂停账户」显式决定（历史账户的批量兜底另见
 *     prisma/backfill-disable-stale-tester-accounts.ts 存量清扫脚本）。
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
import { logger } from "@/lib/logger"
import { suspendCampaignAccount } from "@/lib/server/account-suspend"

export interface SweepResult {
  expiredTokens: number
  expiredCampaigns: number
  /** 过期联动终止使用权的账户数（撤销绑定 + 停调度 + 禁用账户，数据保留可 resume 恢复） */
  suspendedAccounts: number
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
    suspendedAccounts: 0,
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

      // 联动 3：该 Campaign 下所有 ACTIVE binding → 终止使用权（2026-11-05 过期即禁登录）
      // —— disableUser=true：账户同步禁用，登录闸门（auth 层 jwt 回调查
      //    User.status）立即生效，已登录会话在下次 JWT 刷新时失效；
      //    数据完整保留，resume / campaign 重开可随时恢复。
      result.suspendedAccounts += await suspendCampaignBindings(row.campaignId)
    }
  }

  return result
}

/**
 * 终止某 campaign 下所有 ACTIVE binding 的使用权（撤销绑定 + 停调度 +
 * 禁用账户 + 取消进行中 run，逐账户审计）。
 * 复用 suspendCampaignAccount 共享服务并传 disableUser=true —— 2026-11-05
 * 治理修订「过期即禁登录」：账户同步失去登录能力，数据完整保留，
 * resume / campaign 重开（reopen-extend）可随时恢复。
 */
async function suspendCampaignBindings(campaignId: string): Promise<number> {
  const activeBindings = await prisma.testerWorkspaceBinding.findMany({
    where: { campaignId, status: "ACTIVE" },
    select: { bindingId: true },
  })
  let suspended = 0
  for (const binding of activeBindings) {
    try {
      const r = await suspendCampaignAccount({
        bindingId: binding.bindingId,
        campaignId,
        actor: "system",
        reason: "campaign_expired",
        disableUser: true,
      })
      if (r.kind === "success") suspended++
    } catch (error) {
      // 单账户失败不阻断其余账户的联动，也不阻断 sweep 整体（下轮 tick 幂等重试）
      logger.error(
        `[sweep-expiry] campaign=${campaignId} 联动终止使用权 binding=${binding.bindingId} 失败`,
        { error },
      )
    }
  }
  return suspended
}
