/**
 * POST /api/projects/[id]/chat/customer-sessions/[conversationId]/close — 客服会话结案
 * （2026-10-29 会话生命周期第三层）
 *
 * 客户问题解决后由客服标记结案：ImChatMapping.csStatus → closed；
 * 同时释放 M4 接管状态（pending/active → none，房间广播）；审计留痕。
 * 结案会话不再出现在活跃列表（侧栏/面板默认 active）；客户新消息自动复开
 * （project-chat-turn 复开逻辑）。幂等：已结案重复调用直接返回成功。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { prisma } from "@/lib/prisma"
import { emitProjectRoomEvent } from "@/lib/server/project-chat-emitter"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

export const POST = withRBAC<RouteContext<{ id: string; conversationId: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId, conversationId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole === "VIEWER") return errorResponse("观察者不能结案会话", 403)

    const mapping = await prisma.imChatMapping.findFirst({
      where: { conversationId, projectId, workspaceId: ctx.workspaceId },
      select: { id: true, channel: true, csStatus: true },
    })
    if (!mapping) return errorResponse("客服会话不存在", 404)

    const actor = await actorFromSession()
    if (mapping.csStatus !== "closed") {
      await prisma.imChatMapping.update({
        where: { id: mapping.id },
        data: { csStatus: "closed", csClosedAt: new Date(), csClosedBy: ctx.userId ?? actor },
      })
      // 结案释放接管状态（pending/active → none）+ 房间广播（实时面板摘除待接管徽标）
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { humanTakeoverMode: true },
      })
      if (conv && conv.humanTakeoverMode !== "none") {
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { humanTakeoverMode: "none", takeoverByUserId: null, takeoverAt: null, takeoverPendingReason: null },
        })
        emitProjectRoomEvent({
          eventId: `evt-${crypto.randomUUID()}`,
          eventType: "room.takeover.changed",
          projectId,
          conversationId,
          workspaceId: ctx.workspaceId,
          payload: { mode: "none", byUserId: ctx.userId ?? null, reason: "客服会话已结案" },
          timestamp: new Date().toISOString(),
          version: "1.0",
        })
      }
      await writeAuditLog({
        actor,
        action: AuditAction.CONVERSATION_UPDATE,
        targetType: "conversation",
        targetId: conversationId,
        detail: `客服会话标记结案（channel=${mapping.channel}）`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: { projectId, conversationId, kind: "cs_session_close" },
      }).catch(() => {})
    }
    return successResponse({ conversationId, csStatus: "closed" })
  } catch (e) {
    logger.error("POST customer-sessions/[conversationId]/close: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
