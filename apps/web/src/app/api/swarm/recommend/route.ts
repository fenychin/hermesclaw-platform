/**
 * GET /api/swarm/recommend?topic= — 蜂群成员智能推荐（能力匹配 + EMA 聚合，供选人面板）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { recommendSwarmAgents } from "@/lib/server/chat-swarm-service"

export const GET = withRBAC(async (req, ctx) => {
  try {
    const topic = new URL(req.url).searchParams.get("topic") ?? ""
    const picks = await recommendSwarmAgents(ctx.workspaceId, topic)
    return successResponse({ items: picks })
  } catch (e) {
    logger.error("GET /api/swarm/recommend: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
