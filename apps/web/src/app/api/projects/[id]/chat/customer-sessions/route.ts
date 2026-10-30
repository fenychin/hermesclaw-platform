/**
 * GET /api/projects/[id]/chat/customer-sessions — 渠道客服会话列表（R3b + 2026-10-29 归档库扩展）
 *
 * 群聊（客服）Tab「外部客服」面板与「客服历史对话」侧栏的数据源；2026-10-29 扩展为
 * 全量归档库：分页 + 客户名/渠道/生命周期筛选 + 可调消息量（抽屉完整对话视图）。
 *
 * 生命周期（W 第三层）：ImChatMapping.csStatus = active | closed（结案）；
 * 客户新消息自动复开（project-chat-turn）。默认仅返回 active（既有消费方零改动兼容）。
 *
 * 门禁：withRBAC VIEWER + resolveProjectAccess（项目成员可读，管理员豁免）。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { toRoomMessage } from "@/lib/server/project-chat-service"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

const MESSAGES_PER_SESSION = 20

export const GET = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)

    const url = new URL(req.url)
    // 归档库分页/筛选参数（缺省 = 既有行为：最近 5 个活跃会话，每会话 20 条消息）
    const page = Math.max(Number(url.searchParams.get("page")) || 1, 1)
    const pageSize = Math.min(Math.max(Number(url.searchParams.get("pageSize")) || 5, 1), 20)
    const messagesLimit = Math.min(Math.max(Number(url.searchParams.get("messagesLimit")) || MESSAGES_PER_SESSION, 5), 100)
    const search = url.searchParams.get("search")?.trim() ?? ""
    const channel = url.searchParams.get("channel")?.trim() ?? ""
    const status = url.searchParams.get("status") ?? "active" // active | closed | all

    const where: Record<string, unknown> = { workspaceId: ctx.workspaceId, projectId }
    if (channel) where.channel = channel
    if (status !== "all") where.csStatus = status
    if (search) {
      where.conversation = { title: { contains: search } }
    }

    const [mappings, total] = await Promise.all([
      prisma.imChatMapping.findMany({
        where,
        orderBy: { lastActiveAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { conversationId: true, channel: true, lastActiveAt: true, csStatus: true, csClosedAt: true },
      }),
      prisma.imChatMapping.count({ where }),
    ])

    const sessions = (await Promise.all(
      mappings.map(async (m) => {
        const conv = await prisma.conversation.findFirst({
          where: { id: m.conversationId, projectId, workspaceId: ctx.workspaceId },
          select: {
            id: true, title: true,
            humanTakeoverMode: true, takeoverPendingReason: true,
            updatedAt: true,
          },
        })
        if (!conv) return null
        const rows = await prisma.conversationMessage.findMany({
          where: { conversationId: conv.id },
          orderBy: { createdAt: "desc" },
          take: messagesLimit,
        })
        return {
          conversationId: conv.id,
          channel: m.channel,
          title: conv.title,
          humanTakeoverMode: conv.humanTakeoverMode,
          takeoverPendingReason: conv.takeoverPendingReason,
          csStatus: m.csStatus,
          csClosedAt: m.csClosedAt?.toISOString() ?? null,
          updatedAt: conv.updatedAt.toISOString(),
          lastActiveAt: m.lastActiveAt.toISOString(),
          messages: [...rows].reverse().map((r) => toRoomMessage(r)),
        }
      }),
    )).filter((s): s is NonNullable<typeof s> => s !== null)

    return successResponse({ sessions, total, page, pageSize })
  } catch (e) {
    logger.error("GET /api/projects/[id]/chat/customer-sessions: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
