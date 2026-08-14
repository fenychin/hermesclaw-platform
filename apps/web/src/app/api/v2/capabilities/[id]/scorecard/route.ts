import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { toRegistryErrorResponse } from "@/lib/server/capability-registry/registry-service"
import { computeScorecard } from "@/lib/server/capability-registry/scorecard/promotion-service"

const err = (e: unknown) =>
  toRegistryErrorResponse(e) ?? Response.json({ success: false, error: "服务器内部错误" }, { status: 500 })

/**
 * 只读五维 Scorecard（N5 follow-up）：真实 DB 观测 → 五维 EvaluationReport。
 * 不产提案、不迁移；样本量不足 → 全维度 insufficient_data（如实返回，非凑数）。
 */
export const GET = withRBAC(async (_request, ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id } = await routeCtx.params
    return Response.json({
      success: true,
      data: await computeScorecard(ctx.workspaceId, id),
    })
  } catch (e) { return err(e) }
}, "VIEWER")
