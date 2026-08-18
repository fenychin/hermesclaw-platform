import { withRBAC } from "@/lib/server/api-handler"
import { listFactoryAssets } from "@/lib/server/growth/assets-service"

/**
 * 素材库列表（v2 三入口 · /growth/assets）
 * 成片 / 封面 / 分镜候选统计；每区块上限 50 条（性能约束）。
 */
export const GET = withRBAC(async (_req: Request, ctx: any) => {
  const data = await listFactoryAssets(ctx.workspaceId)
  return Response.json({ success: true, data })
}, "VIEWER")
