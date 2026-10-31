/**
 * 任务留言红点（W2c）：负责人视角的未读留言计数与已读标记。
 * - GET  /api/projects/[id]/task-comments?view=unread-count — { count }（红点数据源）
 * - POST /api/projects/[id]/task-comments — { action: "mark-read" }（负责人查看后清红点）
 */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { logger } from "@/lib/logger"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    const view = new URL(req.url).searchParams.get("view") ?? "unread-count"
    if (view !== "unread-count") return errorResponse("不支持的视图", 400)
    const count = await prisma.taskComment.count({
      where: { projectId, workspaceId: ctx.workspaceId, readAt: null },
    })
    return successResponse({ count })
  } catch (e) {
    logger.error("GET /api/projects/[id]/task-comments: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")

const MarkReadSchema = z.object({ action: z.literal("mark-read") })

export const POST = withRBAC<RouteContext<{ id: string }>>(async (req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)
    // 仅项目负责人（或管理员豁免）可标记已读（红点面向负责人）
    if (access.projectRole !== null && access.projectRole !== "OWNER") {
      return errorResponse("仅项目负责人可标记留言已读", 403)
    }
    const parsed = validateBody(await req.json(), MarkReadSchema)
    if (parsed instanceof Response) return parsed
    const result = await prisma.taskComment.updateMany({
      where: { projectId, workspaceId: ctx.workspaceId, readAt: null },
      data: { readAt: new Date() },
    })
    return successResponse({ marked: result.count })
  } catch (e) {
    logger.error("POST /api/projects/[id]/task-comments: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")
