/**
 * POST /api/governance/invite-campaigns/[campaignId]/email-dispatch
 *
 * 三域归属：Hermes / Governance
 *
 * 手动触发 Campaign 的邮件批量投递。
 * 用于管理后台的"发送邀约邮件"按钮。
 *
 * 鉴权：ADMIN+
 * 安全：同一 campaign 的已发邮件不重复投递
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"

export const POST = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const workspaceId = ctx.workspaceId
    const actor = ctx.userId ?? "system"

    // 检查 campaign 存在且为 ACTIVE
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId, workspaceId },
      select: { status: true, name: true },
    })

    if (!campaign) {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_FOUND", message: "Campaign 不存在" },
        { status: 404 },
      )
    }

    if (campaign.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_ACTIVE", message: `Campaign 状态为 ${campaign.status}，仅 ACTIVE 状态可触发邮件投递` },
        { status: 409 },
      )
    }

    // 统计现有 email outbox 和可补发数
    const [existingCount, pendingCount] = await Promise.all([
      prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId } }),
      prisma.inviteEmailOutbox.count({ where: { campaignId, workspaceId, status: "PENDING" } }),
    ])

    // 写审计
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actor,
        action: "invite.email.dispatch.requested" as any,
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `手动触发邮件投递: campaignId=${campaignId}, name=${campaign.name}, existing=${existingCount}, pending=${pendingCount}`,
        riskLevel: "medium",
        status: "success",
        contextSnapshot: { campaignId, existingCount, pendingCount },
      },
    })

    return NextResponse.json(
      {
        success: true,
        campaignId,
        message: "邮件投递已触发。邮件将由 cron email-consumer 在下一个 tick 中发送。",
        stats: {
          existingEmailOutboxes: existingCount,
          pendingDelivery: pendingCount,
        },
      },
      { status: 200 },
    )
  },
  "ADMIN",
)
