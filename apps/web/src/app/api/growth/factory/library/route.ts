import { withRBAC } from "@/lib/server/api-handler"
import { listHotReferences } from "@/lib/server/growth/hot-reference-service"

/**
 * 爆款库浏览查询（阶段 2.3）：
 * 6 维筛选 platform/region/category/hookType/windowDays(capturedAt)/minViews(views)
 * + 排序（trendScore/views/capturedAt/engagementRate/publishedAt）+ 分页
 */
export const GET = withRBAC(async (req: Request, ctx: any) => {
  const u = new URL(req.url)
  const num = (key: string) => {
    const v = Number(u.searchParams.get(key))
    return Number.isFinite(v) && v > 0 ? v : undefined
  }
  const data = await listHotReferences(ctx.workspaceId, {
    platform: u.searchParams.get("platform") ?? undefined,
    region: u.searchParams.get("region") ?? undefined,
    category: u.searchParams.get("category") ?? undefined,
    hookType: u.searchParams.get("hookType") ?? undefined,
    windowDays: num("windowDays"),
    minViews: num("minViews"),
    sort: u.searchParams.get("sort") ?? undefined,
    order: u.searchParams.get("order") ?? undefined,
    page: num("page") ?? 1,
    pageSize: num("pageSize"),
  })
  return Response.json({ success: true, data })
}, "MEMBER")
