/**
 * GET /api/swarm/[swarmId] — 蜂群状态（相位 + 实时思考流 + 会话新增消息，前端轮询）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { getSwarmState, ChatSwarmError } from "@/lib/server/chat-swarm-service"

export const GET = withRBAC<RouteContext<{ swarmId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { swarmId } = await routeCtx.params
    return successResponse(await getSwarmState(ctx.workspaceId, swarmId))
  } catch (e) {
    if (e instanceof ChatSwarmError) return errorResponse(e.message, e.httpStatus)
    logger.error("GET /api/swarm/[swarmId]: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
