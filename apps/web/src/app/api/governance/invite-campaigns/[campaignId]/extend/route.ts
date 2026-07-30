/**
 * POST /api/governance/invite-campaigns/[campaignId]/extend
 *
 * 三域归属：Hermes / Governance
 *
 * 延长 InviteCampaign 有效期 + 联动延长所有未兑换 Token 的过期时间。
 * RBAC：ADMIN+
 *
 * P0-11 修复：事务前加 checkAutomationGate 中风险门禁（延长有效期影响 Token 兑换窗口）。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { AuditAction } from "@hermesclaw/event-contracts"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"

const ExtendRequestSchema = z.object({
  extendDays: z.number().int().min(1).max(365),
  confirm: z.boolean().optional(),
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
    const { extendDays, confirm } = parsed.data
    const confirmed = confirm === true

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

    // P0-11 修复：事务前加 approval gate（延长有效期影响 Token 兑换窗口，中风险）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "medium",
      confirmed,
      actionName: `延长 InviteCampaign ${campaignId} 有效期 +${extendDays} 天`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor,
        action: "invite_campaign.extend.gate.blocked",
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign extend 被门禁拦截（workspace level=${workspaceAutomationLevel}）`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          campaignId,
          extendDays,
          previousExpiresAt: campaign.expiresAt.toISOString(),
          gateLevel: gate.level ?? null,
        },
      })
      return NextResponse.json(
        {
          success: false,
          error: "APPROVAL_GATE_BLOCKED",
          message: "延长 InviteCampaign 有效期为中风险操作，需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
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
            action: AuditAction.INVITE_CAMPAIGN_EXTEND,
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
