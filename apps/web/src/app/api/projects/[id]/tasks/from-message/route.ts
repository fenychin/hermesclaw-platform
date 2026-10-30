/**
 * POST /api/projects/[id]/tasks/from-message — 群聊决议转任务（P2-10，2026-10-29）
 *
 * 把项目群聊房间中的一条决议消息确定性转化为项目任务（无 LLM 参与零幻觉）：
 * - VIEWER 拒写 403（与群聊发言同款门禁）；
 * - 服务端校验消息归属（会话∈项目 ∧ 消息∈会话），防伪造转化来源；
 * - 幂等：同一条消息重复点击只落一条任务（deduped=true 返回既有任务）。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  convertRoomMessageToTask,
  ProjectTaskConversionError,
} from "@/lib/server/project-task-conversion"
import { logger } from "@/lib/logger"

const ConvertFromMessageSchema = z.object({
  /** 群聊会话 ID（房间 room-<projectId> 或客服会话） */
  conversationId: z.string().min(1),
  /** 待转化的决议消息 ID */
  messageId: z.string().min(1),
})

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole === "VIEWER") return errorResponse("观察者不能创建任务", 403)

    const parsed = validateBody(await req.json(), ConvertFromMessageSchema)
    if (parsed instanceof Response) return parsed

    const result = await convertRoomMessageToTask({
      projectId,
      workspaceId: ctx.workspaceId,
      conversationId: parsed.conversationId,
      messageId: parsed.messageId,
    })
    return successResponse({ task: result.task, deduped: result.deduped }, result.deduped ? 200 : 201)
  } catch (e) {
    if (e instanceof ProjectTaskConversionError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/projects/[id]/tasks/from-message: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
