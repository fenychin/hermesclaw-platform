import { loadIndustryWorkflow } from "@orrix/agent-os/sdk"
import { withRBAC } from "@/lib/server/api-handler"; import type { RouteContext } from "@/lib/server/api-handler"; import { logger } from "@/lib/logger"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC<RouteContext<{ packId: string; workflowId: string }>>(async (_request: Request, _ctx: WorkspaceContext, routeContext: RouteContext<{ packId: string; workflowId: string }>) => {
  let packId = "unknown"; let workflowId = "unknown"
  try {
    const params = await routeContext.params; packId = params.packId; workflowId = params.workflowId
    return Response.json(loadIndustryWorkflow(packId, workflowId))
  } catch (error) { const message = error instanceof Error ? error.message : String(error); logger.error("[API] 获取 workflow 失败", { packId, workflowId, error: message }); return Response.json({ error: message }, { status: 404 }) }
}, "VIEWER")
