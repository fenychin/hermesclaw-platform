/**
 * POST /api/governance/invite-campaigns/[campaignId]/revoke
 *
 * 三域归属：Hermes / Governance
 *
 * 关闭 Campaign + 联动 revoke 所有 ISSUED 状态的 Token。
 * 高风险（PENDING_APPROVAL）也可 revoke。
 * RBAC：ADMIN+
 *
 * P0-11 修复：事务前加 checkAutomationGate 高风险门禁（revoke 会禁用用户账户，定为 high）。
 *
 * 2026-10-23 修复「已过期仍可用」死锁：EXPIRED 不再 409 短路，允许对已过期
 * campaign 执行补刀关闭 —— 事务内级联（撤销 ACTIVE binding + 禁用账户 +
 * 取消未发送邮件）照常执行，状态置为 CLOSED（closedReason 记录补刀语境）。
 * 此前 sweep 将 campaign 标记 EXPIRED 后，本端点的 409 让管理员失去唯一的
 * 批量封禁通道（extend 也仅 ACTIVE 可用），已过期邀约的 tester 永久可用。
 * 仅 CLOSED（已完整级联）保持 409。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"
import { sanitizeAuditReason } from "@/lib/server/audit-text"
import { fingerprintEmail } from "@/lib/server/invite/token-hash"
import { resolveInviteCampaignAccess } from "@/lib/server/invite/campaign-access"

const RevokeRequestSchema = z.object({
  reason: z.string().max(500).optional(),
  confirm: z.boolean().optional(),
}).optional()

export const POST = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const actor = ctx.userId ?? "system"
    const { campaignId } = await routeContext.params

    const body = await request.json().catch(() => null)
    const parsed = RevokeRequestSchema.safeParse(body)
    // P3-S7：reason 统一清洗（trim + 控制符剔除 + 截断）
    const reason = parsed.success ? sanitizeAuditReason(parsed.data?.reason) : undefined
    const confirmed = parsed.success ? parsed.data?.confirm === true : false

    // 1. 校验 Campaign 存在并拥有访问权（支持 ADMIN 跨 workspace 管理审批邀约）
    const access = await resolveInviteCampaignAccess(campaignId, ctx)
    if (!access.ok) return access.response
    const campaign = access.campaign

    // 2026-10-23 修复：仅 CLOSED 拒绝（已完整级联，无需重复关闭）；
    // EXPIRED 放行走同一级联事务（补刀封禁），解除「过期后无法封账户」死锁
    if (campaign.status === "CLOSED") {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_ALREADY_CLOSED",
          message: `Campaign 已是 ${campaign.status} 状态，无法再次关闭`,
        },
        { status: 409 },
      )
    }

    // P0-11 修复：事务前加 approval gate（revoke 会禁用用户账户，高风险）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "high",
      confirmed,
      actionName: `关闭 InviteCampaign ${campaignId} 并撤销 Token`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor,
        action: "invite_campaign.revoke.gate.blocked",
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign revoke 被门禁拦截（workspace level=${workspaceAutomationLevel}）`,
        riskLevel: "high",
        workspaceId: campaign.campaignWorkspaceId,
        contextSnapshot: {
          campaignId,
          previousStatus: campaign.status,
          reason: reason ?? null,
          gateLevel: gate.level ?? null,
        },
      })
      return NextResponse.json(
        {
          success: false,
          error: "APPROVAL_GATE_BLOCKED",
          message: "关闭 InviteCampaign 为高风险操作，需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
      )
    }

    // 2. 事务内：关闭 Campaign + 联动 revoke ISSUED token
    try {
      const result = await prisma.$transaction(async (tx) => {
        // 更新 Campaign
        await tx.inviteCampaign.update({
          where: { campaignId },
          data: {
            status: "CLOSED",
            closedAt: new Date(),
            closedReason: reason ?? null,
          },
        })
        await tx.auditLog.create({
          data: {
            workspaceId: campaign.campaignWorkspaceId,
            actor,
            action: AuditAction.INVITE_CAMPAIGN_CLOSE,
            targetType: "InviteCampaign",
            targetId: campaignId,
            // P3-S7：detail 落 reason 指纹而非明文
            detail: `关闭 InviteCampaign${reason ? `: reasonFingerprint=${fingerprintEmail(reason)}` : ""}`,
            riskLevel: "medium",
            status: "success",
            contextSnapshot: {
              previousStatus: campaign.status,
              reason,
            },
          },
        })

        // 联动 revoke 所有 ISSUED token
        const revokedTokens = await tx.inviteToken.updateMany({
          where: { campaignId, status: "ISSUED" },
          data: {
            status: "REVOKED",
            revokedAt: new Date(),
            revokedReason: `campaign_closed:${campaignId}`,
          },
        })

        // 为每个被 revoke 的 token 写 audit
        if (revokedTokens.count > 0) {
          await tx.auditLog.create({
            data: {
              workspaceId: campaign.campaignWorkspaceId,
              actor: "system",
              action: AuditAction.INVITE_TOKEN_REVOKE,
              targetType: "InviteToken",
              targetId: `${campaignId}:summary`,
              detail: `联动 revoke ${revokedTokens.count} 个 ISSUED token`,
              riskLevel: "low",
              status: "success",
              contextSnapshot: {
                campaignId,
                revokedCount: revokedTokens.count,
                reason: `campaign_closed:${campaignId}`,
              },
            },
          })
        }

        // P1 联动：取消所有未发送 email outbox
        const cancelledEmails = await tx.inviteEmailOutbox.updateMany({
          where: {
            campaignId,
            status: { in: ["PENDING", "DISPATCHING"] },
          },
          data: {
            status: "CANCELLED",
            failureReason: `campaign_closed:${campaignId}`,
          },
        })
        if (cancelledEmails.count > 0) {
          await tx.auditLog.create({
            data: {
              workspaceId: campaign.campaignWorkspaceId,
              actor: ctx.userId ?? "system",
              action: AuditAction.INVITE_EMAIL_OUTBOX_CANCELLED,
              targetType: "InviteEmailOutbox",
              targetId: `${campaignId}:summary`,
              detail: `Campaign 关闭，取消 ${cancelledEmails.count} 个未发送邮件 outbox`,
              riskLevel: "low",
              status: "success",
              contextSnapshot: {
                campaignId,
                cancelledCount: cancelledEmails.count,
                reason: `campaign_closed:${campaignId}`,
              },
            },
          })
        }

        // P1 联动：撤销该 Campaign 下所有 ACTIVE 的 TesterWorkspaceBinding
        // —— 条件 updateMany WHERE status='ACTIVE' → REVOKED（防并发）
        const revokedBindings = await tx.testerWorkspaceBinding.updateMany({
          where: { campaignId, status: "ACTIVE" },
          data: {
            status: "REVOKED",
            revokedAt: new Date(),
            revokedBy: "system",
          },
        })

        if (revokedBindings.count > 0) {
          // 获取被撤销 binding 的 userId，禁用其账户
          const revokedBindingRecords = await tx.testerWorkspaceBinding.findMany({
            where: { campaignId, status: "REVOKED", revokedAt: { not: null } },
            select: { userId: true, bindingId: true },
          })
          const disabledUserIds = [...new Set(revokedBindingRecords.map((r) => r.userId))]

          if (disabledUserIds.length > 0) {
            await tx.user.updateMany({
              where: { id: { in: disabledUserIds }, status: "ACTIVE" },
              data: { status: "DISABLED" },
            })
          }

          await tx.auditLog.create({
            data: {
              workspaceId: campaign.campaignWorkspaceId,
              actor: "system",
              action: AuditAction.TESTER_BINDING_REVOKE,
              targetType: "TesterWorkspaceBinding",
              targetId: `${campaignId}:summary`,
              detail: `Campaign 关闭，联动撤销 ${revokedBindings.count} 个 ACTIVE TesterWorkspaceBinding，禁用 ${disabledUserIds.length} 个用户账户`,
              riskLevel: "medium",
              status: "success",
              contextSnapshot: {
                campaignId,
                revokedCount: revokedBindings.count,
                disabledUserCount: disabledUserIds.length,
                reason: `campaign_closed:${campaignId}`,
                revokedBy: "system",
                previousStatus: "ACTIVE",
              },
            },
          })

          // M-12 修复：为每个被禁用的用户写个体审计日志
          // —— 批量禁用账户是高风险操作，每个用户必须有独立审计记录以支持溯源
          // —— summary 审计仅供聚合视图，个体审计才是合规依据
          for (const userId of disabledUserIds) {
            await tx.auditLog.create({
              data: {
                workspaceId: campaign.campaignWorkspaceId,
                actor,
                action: AuditAction.TESTER_BINDING_REVOKE,
                targetType: "User",
                targetId: userId,
                detail: `Campaign ${campaignId} 关闭，联动禁用用户账户`,
                riskLevel: "high",
                status: "success",
                contextSnapshot: {
                  campaignId,
                  userId,
                  reason: `campaign_closed:${campaignId}`,
                  revokedBy: actor,
                  previousStatus: "ACTIVE",
                  newStatus: "DISABLED",
                },
              },
            })
          }
        }

        return {
          revokedCount: revokedTokens.count,
          revokedBindingCount: revokedBindings.count,
        }
      })

      return NextResponse.json(
        {
          success: true,
          campaignId,
          revokedTokenCount: result.revokedCount,
          revokedBindingCount: result.revokedBindingCount,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[POST /api/governance/invite-campaigns/[id]/revoke] failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_CAMPAIGN_REVOKE_FAILED",
          message: "InviteCampaign 关闭失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
