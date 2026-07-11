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
import { resolveScenarioRef } from "@hermesclaw/industry-pack-sdk"

export const GET = withRBAC(
  async (
    _request: Request,
    ctx,
    routeContext: RouteContext<{ campaignId: string }>,
  ) => {
    const { campaignId } = await routeContext.params
    const workspaceId = ctx.workspaceId

    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId, workspaceId },
      select: { targetScenarioIds: true },
    })

    if (!campaign) {
      return NextResponse.json(
        { success: false, error: "CAMPAIGN_NOT_FOUND", message: "Campaign 不存在" },
        { status: 404 },
      )
    }

    const targetScenarioIds: string[] = JSON.parse(campaign.targetScenarioIds || "[]")

    const scenarioStatuses = targetScenarioIds.map((ref) => {
      const resolution = resolveScenarioRef(ref)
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
