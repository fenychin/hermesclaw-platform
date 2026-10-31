/**
 * GET  /api/projects/[id]/chat/messages — 房间消息列表（?since= 增量轮询兜底 / SSE 断线补偿）
 * POST /api/projects/[id]/chat/messages — 真人成员发言（写库 + SSE 广播 + 触发 Agent 应答）
 *
 * 2026-10-18 M1 项目空间 IM 群聊。VIEWER 拒写 403（读走 GET /chat 或 SSE stream）。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  getOrCreateProjectRoom,
  listProjectRoomMessages,
  sendProjectChatMessage,
  ProjectChatServiceError,
} from "@/lib/server/project-chat-service"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)

    const room = await getOrCreateProjectRoom(projectId, ctx.workspaceId)
    const since = new URL(req.url).searchParams.get("since") ?? undefined
    const messages = await listProjectRoomMessages(projectId, room.id, { since, limit: 100 })
    return successResponse({ conversationId: room.id, messages })
  } catch (e) {
    if (e instanceof ProjectChatServiceError) return errorResponse(e.message, e.status)
    logger.error("GET /api/projects/[id]/chat/messages: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

const SendMessageSchema = z.object({
  content: z.string().min(1).max(8000),
  /** 可选指定会话（默认房间；M4 客服接管时也复用本端点回复客户会话） */
  conversationId: z.string().optional(),
})

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole === "VIEWER") return errorResponse("观察者不能发言", 403)
    const parsed = validateBody(await req.json(), SendMessageSchema)
    if (parsed instanceof Response) return parsed

    // 服务端派生发送者（不信任客户端）
    let senderName = ctx.userId ?? "成员"
    if (ctx.userId) {
      const { prisma } = await import("@/lib/prisma")
      const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } })
      senderName = me?.name || me?.email || senderName
    }

    // 目标会话：显式指定（客服会话）或默认房间
    let conversationId = parsed.conversationId
    if (!conversationId) {
      const room = await getOrCreateProjectRoom(projectId, ctx.workspaceId)
      conversationId = room.id
    }

    const result = await sendProjectChatMessage({
      projectId,
      workspaceId: ctx.workspaceId,
      conversationId,
      content: parsed.content,
      sender: { userId: ctx.userId ?? "dev-bypass", name: senderName },
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof ProjectChatServiceError) return errorResponse(e.message, e.status)
    logger.error("POST /api/projects/[id]/chat/messages: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
