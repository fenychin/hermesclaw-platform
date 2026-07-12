/**
 * POST /api/governance/invite-campaigns/[campaignId]/extend
 *
 * 三域归属：Hermes / Governance
 *
 * 延长 InviteCampaign 有效期 + 联动延长所有未兑换 Token 的过期时间。
 * RBAC：ADMIN+
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { AuditAction } from "@hermesclaw/event-contracts"

const ExtendRequestSchema = z.object({
  extendDays: z.number().int().min(1).max(365),
})

export const POST = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const actor = ctx.userId ?? "system"
    const { campaignId } = await routeContext.params

    const body = await request.json().catch(() => null)
    const parsed = ExtendRequestSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "INVALID_INPUT", message: "请输入有效的延长天数（1-365）" },
        { status: 400 },
      )
    }
    const { extendDays } = parsed.data

    // 1. 校验 Campaign 存在并属于当前 workspace
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId },
      select: { campaignId: true, workspaceId: true, status: true, expiresAt: true },
    })
    if (!campaign || campaign.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_FOUND", message: "邀约不存在" },
        { status: 404 },
      )
    }

    if (campaign.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_ACTIVE", message: "仅进行中的邀约可延长有效期" },
        { status: 409 },
      )
    }

    // 2. 计算新的过期时间
    const newExpiresAt = new Date(campaign.expiresAt)
    newExpiresAt.setDate(newExpiresAt.getDate() + extendDays)

    // 3. 事务内延长 + 联动更新 Token
    try {
      const result = await prisma.$transaction(async (tx) => {
        await tx.inviteCampaign.update({
          where: { campaignId },
          data: { expiresAt: newExpiresAt },
        })
        await tx.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor,
            action: AuditAction.INVITE_CAMPAIGN_CLOSE,
            targetType: "InviteCampaign",
            targetId: campaignId,
            detail: `延长有效期 +${extendDays} 天 → ${newExpiresAt.toISOString()}`,
            riskLevel: "medium",
            status: "success",
            contextSnapshot: {
              previousExpiresAt: campaign.expiresAt.toISOString(),
              newExpiresAt: newExpiresAt.toISOString(),
              extendDays,
            },
          },
        })

        // 联动延长所有 ISSUED Token 的过期时间
        const updatedTokens = await tx.inviteToken.updateMany({
          where: { campaignId, status: "ISSUED" },
          data: { expiresAt: newExpiresAt },
        })

        return { tokenCount: updatedTokens.count }
      })

      return NextResponse.json(
        {
          success: true,
          campaignId,
          newExpiresAt: newExpiresAt.toISOString(),
          extendedTokenCount: result.tokenCount,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[POST /api/governance/invite-campaigns/[id]/extend] failed", error)
      return NextResponse.json(
        { success: false, error: "EXTEND_FAILED", message: "延长有效期失败" },
        { status: 500 },
      )
    }
  },
  "ADMIN",
)
