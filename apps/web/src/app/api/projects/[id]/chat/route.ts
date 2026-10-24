/**
 * GET   /api/projects/[id]/chat — 项目群聊房间状态（懒创建房间 + 最近消息 + 成员 + 应答模式）
 * PATCH /api/projects/[id]/chat — 更新群聊设置（agentAutoReply 三档；仅 OWNER/管理员）
 *
 * 2026-10-18 M1 项目空间 IM 群聊。房间 = 确定性 ID（room-<projectId>）的项目共享会话。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  getOrCreateProjectRoom,
  listProjectRoomMessages,
  setConversationAutoReplyMode,
  AGENT_AUTO_REPLY_MODES,
  type AgentAutoReplyMode,
  ProjectChatServiceError,
} from "@/lib/server/project-chat-service"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"

/** 首屏拉取的最近消息条数 */
const INITIAL_MESSAGE_LIMIT = 80

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)

    const room = await getOrCreateProjectRoom(projectId, ctx.workspaceId)
    const [messages, agentMembers] = await Promise.all([
      listProjectRoomMessages(projectId, room.id, { limit: INITIAL_MESSAGE_LIMIT }),
      // 群聊 @提及候选：项目 AGENT 型成员（名称供前端补全）
      import("@/lib/prisma").then(({ prisma }) =>
        prisma.projectMember.findMany({
          where: { projectId, workspaceId: ctx.workspaceId, memberType: "AGENT" },
          select: { agentId: true, agent: { select: { id: true, name: true } } },
        }),
      ),
    ])

    return successResponse({
      conversationId: room.id,
      agentAutoReply: room.agentAutoReply,
      humanTakeoverMode: room.humanTakeoverMode,
      messages,
      agentMembers: agentMembers
        .map((m) => m.agent)
        .filter((a): a is { id: string; name: string } => Boolean(a)),
    })
  } catch (e) {
    if (e instanceof ProjectChatServiceError) return errorResponse(e.message, e.status)
    logger.error("GET /api/projects/[id]/chat: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

const PatchChatSchema = z.object({
  agentAutoReply: z.enum(AGENT_AUTO_REPLY_MODES).optional(),
  /** M4-lite：交还 AI（仅支持显式 "none" —— 接管的进入只能由 pending/active 回到 none） */
  humanTakeoverMode: z.literal("none").optional(),
  /** 交还目标会话（默认房间；客服会话需指定） */
  conversationId: z.string().optional(),
}).refine((d) => d.agentAutoReply !== undefined || d.humanTakeoverMode !== undefined, {
  message: "至少提供 agentAutoReply 或 humanTakeoverMode 之一",
})

export const PATCH = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole !== null && access.projectRole !== "OWNER") {
      return errorResponse("仅群主可修改群聊设置", 403)
    }
    const parsed = validateBody(await req.json(), PatchChatSchema)
    if (parsed instanceof Response) return parsed

    const room = await getOrCreateProjectRoom(projectId, ctx.workspaceId)
    const targetConversationId = parsed.conversationId ?? room.id
    if (parsed.agentAutoReply !== undefined) {
      await setConversationAutoReplyMode(targetConversationId, parsed.agentAutoReply as AgentAutoReplyMode)
    }
    if (parsed.humanTakeoverMode === "none") {
      const { releaseHumanTakeover } = await import("@/lib/server/project-chat-service")
      const released = await releaseHumanTakeover(
        targetConversationId,
        projectId,
        ctx.workspaceId,
        ctx.userId ?? "dev-bypass",
      )
      if (!released) return errorResponse("会话未处于接管状态", 409)
    }
    return successResponse({
      conversationId: targetConversationId,
      agentAutoReply: parsed.agentAutoReply,
      humanTakeoverMode: parsed.humanTakeoverMode,
    })
  } catch (e) {
    if (e instanceof ProjectChatServiceError) return errorResponse(e.message, e.status)
    logger.error("PATCH /api/projects/[id]/chat: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
