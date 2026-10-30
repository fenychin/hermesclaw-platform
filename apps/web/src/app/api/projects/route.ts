import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { ProjectCreateSchema, validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { listProjects, createProject } from "@/lib/server/project-service"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request); const sp = new URL(request.url).searchParams
    // 2026-10-15 项目多用户协作：非管理员仅可见自己被拉入的项目（服务层过滤）
    // P0-2（2026-10-29 审查修复）：不传 status 时由服务层默认过滤 archived（此前默认仅查 active，
    //   导致设置弹窗把状态改为 completed/on-hold/failed 后项目从列表页消失）
    return successResponse(await listProjects(ctx.workspaceId, sp.get("status") || "", parseInt(sp.get("page") || "1", 10), parseInt(sp.get("limit") || "20", 10), { userId: ctx.userId, role: ctx.role }))
  } catch (e) {
    logger.error("[projects/route] GET 获取项目列表失败", { error: e instanceof Error ? e.message : String(e) });
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    const actor = await actorFromSession(); const rawBody = await request.json()
    if (!rawBody.type) rawBody.type = "product-line"; if (!rawBody.owner) rawBody.owner = actor || "admin@hermesclaw.ai"
    // P2-11（2026-10-29 审查修复）：移除 description→productLine 借用 hack；
    // description 现由 ProjectCreateSchema 独立字段直接落库（Project.description 列）
    const parsed = validateBody(rawBody, ProjectCreateSchema); if (parsed instanceof Response) return parsed
    const project = await createProject(ctx.workspaceId, parsed, actor, { userId: ctx.userId })

    await writeAuditLog({
      actor,
      action: AuditAction.PROJECT_CREATED,
      targetType: "project",
      targetId: project.id,
      detail: `创建项目: ${project.name}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[projects/route] project.created 审计写入失败", { error: err instanceof Error ? err.message : String(err) });
    });

    return successResponse({ project: { id: project.id, name: project.name, status: project.status, createdAt: project.createdAt.toISOString(), updatedAt: project.updatedAt.toISOString() } }, 201)
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403);
    logger.error("[projects/route] POST 创建项目失败", {
      error: e instanceof Error ? e.message : String(e),
      stack: e instanceof Error ? e.stack : undefined,
      cause: e instanceof Error && e.cause ? String(e.cause) : undefined,
    });
    return errorResponse("服务器内部错误")
  }
}
