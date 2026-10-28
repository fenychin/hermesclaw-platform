/**
 * POST /api/swarm/start — 发起聊天蜂群（/workspace/chat 蜂群开关触发）
 * 权限：workspace 可写成员；返回 swarmId + 参与者清单，执行 fire-and-forget。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { startChatSwarm, ChatSwarmError } from "@/lib/server/chat-swarm-service"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

const StartSwarmSchema = z.object({
  topic: z.string().min(1).max(4000),
  conversationId: z.string().optional(),
  /** 可选自选参与者（缺省 Queen 自动推荐）；model 为模型名，服务端强制异构 */
  participants: z.array(z.object({ agentId: z.string(), model: z.string().optional() })).max(4).optional(),
})

export const POST = withRBAC(async (req, ctx) => {
  try {
    const parsed = validateBody(await req.json(), StartSwarmSchema)
    if (parsed instanceof Response) return parsed
    const result = await startChatSwarm(ctx.workspaceId, {
      topic: parsed.topic,
      conversationId: parsed.conversationId,
      participants: parsed.participants,
      startedBy: ctx.userId ?? "system",
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof ChatSwarmError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/swarm/start: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
