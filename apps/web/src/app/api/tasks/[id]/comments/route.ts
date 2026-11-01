/**
 * 任务留言（W2c，2026-10-29）：被邀请成员（含 VIEWER）在任务下提建议/疑问，
 * 负责人任务栏红点提醒跟进。
 * - GET  /api/tasks/[id]/comments — 该任务的留言列表（项目成员可读）
 * - POST /api/tasks/[id]/comments — 留言（项目 VIEWER+；聊天窗口只读成员的协作通道）
 */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { logger } from "@/lib/logger"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id } = await routeCtx.params
    const task = await prisma.task.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { projectId: true } })
    if (!task) return errorResponse("任务不存在", 404)
    if (task.projectId) {
      const access = await resolveProjectAccess(ctx, task.projectId)
      if (!access.ok) return errorResponse(access.message, access.status)
    }
    const comments = await prisma.taskComment.findMany({
      where: { taskId: id, workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "asc" },
      take: 100,
    })
    return successResponse({ comments })
  } catch (e) {
    logger.error("GET /api/tasks/[id]/comments: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

const CommentCreateSchema = z.object({
  content: z.string().min(1).max(2000),
  kind: z.enum(["suggestion", "question"]).optional().default("suggestion"),
})

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id } = await routeCtx.params
    const task = await prisma.task.findFirst({ where: { id, workspaceId: ctx.workspaceId }, select: { projectId: true, title: true } })
    if (!task) return errorResponse("任务不存在", 404)
    if (!task.projectId) return errorResponse("仅项目任务支持留言", 400)
    const access = await resolveProjectAccess(ctx, task.projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const parsed = validateBody(await req.json(), CommentCreateSchema)
    if (parsed instanceof Response) return parsed

    let authorName = ctx.userId ?? "成员"
    if (ctx.userId) {
      const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } })
      authorName = me?.name || me?.email || authorName
    }
    const comment = await prisma.taskComment.create({
      data: {
        workspaceId: ctx.workspaceId,
        projectId: task.projectId,
        taskId: id,
        authorId: ctx.userId ?? "anonymous",
        authorName,
        kind: parsed.kind,
        content: parsed.content.trim(),
      },
    })
    return successResponse({ comment }, 201)
  } catch (e) {
    logger.error("POST /api/tasks/[id]/comments: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
