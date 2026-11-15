/**
 * POST /api/swarm/should — 系统自动判断是否启用多智能体协作（纯规则零 LLM，产品化全自动入口）
 * 前端 handleSend 开头调用；命中则走多智能体并行路径，否则完全走既有默认流程。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { shouldAutoSwarm } from "@/lib/server/chat-swarm-service"
import { rateLimit, getClientIp } from "@/lib/rate-limit"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

const ShouldSchema = z.object({ input: z.string().max(8000) })

export const POST = withRBAC(async (req, _ctx) => {
  // 每轮消息发一次，与 /api/chat 同口径限流（2026-11-12 复核补闸）
  if (!rateLimit(getClientIp(req), 60, 60_000)) return errorResponse("过于频繁，请稍后重试", 429)
  try {
    const parsed = validateBody(await req.json(), ShouldSchema)
    if (parsed instanceof Response) return parsed
    return successResponse(shouldAutoSwarm(parsed.input))
  } catch (e) {
    logger.error("POST /api/swarm/should: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
