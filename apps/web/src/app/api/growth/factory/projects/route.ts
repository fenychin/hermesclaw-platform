import { withRBAC } from "@/lib/server/api-handler"
import { listFactoryProjects } from "@/lib/server/growth/projects-service"

/**
 * 项目管理列表（v2 三入口 · /growth/projects）
 * 每轮生产运行 = 一个项目条目；聚合上限 50 条（性能约束）。
 */
export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const data = await listFactoryProjects(ctx.workspaceId)
  return Response.json({ success: true, data })
}, "VIEWER")
