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
 *   - 联动 3b：waitlist 形态补刀（2026-11-06 ADMIN 反馈）。waitlist 审批创建
 *     的账户天然无 binding 行（campaign.workspaceId 即用户 TESTER ws），不经过
 *     联动 3 的 binding 扫描 —— 过期后账户仍 ACTIVE 可登录，仅被请求级守卫
 *     fail-closed 拦住请求（生产实测表现为「能登录但无法安装行业包」的治理
 *     误解）。联动 3b 按 backfill-disable-stale-tester-accounts.ts 同款口径
 *     禁用该 TESTER ws 上无 binding 的 ACTIVE 成员（kind=TESTER 才参与，
 *     防止 redeem 形态 campaign.workspaceId 指向治理方 STANDARD ws 时误伤）。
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

      // 联动 3b：waitlist 形态补刀（2026-11-06）—— 无 binding 行的 waitlist
      // 账户不经过联动 3，过期后仍可登录（见文件头说明）。单次失败不阻断
      // sweep 整体（账户保持 ACTIVE，由守卫 403 兜底阻断请求，存量部分归
      // backfill-disable-stale-tester-accounts.ts 清扫）。
      try {
        result.suspendedAccounts += await suspendWaitlistWorkspaceUsers(
          row.campaignId,
          row.workspaceId,
        )
      } catch (error) {
        logger.error(
          `[sweep-expiry] campaign=${row.campaignId} waitlist 补刀失败（不阻断 sweep）`,
          { error },
        )
      }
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

/**
 * waitlist 形态补刀：禁用 campaign 直挂 TESTER ws 上「无 binding 行」的 ACTIVE
 * 成员（2026-11-06 ADMIN 反馈，见文件头联动 3b 说明）。
 *
 * 口径与 prisma/backfill-disable-stale-tester-accounts.ts / tester-binding-guard
 * fail-closed 一致：
 *   - 仅 workspace.kind=TESTER 参与（redeem 形态 campaign.workspaceId 指向
 *     治理方 STANDARD ws，必须零触碰，防止误伤治理方账户）；
 *   - 该 ws 上若另有 ACTIVE 未过期 campaign（在授窗口），整体跳过 ——
 *     与守卫「waitlist 窗口内放行」的放行口径对称，不破坏在授资格；
 *   - 仅处理完全无 binding 行的成员（有 binding 行的由联动 3 处理 ACTIVE、
 *     REVOKED 存量归 backfill，本联动不重复触碰，维持「不做存量自愈」边界）；
 *   - 候选成员若拥有任一 STANDARD 成员关系则跳过（真实付费用户不因邀约过期
 *     被禁，与 backfill「任一 STANDARD 成员关系 → 非邀约账户」口径一致）；
 *   - User ACTIVE→DISABLED + 该 ws 内 enabled UserSchedule 置停 + 逐户
 *     high 审计（M-12 逐户审计口径）；不撤销绑定（无行可撤）、不取消进行中
 *     run（与 backfill 口径一致：guard 403 + 调度置停已切断后续使用）。
 */
async function suspendWaitlistWorkspaceUsers(
  campaignId: string,
  workspaceId: string,
): Promise<number> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { kind: true },
  })
  if (ws?.kind !== "TESTER") return 0

  // 在授窗口保护：同 ws 另有 ACTIVE 未过期 campaign 时不补刀（不破坏在授资格）
  const stillActiveCampaign = await prisma.inviteCampaign.findFirst({
    where: { workspaceId, status: "ACTIVE", expiresAt: { gt: new Date() } },
    select: { campaignId: true },
  })
  if (stillActiveCampaign) return 0

  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId },
    select: { userId: true },
  })
  if (members.length === 0) return 0

  // 排除有任何 binding 行的成员（联动 3 已处理 ACTIVE；REVOKED 存量归 backfill）
  const memberIds = members.map((m) => m.userId)
  const boundBindings = await prisma.testerWorkspaceBinding.findMany({
    where: { campaignId, userId: { in: memberIds } },
    select: { userId: true },
  })
  const boundUserIds = new Set(boundBindings.map((b) => b.userId))

  let disabled = 0
  for (const userId of memberIds) {
    if (boundUserIds.has(userId)) continue
    try {
      // 真实付费用户保护：任一 STANDARD 成员关系 → 非纯邀约账户，跳过
      const memberships = await prisma.workspaceMember.findMany({
        where: { userId },
        select: { workspace: { select: { kind: true } } },
      })
      if (memberships.some((m) => m.workspace.kind !== "TESTER")) continue

      // User 禁用 + 该 ws 调度置停（同事务；count=0 幂等跳过）
      const [userUpdate] = await prisma.$transaction([
        prisma.user.updateMany({
          where: { id: userId, status: "ACTIVE" },
          data: { status: "DISABLED" },
        }),
        prisma.userSchedule.updateMany({
          where: { workspaceId, enabled: true },
          data: { enabled: false },
        }),
      ])
      if (userUpdate.count === 0) continue
      disabled++

      // 逐户 high 审计（批量禁用账户的合规依据，M-12 口径）
      await writeAuditLog({
        workspaceId,
        actor: "system",
        action: AuditAction.TESTER_ACCOUNT_SUSPEND,
        targetType: "User",
        targetId: userId,
        detail: `Campaign 过期联动禁用 waitlist 无 binding 账户`,
        riskLevel: "high",
        triggeredBy: "system",
        contextSnapshot: {
          campaignId,
          workspaceId,
          userId,
          form: "waitlist-no-binding",
          reason: "campaign_expired",
          previousStatus: "ACTIVE",
          newStatus: "DISABLED",
        },
      })
    } catch (error) {
      // 单账户失败不阻断其余成员补刀，也不阻断 sweep 整体
      logger.error(
        `[sweep-expiry] campaign=${campaignId} waitlist 补刀 user=${userId} 失败`,
        { error },
      )
    }
  }
  return disabled
}
