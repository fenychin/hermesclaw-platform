/**
 * POST /api/governance/invite-campaigns/[campaignId]/extend
 *
 * 三域归属：Hermes / Governance
 *
 * 延长 InviteCampaign 有效期 + 联动延长所有未兑换 Token 的过期时间。
 * 2026-10-25 扩展：EXPIRED/CLOSED 活动可重开（状态拨回 ACTIVE + 联动恢复
 * 使用权，见 lib/server/invite/reopen-extend.ts）；单次延期上限
 * MAX_EXTEND_DAYS=7 天，到期后由 sweep-expiry 每小时巡检自动关闭。
 *
 * RBAC：ADMIN+（requireGlobalAdmin）
 * 门禁：ACTIVE 纯延期 = 中风险（P0-11）；EXPIRED/CLOSED 重开 = 高风险
 * （恢复使用权影响面更大），两者均要求 body.confirm=true 二次确认语义。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"
import { resolveInviteCampaignAccess } from "@/lib/server/invite/campaign-access"
import {
  extendOrReopenInviteCampaign,
  MAX_EXTEND_DAYS,
} from "@/lib/server/invite/reopen-extend"

const ExtendRequestSchema = z.object({
  extendDays: z.number().int().min(1).max(MAX_EXTEND_DAYS),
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
        {
          success: false,
          error: "INVALID_INPUT",
          message: `请输入有效的延长天数（1-${MAX_EXTEND_DAYS}，到期后自动关闭）`,
        },
        { status: 400 },
      )
    }
    const { extendDays, confirm } = parsed.data
    const confirmed = confirm === true

    // 1. 校验 Campaign 存在并拥有访问权（支持 ADMIN 跨 workspace 管理审批邀约）
    const access = await resolveInviteCampaignAccess(campaignId, ctx)
    if (!access.ok) return access.response
    const campaign = access.campaign

    // 2. 状态校验：ACTIVE 可延期；EXPIRED/CLOSED 可重开；其余（DRAFT /
    //    PENDING_APPROVAL / REJECTED）拒绝
    const isReopen = campaign.status === "EXPIRED" || campaign.status === "CLOSED"
    if (campaign.status !== "ACTIVE" && !isReopen) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ACTIVE",
          message: "仅进行中的邀约可延长有效期；已过期/已关闭的邀约走重开（延期一周）",
        },
        { status: 409 },
      )
    }

    // 3. 门禁：ACTIVE 纯延期 = 中风险（P0-11）；重开 = 高风险（恢复使用权）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: isReopen ? "high" : "medium",
      confirmed,
      actionName: isReopen
        ? `重开 InviteCampaign ${campaignId}（原状态 ${campaign.status}）并延期 ${extendDays} 天`
        : `延长 InviteCampaign ${campaignId} 有效期 +${extendDays} 天`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor,
        action: "invite_campaign.extend.gate.blocked",
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign extend/reopen 被门禁拦截（workspace level=${workspaceAutomationLevel}, reopen=${isReopen}）`,
        riskLevel: isReopen ? "high" : "medium",
        workspaceId: campaign.campaignWorkspaceId,
        contextSnapshot: {
          campaignId,
          extendDays,
          reopen: isReopen,
          previousStatus: campaign.status,
          previousExpiresAt: campaign.expiresAt.toISOString(),
          gateLevel: gate.level ?? null,
        },
      })
      return NextResponse.json(
        {
          success: false,
          error: "APPROVAL_GATE_BLOCKED",
          message: isReopen
            ? "重开已过期/已关闭的邀约为高风险操作（将恢复受邀用户使用权），需二次确认（body.confirm=true）"
            : "延长 InviteCampaign 有效期为中风险操作，需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
      )
    }

    // 4. 执行延期 / 重开 + 联动（批量 resume + 历史用户补建绑定）
    try {
      const result = await extendOrReopenInviteCampaign({
        campaignId,
        actor,
        extendDays,
      })

      if (result.kind === "not-found") {
        return NextResponse.json(
          { success: false, error: "CAMPAIGN_NOT_FOUND", message: "Campaign 不存在" },
          { status: 404 },
        )
      }
      if (result.kind === "invalid-status") {
        return NextResponse.json(
          {
            success: false,
            error: "CAMPAIGN_NOT_ACTIVE",
            message: `Campaign 状态为 ${result.status}，无法延期或重开`,
          },
          { status: 409 },
        )
      }
      if (result.kind === "invalid-days") {
        return NextResponse.json(
          {
            success: false,
            error: "INVALID_INPUT",
            message: `请输入有效的延长天数（1-${MAX_EXTEND_DAYS}，到期后自动关闭）`,
          },
          { status: 400 },
        )
      }

      return NextResponse.json(
        {
          success: true,
          campaignId,
          action: result.action,
          previousStatus: result.previousStatus,
          newExpiresAt: result.newExpiresAt,
          extendedTokenCount: result.extendedTokens,
          resumedBindings: result.resumedBindings,
          provisionedBindings: result.provisionedBindings,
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
  { requireGlobalAdmin: true },
)
