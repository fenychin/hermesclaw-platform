/**
 * GET /api/governance/tester-bindings
 * 三域归属：Hermes / Governance —— 查询当前 workspace 下所有 TesterWorkspaceBinding。RBAC: ADMIN+
 *
 * 说明：binding.workspaceId 是 tester 自己的 workspace；管理员视角通过
 * campaign.workspaceId 过滤，列出本 workspace 所有 Campaign 产生的 binding。
 * 支持 query: campaignId, status, userId
 */

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"

export const GET = withRBAC(
  async (request: Request, ctx) => {
    const url = new URL(request.url)
    const campaignId = url.searchParams.get("campaignId") ?? undefined
    const status = url.searchParams.get("status") ?? undefined
    const userId = url.searchParams.get("userId") ?? undefined

    const bindings = await prisma.testerWorkspaceBinding.findMany({
      where: {
        campaign: { workspaceId: ctx.workspaceId },
        ...(campaignId ? { campaignId } : {}),
        ...(status ? { status } : {}),
        ...(userId ? { userId } : {}),
      },
      orderBy: { boundAt: "desc" },
      select: {
        bindingId: true,
        userId: true,
        workspaceId: true,
        campaignId: true,
        tokenId: true,
        role: true,
        status: true,
        boundAt: true,
        revokedAt: true,
        revokedBy: true,
      },
    })

    return NextResponse.json({ success: true, count: bindings.length, bindings }, { status: 200 })
  },
  "ADMIN",
  // 2026-10-24 修复：tester-binding 治理查询仅全局管理员可用
  { requireGlobalAdmin: true },
)
