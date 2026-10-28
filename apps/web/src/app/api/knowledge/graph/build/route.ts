/**
 * POST /api/knowledge/graph/build —— LLM 实体抽取构建图谱候选快照（P4）
 *
 * requireWritable 门禁；DeepSeek 未配置 / 无 active 快照时返回 503/400 语义错误，
 * 不产生半成品快照。候选快照发布仍走评估 + 审批 promote 门禁。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { extractGraphSnapshot } from "@/lib/server/knowledge/graph-extraction"

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()

    try {
      const result = await extractGraphSnapshot(ctx.workspaceId, actor)
      return successResponse(result, 201)
    } catch (e) {
      const msg = e instanceof Error ? e.message : "图谱抽取失败"
      if (msg.startsWith("DEEPSEEK_UNAVAILABLE")) return errorResponse(msg, 503)
      if (msg.startsWith("NO_")) return errorResponse(msg, 400)
      logger.error("POST /api/knowledge/graph/build 抽取失败", { error: msg })
      return errorResponse("图谱抽取失败", 500)
    }
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("POST /api/knowledge/graph/build 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
