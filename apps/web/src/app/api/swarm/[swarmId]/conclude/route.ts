/**
 * POST /api/swarm/[swarmId]/conclude — 人工熔断（仅发起人）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { abortSwarm, ChatSwarmError } from "@/lib/server/chat-swarm-service"

export const POST = withRBAC<RouteContext<{ swarmId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { swarmId } = await routeCtx.params
    return successResponse(await abortSwarm(ctx.workspaceId, swarmId, ctx.userId ?? "system"))
  } catch (e) {
    if (e instanceof ChatSwarmError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/swarm/[swarmId]/conclude: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
