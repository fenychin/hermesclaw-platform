/**
 * POST /api/swarm/start — 发起聊天蜂群（/workspace/chat 蜂群开关触发）
 * 权限：workspace 可写成员；返回 swarmId + 参与者清单，执行 fire-and-forget。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { startChatSwarm, ChatSwarmError } from "@/lib/server/chat-swarm-service"
import { rateLimit, getClientIp } from "@/lib/rate-limit"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

const StartSwarmSchema = z.object({
  topic: z.string().min(1).max(4000),
  conversationId: z.string().optional(),
  /** 可选自选参与者（缺省 Queen 自动推荐）；model 为模型名，服务端强制异构 */
  participants: z.array(z.object({ agentId: z.string(), model: z.string().optional() })).max(4).optional(),
  /** 用户上传文件内容（仅本轮子任务可见，服务端不落库） */
  filesContext: z.string().max(20000).optional(),
  /** + 菜单显式挂载技能 id（服务端解析 SKILL.md 注入子任务） */
  mountedSkillIds: z.array(z.string()).max(10).optional(),
})

export const POST = withRBAC(async (req, ctx) => {
  // 2026-11-12 复核补闸：蜂群单场 6-10 次 LLM 调用，此前路由无限流可低成本放大支出
  if (!rateLimit(getClientIp(req), 10, 60_000)) return errorResponse("过于频繁，请稍后重试", 429)
  try {
    const parsed = validateBody(await req.json(), StartSwarmSchema)
    if (parsed instanceof Response) return parsed
    const result = await startChatSwarm(ctx.workspaceId, {
      topic: parsed.topic,
      conversationId: parsed.conversationId,
      participants: parsed.participants,
      filesContext: parsed.filesContext,
      mountedSkillIds: parsed.mountedSkillIds,
      startedBy: ctx.userId ?? "system",
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof ChatSwarmError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/swarm/start: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
