/**
 * POST /api/governance/invite-campaigns/[campaignId]/archive
 *
 * 三域归属：Hermes / Governance
 *
 * 归档已结束（CLOSED / EXPIRED / REJECTED）的 Campaign，从列表默认隐藏。
 *
 * 语义说明：
 *   - 归档不修改 status 业务状态机，DB 记录完整保留
 *   - 归档通过 archivedAt / archivedBy / archivedPrevStatus 三个字段独立标记
 *   - archivedPrevStatus 冗余记录归档前的 status（实际上 status 未变，仅供审计/恢复时参考）
 *   - 列表 GET 默认 WHERE archivedAt IS NULL，需 ?includeArchived=true 才显示
 *
 * 约束：
 *   - 仅允许 status ∈ {CLOSED, EXPIRED, REJECTED} 的 Campaign 被归档
 *     （ACTIVE/PENDING_APPROVAL/DRAFT 是活跃期，禁归档）
 *   - 已归档（archivedAt NOT NULL）→ 返回 409 CAMPAIGN_ALREADY_ARCHIVED（幂等保护）
 *   - RBAC：ADMIN+
 *
 * P0-11 修复：事务前加 checkAutomationGate 低风险门禁（归档为可逆操作，但仍属治理动作）。
 */

import { NextResponse } from "next/server"
import {
  ArchiveInviteCampaignRequestSchema,
  AuditAction,
} from "@hermesclaw/event-contracts"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"

const ARCHIVABLE_STATUSES = ["CLOSED", "EXPIRED", "REJECTED"] as const

export const POST = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params

    const rawBody = await request.json().catch(() => ({}))
    // P0-11 修复：先提取 confirm 字段（原 schema 使用 .strict()，未知键会被拒绝）
    const confirmed = (rawBody as { confirm?: boolean })?.confirm === true
    // 剥离 confirm 后再做 strict 校验
    const { confirm: _confirm, ...bodyForSchema } = (rawBody as Record<string, unknown>) || {}
    const parsed = ArchiveInviteCampaignRequestSchema.safeParse(bodyForSchema)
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
    const reason = parsed.data.reason

    // 1. 校验 Campaign 存在并属于当前 workspace
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId },
      select: {
        campaignId: true,
        workspaceId: true,
        status: true,
        archivedAt: true,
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

    // 2. 校验可归档：必须在业务终态
    if (!ARCHIVABLE_STATUSES.includes(campaign.status as typeof ARCHIVABLE_STATUSES[number])) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ARCHIVABLE",
          message: `仅 CLOSED / EXPIRED / REJECTED 状态的 Campaign 可归档，当前 status=${campaign.status}`,
        },
        { status: 409 },
      )
    }

    // 3. 幂等保护：已归档返回 409
    if (campaign.archivedAt !== null) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_ALREADY_ARCHIVED",
          message: "Campaign 已被归档，无需重复操作",
        },
        { status: 409 },
      )
    }

    // P0-11 修复：事务前加 approval gate（归档为可逆治理动作，低风险）
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2"

    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "low",
      confirmed,
      actionName: `归档 InviteCampaign ${campaignId}`,
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor: ctx.userId ?? "system",
        action: "invite_campaign.archive.gate.blocked",
        targetType: "InviteCampaign",
        targetId: campaignId,
        detail: `InviteCampaign archive 被门禁拦截（workspace level=${workspaceAutomationLevel}）`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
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
          message: "归档 InviteCampaign 需二次确认（body.confirm=true）",
        },
        { status: (gate.response as Response).status },
      )
    }

    // 4. 事务内写入 archivedAt + audit
    const actor = ctx.userId ?? "system"
    const archivedAt = new Date()
    try {
      await prisma.$transaction(async (tx) => {
        await tx.inviteCampaign.update({
          where: { campaignId },
          data: {
            archivedAt,
            archivedBy: actor,
            archivedPrevStatus: campaign.status,
          },
        })
        await tx.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor,
            action: AuditAction.INVITE_CAMPAIGN_ARCHIVE,
            targetType: "InviteCampaign",
            targetId: campaignId,
            detail: `归档 InviteCampaign（status=${campaign.status}）${reason ? `: ${reason}` : ""}`,
            riskLevel: "low",
            status: "success",
            contextSnapshot: {
              previousStatus: campaign.status,
              reason: reason ?? null,
              archivedAt: archivedAt.toISOString(),
            },
          },
        })
      })
    } catch (error) {
      console.error(
        "[POST /api/governance/invite-campaigns/[id]/archive] failed",
        error,
      )
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_CAMPAIGN_ARCHIVE_FAILED",
          message: "InviteCampaign 归档失败",
        },
        { status: 500 },
      )
    }

    return NextResponse.json(
      {
        success: true,
        campaignId,
        archivedAt: archivedAt.toISOString(),
        status: campaign.status,
        archivedBy: actor,
      },
      { status: 200 },
    )
  },
  "ADMIN",
)