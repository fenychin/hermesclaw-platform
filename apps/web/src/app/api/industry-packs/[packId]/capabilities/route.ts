import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { logger } from "@/lib/logger"
import {
  listIndustryWorkflows,
  loadIndustryAgents,
  loadIndustrySkills,
  loadIndustryConnectors,
  loadIndustryDashboards,
  loadIndustrySchemas,
  loadIndustryEvalRules,
} from "@orrix/agent-os/sdk"

export const GET = withRBAC<RouteContext<{ packId: string }>>(async (_req: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ packId: string }>) => {
  let packId = "unknown"
  try {
    const params = await routeContext.params
    packId = params?.packId || "unknown"

    const data = {
      workflows: listIndustryWorkflows(packId),
      agents: loadIndustryAgents(packId),
      skills: loadIndustrySkills(packId),
      connectors: loadIndustryConnectors(packId),
      dashboards: loadIndustryDashboards(packId),
      schemas: loadIndustrySchemas(packId),
      evalRules: loadIndustryEvalRules(packId),
    }
    return Response.json(data)
  } catch (error) {
    const message = error instanceof Error ? error.message : "获取行业包能力失败"
    logger.error("[API] 获取行业包能力失败", { packId, error: message })
    return Response.json({ error: message }, { status: 500 })
  }
}, "VIEWER")
