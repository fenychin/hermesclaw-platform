import { withRBAC } from "@/lib/server/api-handler"
import { listPerformanceMetrics } from "@/lib/server/content-factory/metrics-service"

/** 指标查询（软引用维度过滤：campaignId / publishTaskId / source / metricDate 区间） */
export const GET = withRBAC(async (req: Request, ctx) => {
  const { searchParams } = new URL(req.url)
  const data = await listPerformanceMetrics(ctx.workspaceId, {
    campaignId: searchParams.get("campaignId") ?? undefined,
    publishTaskId: searchParams.get("publishTaskId") ?? undefined,
    source: searchParams.get("source") ?? undefined,
    metricDateFrom: searchParams.get("metricDateFrom") ?? undefined,
    metricDateTo: searchParams.get("metricDateTo") ?? undefined,
  })
  return Response.json({ success: true, data })
}, "VIEWER")
