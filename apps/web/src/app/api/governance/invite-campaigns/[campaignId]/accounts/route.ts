/**
 * GET /api/governance/invite-campaigns/[campaignId]/accounts
 *
 * 三域归属：Hermes / Governance
 *
 * A1 账户用量聚合服务（P1，docs/invite-governance-closure-hardening.md）：
 * 返回该邀约下每个账户（binding）的按模型 token 用量、预算快照与 budgetGuard 告警。
 *
 * RBAC：至少 ADMIN；跨租户（审批型邀约在 TESTER ws）须 resolveCampaignReadScope
 * 通过 —— global admin + 目标 ws kind=TESTER（普通成员/OWNER 语义不变）。
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"
import { getCampaignAccountUsages } from "@/lib/server/account-usage"

export const GET = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params

    // 跨租户治理读取需要全局管理员门禁（与 P0 budget-usage 治理模式一致）
    const session = await auth()
    const globalRole = (session?.user as { role?: string } | undefined)?.role
    const isGlobalAdmin = globalRole === "admin"

    const scope = await resolveCampaignReadScope({
      campaignId,
      callerWorkspaceId: ctx.workspaceId,
      callerGlobalAdmin: isGlobalAdmin,
    })
    if (!scope.authorized) {
      const status = scope.reason === "not_found" ? 404 : 403
      return NextResponse.json(
        {
          success: false,
          error: scope.reason === "not_found" ? "CAMPAIGN_NOT_FOUND" : "CAMPAIGN_FORBIDDEN",
          message:
            scope.reason === "not_found" ? "Campaign 不存在" : "无权读取该邀约的账户用量",
        },
        { status },
      )
    }

    try {
      const campaign = await prisma.inviteCampaign.findUnique({
        where: { campaignId },
        select: { budgetPolicyId: true },
      })
      const accounts = await getCampaignAccountUsages({
        campaignId,
        campaignWorkspaceId: scope.value.workspaceId,
        currentPolicyId: campaign?.budgetPolicyId ?? "",
      })
      return NextResponse.json(
        { success: true, campaignId, scopeKind: scope.value.kind, accounts },
        { status: 200 },
      )
    } catch (error) {
      console.error("[GET accounts] 聚合失败", error)
      return NextResponse.json(
        {
          success: false,
          error: "ACCOUNT_USAGE_AGGREGATE_FAILED",
          message: "账户用量聚合失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  // 2026-10-24 修复：邀约管理仅全局管理员可用 —— 审批产生的 campaign 存在于
  // 用户独立 workspace（用户为 OWNER），仅 workspace 级 ADMIN 会误放行个人账户
  { requireGlobalAdmin: true },
)
