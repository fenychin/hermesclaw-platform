/**
 * POST /api/projects/[id]/discussions/[sessionId]/messages — 讨论中真人插话（M2）
 *
 * - 仅 running 态讨论可插话（409 已结束）
 * - 项目 MEMBER+ 可插话（VIEWER 拒绝）
 * - 插话自动进入下一个发言智能体的上下文（引擎每回合读最近 12 条消息）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  interjectDiscussionMessage,
  DiscussionServiceError,
} from "@/lib/server/project-discussion-service"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

const InterjectSchema = z.object({
  content: z.string().min(1).max(4000),
})

export const POST = withRBAC<RouteContext<{ id: string; sessionId: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId, sessionId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole === "VIEWER") return errorResponse("观察者不能插话", 403)
    const parsed = validateBody(await req.json(), InterjectSchema)
    if (parsed instanceof Response) return parsed

    let senderName = ctx.userId ?? "成员"
    if (ctx.userId) {
      const { prisma } = await import("@/lib/prisma")
      const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } })
      senderName = me?.name || me?.email || senderName
    }

    const result = await interjectDiscussionMessage(projectId, ctx.workspaceId, sessionId, {
      content: parsed.content,
      sender: { userId: ctx.userId ?? "dev-bypass", name: senderName },
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof DiscussionServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST discussions/[sessionId]/messages: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
