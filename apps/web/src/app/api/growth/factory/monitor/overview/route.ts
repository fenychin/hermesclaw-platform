import { withRBAC } from "@/lib/server/api-handler"
import { getMonitorOverview } from "@/lib/server/growth/monitor-service"

/** 监控驾驶舱（4.1）：KPI + 平台分布 + 每轮运行卡片 */
export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const data = await getMonitorOverview(ctx.workspaceId)
  return Response.json({ success: true, data })
}, "VIEWER")
