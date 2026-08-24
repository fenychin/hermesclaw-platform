/**
 * GET /api/governance/invite-campaigns/[campaignId]/scenarios
 *
 * 三域归属：Hermes / Governance
 *
 * 返回 Campaign 关联的 ScenarioPack 解析状态。
 * 用于 Campaign Detail 页面的场景信息面板。
 */

import { NextResponse } from "next/server"
import type { RouteContext } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { resolveScenarioRef } from "@orrix/agent-os/sdk"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"

export const GET = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const workspaceId = ctx.workspaceId

    // 修复 workspace 隔离过度：审批通过的邀约存在于用户独立 workspace 下，
    // 管理员通过 WaitlistEntry 关联访问。先按本 workspace 查，找不到则校验跨 workspace 权限。
    let campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId, workspaceId },
      select: { targetScenarioIds: true, workspaceId: true },
    })
    if (!campaign && (ctx.role === "ADMIN" || ctx.role === "OWNER")) {
      // ADMIN 跨 workspace 访问：通过 WaitlistEntry.approvedCampaignId 关联校验
      const crossCampaign = await prisma.inviteCampaign.findUnique({
        where: { campaignId },
        select: { targetScenarioIds: true, workspaceId: true },
      })
      if (crossCampaign && crossCampaign.workspaceId !== workspaceId) {
        const link = await prisma.waitlistEntry.findFirst({
          where: {
            workspaceId,
            approvedCampaignId: campaignId,
            status: "APPROVED",
          },
          select: { id: true },
        })
        if (link) campaign = crossCampaign
      }
    }

    if (!campaign) {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_FOUND", message: "Campaign 不存在" },
        { status: 404 },
      )
    }

    const targetScenarioIds: string[] = JSON.parse(campaign.targetScenarioIds || "[]")

    const scenarioStatuses = targetScenarioIds.map((ref) => {
      const resolution = resolveScenarioRef(ref, DEFAULT_PACK_ID)
      return {
        scenarioRef: ref,
        resolved: resolution.resolved,
        displayName: resolution.scenario?.name ?? null,
        scenarioId: resolution.scenario?.scenarioId ?? null,
        packId: resolution.scenario?.packId ?? null,
        version: resolution.scenario?.version ?? null,
        riskLevel: resolution.scenario?.riskLevel ?? null,
        automationLevel: resolution.scenario?.automationLevel ?? null,
        entrypoint: resolution.scenario?.entrypoint ?? null,
        entrypointId: resolution.scenario?.entrypointId ?? null,
        resolvedWorkflowId: resolution.resolvedWorkflowId ?? null,
        requiresApproval: resolution.scenario?.requiresApproval ?? null,
        displaySchema: resolution.scenario?.displaySchema ?? null,
        inputSchema: resolution.scenario?.inputSchema ?? null,
        errors: resolution.errors,
      }
    })

    return NextResponse.json(
      { success: true, campaignId, scenarioStatuses },
      { status: 200 },
    )
  },
  "VIEWER",
)
