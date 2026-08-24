/**
 * GET /api/hermes/onboarding/my-bindings
 *
 * 三域归属：Hermes / Governance
 *
 * 返回当前 user 的所有 ACTIVE TesterWorkspaceBinding 列表，
 *   附 Workspace 名、Campaign 状态、ScenarioPack 解析状态。
 *
 * 鉴权：MEMBER+
 */

import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import { resolveScenarioRef } from "@orrix/agent-os/sdk"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"

export const GET = withRBAC(
  async (_request: Request, ctx) => {
    const session = await auth()
    const actor = ctx.userId ?? session?.user?.id
    if (!actor) {
      return NextResponse.json(
        { success: false, error: "UNAUTHENTICATED" },
        { status: 401 },
      )
    }

    const bindings = await prisma.testerWorkspaceBinding.findMany({
      where: {
        userId: actor,
        status: "ACTIVE",
      },
      include: {
        workspace: { select: { id: true, name: true } },
        campaign: {
          select: {
            campaignId: true,
            name: true,
            status: true,
            expiresAt: true,
            targetScenarioIds: true,
          },
        },
      },
      orderBy: { boundAt: "desc" },
    })

    const out = bindings.map((b) => {
      const targetScenarioIds: string[] = JSON.parse(
        b.campaign.targetScenarioIds || "[]",
      )
      const scenarios = targetScenarioIds.map((ref) => {
        const resolution = resolveScenarioRef(ref, DEFAULT_PACK_ID)
        return {
          ref,
          resolved: resolution.resolved,
          displayName: resolution.scenario?.name ?? null,
          riskLevel: resolution.scenario?.riskLevel ?? null,
          automationLevel: resolution.scenario?.automationLevel ?? null,
          requiresApproval: resolution.scenario?.requiresApproval ?? false,
        }
      })

      return {
        bindingId: b.bindingId,
        workspaceId: b.workspaceId,
        workspaceName: b.workspace.name,
        campaignId: b.campaignId,
        campaignName: b.campaign.name,
        campaignStatus: b.campaign.status,
        campaignExpiresAt: b.campaign.expiresAt.toISOString(),
        boundAt: b.boundAt.toISOString(),
        scenarios,
      }
    })

    return NextResponse.json(
      { success: true, bindings: out },
      { status: 200 },
    )
  },
  "MEMBER",
)