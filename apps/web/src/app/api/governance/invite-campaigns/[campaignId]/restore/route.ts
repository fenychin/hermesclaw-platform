/**
 * POST /api/governance/invite-campaigns/[campaignId]/restore
 *
 * 三域归属：Hermes / Governance
 *
 * 恢复已归档的 Campaign，清空 archivedAt / archivedBy / archivedPrevStatus 字段。
 * status 业务状态保持不变（归档前已是 CLOSED / EXPIRED / REJECTED，恢复后仍为此状态）。
 *
 * 约束：
 *   - 仅允许 archivedAt NOT NULL 的 Campaign 被恢复
 *   - 幂等保护：未归档返回 409 CAMPAIGN_NOT_ARCHIVED
 *   - RBAC：ADMIN+
 *
 * P0-11 修复：事务前加 checkAutomationGate 低风险门禁（恢复为可逆操作，但仍属治理动作）。
 */

import { NextResponse } from "next/server"
import {
  RestoreArchivedCampaignRequestSchema,
  AuditAction,
} from "@hermesclaw/event-contracts"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"

export const POST = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params

    // 解析请求体（保留 .strict() 契约，即使当前为空对象）
    const rawBody = await _request.json().catch(() => ({}))
    // P0-11 修复：先提取 confirm 字段（原 schema 使用 .strict()，未知键会被拒绝）
    const confirmed = (rawBody as { confirm?: boolean })?.confirm === true
    // 剥离 confirm 后再做 strict 校验
    const { confirm: _confirm, ...bodyForSchema } = (rawBody as Record<string, unknown>) || {}
    const parsed = RestoreArchivedCampaignRequestSchema.safeParse(bodyForSchema)
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_REQUEST",
          message: "请求体不合法",
          issues: parsed.error.issues,
        },
        { status: 400 },
      )
    }

    // 1. 校验 Campaign 存在并属于当前 workspace
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId },
      select: {
        campaignId: true,
        workspaceId: true,
        status: true,
        archivedAt: true,
        archivedBy: true,
        archivedPrevStatus: true,
      },
    })
    if (!campaign || campaign.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_FOUND",
          message: "InviteCampaign 不存在或不属于当前 workspace",
        },
        { status: 404 },
      )
    }

    // 2. 幂等保护：未归档返回 409
    if (campaign.archivedAt === null) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ARCHIVED",
          message: "Campaign 未归档，无需恢复",
        },
        { status: 409 },
      )
    }

    // P0-11 修复：事务前加 approval gate（恢复为可逆治理动作，低风险）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "low",
      confirmed,
      actionName: `恢复归档 InviteCampaign ${campaignId}`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor: ctx.userId ?? "system",
        action: "invite_campaign.restore.gate.blocked",
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign restore 被门禁拦截（workspace level=${workspaceAutomationLevel}）`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          campaignId,
          previousArchivedAt: campaign.archivedAt?.toISOString() ?? null,
          gateLevel: gate.level ?? null,
        },
      })
      return NextResponse.json(
        {
          success: false,
          error: "APPROVAL_GATE_BLOCKED",
          message: "恢复归档 InviteCampaign 需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
      )
    }

    // 3. 事务内清空归档字段 + audit
    const actor = ctx.userId ?? "system"
    try {
      await prisma.$transaction(async (tx) => {
        await tx.inviteCampaign.update({
          where: { campaignId },
          data: {
            archivedAt: null,
            archivedBy: null,
            archivedPrevStatus: null,
          },
        })
        await tx.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor,
            action: AuditAction.INVITE_CAMPAIGN_RESTORE,
            targetType: "InviteCampaign",
            targetId: campaignId,
            detail: `恢复归档 InviteCampaign（status=${campaign.status}）`,
            riskLevel: "low",
            status: "success",
            contextSnapshot: {
              previousArchivedAt: campaign.archivedAt?.toISOString() ?? null,
              previousArchivedBy: campaign.archivedBy ?? null,
              restoredToStatus: campaign.status,
            },
          },
        })
      })
    } catch (error) {
      console.error(
        "[POST /api/governance/invite-campaigns/[id]/restore] failed",
        error,
      )
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_CAMPAIGN_RESTORE_FAILED",
          message: "InviteCampaign 恢复失败",
        },
        { status: 500 },
      )
    }

    return NextResponse.json(
      {
        success: true,
        campaignId,
        status: campaign.status,
        archivedAt: null,
      },
      { status: 200 },
    )
  },
  "ADMIN",
)