/**
 * GET /api/governance/invite-campaigns/[campaignId]/usage-trail
 *
 * 三域归属：Hermes / Governance
 *
 * 受邀用户使用轨迹：使用时间 + 调用工具 + token 耗量（真实落库数据聚合，
 * 见 lib/server/invite/usage-trail.ts）。详情页「使用轨迹」Tab 唯一数据源。
 *
 * RBAC：至少 ADMIN 且 requireGlobalAdmin；跨租户须 resolveCampaignReadScope
 * 通过 —— 与 accounts 路由同模式。用户账户不可见（页面层另有全局管理员重定向）。
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { resolveCampaignReadScope } from "@/lib/server/governance-scope"
import { getCampaignUsageTrail } from "@/lib/server/invite/usage-trail"

export const GET = withRBAC(
  async (
    request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params

    // 跨租户治理读取需要全局管理员门禁（与 accounts 路由一致）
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
            scope.reason === "not_found" ? "Campaign 不存在" : "无权读取该邀约的使用轨迹",
        },
        { status },
      )
    }

    const url = new URL(request.url)
    const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") ?? "30", 10) || 30))
    const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get("limit") ?? "200", 10) || 200))

    try {
      const trail = await getCampaignUsageTrail({ campaignId, days, limit })
      return NextResponse.json({ success: true, campaignId, ...trail }, { status: 200 })
    } catch (error) {
      console.error("[GET usage-trail] 聚合失败", error)
      return NextResponse.json(
        {
          success: false,
          error: "USAGE_TRAIL_FAILED",
          message: "使用轨迹聚合失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
