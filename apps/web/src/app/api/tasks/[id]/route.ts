import { errorResponse } from "@/lib/api-utils"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { z } from "zod"
import { patchTask, cancelTask, TaskMutationError } from "@/lib/server/task-mutations"
import { resolveProjectAccess } from "@/lib/server/project-access"

const TaskPatchSchema = z.object({ status: z.enum(["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"]).optional(), priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional() })
function handleErr(e: unknown) { if (e instanceof TaskMutationError) return ApiResponse.error(e.message, e.httpStatus); return ApiResponse.error("内部错误", 500) }

/** W1 数据沙盒隔离（2026-10-29）：任务归属项目时强制项目 MEMBER 门禁（修复前仅 workspace 校验，
 *  同租户任意成员可改删他人项目任务）；无项目归属的裸任务保持原 workspace MEMBER 语义 */
async function guardTaskProjectAccess(ctx: WorkspaceContext, taskId: string): Promise<Response | null> {
  const task = await prisma.task.findFirst({ where: { id: taskId, workspaceId: ctx.workspaceId }, select: { projectId: true } })
  if (!task) return ApiResponse.error("任务不存在", 404)
  if (!task.projectId) return null
  const access = await resolveProjectAccess(ctx, task.projectId)
  if (!access.ok) return ApiResponse.error(access.message, access.status)
  if (access.projectRole === "VIEWER") return ApiResponse.error("观察者不能修改任务", 403)
  return null
}

export const PATCH = withRBAC(async (request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params; const parsed = TaskPatchSchema.safeParse(await request.json())
  if (!parsed.success) return errorResponse("请求体格式错误", 400)
  const denied = await guardTaskProjectAccess(ctx, id)
  if (denied) return denied
  try { return ApiResponse.ok(await patchTask(id, ctx.workspaceId, parsed.data.status, parsed.data.priority)) } catch (e) { return handleErr(e) }
}, "MEMBER")

export const DELETE = withRBAC(async (_request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
  const { id } = await routeContext.params
  const denied = await guardTaskProjectAccess(ctx, id)
  if (denied) return denied
  try { return ApiResponse.ok(await cancelTask(id, ctx.workspaceId)) } catch (e) { return handleErr(e) }
}, "MEMBER")
