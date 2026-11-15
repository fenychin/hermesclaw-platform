/**
 * InviteCampaign 访问解析 + 跨 workspace 授权校验
 *
 * 三域归属：Hermes / Governance
 *
 * 背景：审批通过后创建的 InviteCampaign 存在于用户独立 workspace（ws-user-{uuid}）下，
 * 不在管理员 workspace 下。管理员从 /invite-campaigns 进入详情页后执行关闭/归档/延长等
 * 治理操作时，若仅按 ctx.workspaceId 校验会得到 404，导致管理员无法管理自己的审批邀约。
 *
 * 授权规则（与 /scenarios 子路由修复同模式）：
 *   - 先按 campaignId + ctx.workspaceId 查询（本 workspace 命中即放行）
 *   - 未命中且调用方为全局管理员（User.role === "admin"）时，目标 campaign
 *     所在 workspace.kind === TESTER 即可放行（与 governance-scope 同口径，
 *     禁止借道读取任意组织数据）
 *   - 未命中且 ctx.role ∈ {ADMIN, OWNER} 时，通过 WaitlistEntry.approvedCampaignId
 *     反向关联校验：管理员 workspace 下存在 status=APPROVED 的 WaitlistEntry 指向该
 *     campaign 即视为有管理权（跨 workspace 放行）
 *   - 否则视为无权限，返回 404（统一文案防枚举）
 *
 * 2026-11-14 修复：公开 CTA 申请的 WaitlistEntry 落在 ws-system（非管理员
 * 当前 workspace），原「仅凭 approvedCampaignId 关联 + 调用方 workspace」
 * 放行规则会让全局管理员无法延长/关闭/归档这类已审批活动（生产 iSOURCE
 * 邀约即此形态）。
 */

import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"

/** 治理操作常用到的 campaign 字段（单行查询，固定返回） */
export interface InviteCampaignAccessRow {
  campaignId: string
  /** campaign 实际所属 workspace（可能是用户独立 workspace，非 ctx.workspaceId） */
  workspaceId: string
  /** 冗余导出：与 workspaceId 同值，语义上标识"授权后应写入的 workspace" */
  campaignWorkspaceId: string
  status: string
  expiresAt: Date
  archivedAt: Date | null
  archivedBy: string | null
  archivedPrevStatus: string | null
  name: string
}

export type InviteCampaignAccessResult =
  | { ok: true; campaign: InviteCampaignAccessRow }
  | { ok: false; response: Response }

/**
 * 解析 InviteCampaign 并校验当前用户（ctx）的访问权。
 *
 * @param campaignId 目标 campaign
 * @param ctx        withRBAC 解析出的 workspace 上下文
 */
export async function resolveInviteCampaignAccess(
  campaignId: string,
  ctx: WorkspaceContext,
): Promise<InviteCampaignAccessResult> {
  const workspaceId = ctx.workspaceId

  const campaign = await prisma.inviteCampaign.findUnique({
    where: { campaignId },
    select: {
      campaignId: true,
      workspaceId: true,
      status: true,
      expiresAt: true,
      archivedAt: true,
      archivedBy: true,
      archivedPrevStatus: true,
      name: true,
    },
  })

  // 本 workspace 命中 → 放行
  if (campaign && campaign.workspaceId === workspaceId) {
    return {
      ok: true,
      campaign: { ...campaign, campaignWorkspaceId: campaign.workspaceId },
    }
  }

  // 全局管理员：邀约治理专域可达（目标 ws.kind 必须为 TESTER）
  if (campaign && ctx.userId) {
    const caller = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { role: true },
    })
    if (caller?.role === "admin") {
      const targetWs = await prisma.workspace.findUnique({
        where: { id: campaign.workspaceId },
        select: { kind: true },
      })
      if (targetWs?.kind === "TESTER") {
        return {
          ok: true,
          campaign: { ...campaign, campaignWorkspaceId: campaign.workspaceId },
        }
      }
    }
  }

  // 跨 workspace：仅 ADMIN / OWNER 可通过 WaitlistEntry 关联访问
  if (campaign && (ctx.role === "ADMIN" || ctx.role === "OWNER")) {
    const link = await prisma.waitlistEntry.findFirst({
      where: {
        workspaceId,
        approvedCampaignId: campaignId,
        status: "APPROVED",
      },
      select: { id: true },
    })
    if (link) {
      return {
        ok: true,
        campaign: { ...campaign, campaignWorkspaceId: campaign.workspaceId },
      }
    }
  }

  return {
    ok: false,
    response: new Response(
      JSON.stringify({
        success: false,
        error: "CAMPAIGN_NOT_FOUND",
        message: "InviteCampaign 不存在或无权访问",
      }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    ),
  }
}
