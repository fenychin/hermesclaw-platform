/**
 * GET  /api/projects/[id]/discussions — 讨论状态（当前会话 + 发言流，前端轮询）
 * POST /api/projects/[id]/discussions — 发起讨论（项目成员；参与智能体须为本项目 AGENT 成员）
 *
 * 2026-10-15 多 Agent 群聊讨论；防死亡螺旋闸位见 project-discussion-service.ts 头注。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { startDiscussion, getDiscussionState, DiscussionServiceError } from "@/lib/server/project-discussion-service"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { prisma } from "@/lib/prisma"

const StartDiscussionSchema = z.object({
  topic: z.string().min(1).max(2000),
  participantAgentIds: z.array(z.string()).min(1).max(4),
  /** 各参与智能体的独立模型分配（服务端强制多样性校验：同模型不得重复分配） */
  participantModels: z.record(z.string(), z.object({ provider: z.string(), model: z.string() })).optional(),
  /** 质疑者（魔鬼代言人）：可选一名参与智能体，专职挑战共识 */
  devilAdvocateAgentId: z.string().optional(),
  conversationId: z.string().optional(),
})

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    return successResponse(await getDiscussionState(projectId, ctx.workspaceId))
  } catch (e) {
    if (e instanceof DiscussionServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("GET /api/projects/[id]/discussions: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    if (access.projectRole === "VIEWER") return errorResponse("观察者不能发起讨论", 403)
    const parsed = validateBody(await req.json(), StartDiscussionSchema)
    if (parsed instanceof Response) return parsed

    // 发起人显示名（讨论流内头像标注）
    let startedByName: string | undefined
    if (ctx.userId) {
      const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } })
      startedByName = me?.name ?? undefined
    }

    const result = await startDiscussion(projectId, ctx.workspaceId, {
      topic: parsed.topic,
      participantAgentIds: parsed.participantAgentIds,
      participantModels: parsed.participantModels,
      devilAdvocateAgentId: parsed.devilAdvocateAgentId,
      startedBy: ctx.userId ?? "system",
      startedByName,
      conversationId: parsed.conversationId,
    })
    return successResponse(result, 201)
  } catch (e) {
    if (e instanceof DiscussionServiceError) return errorResponse(e.message, e.httpStatus)
    logger.error("POST /api/projects/[id]/discussions: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
