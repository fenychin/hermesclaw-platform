/**
 * GET  /api/knowledge/domains —— 知识域列表（首访懒播种默认域，P4 知识本体）
 * POST /api/knowledge/domains —— 新建知识域（requireWritable）
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { listDomains, createDomain, type CreateDomainInput } from "@/lib/server/knowledge/domain-service"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const actor = await actorFromSession()
    const url = new URL(request.url)
    const includeDeprecated = url.searchParams.get("includeDeprecated") === "true"
    const domains = await listDomains(ctx.workspaceId, actor, { includeDeprecated })
    return successResponse({ domains })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/domains 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()

    const body = (await request.json()) as Record<string, unknown>
    const key = typeof body.key === "string" ? body.key : ""
    const label = typeof body.label === "string" ? body.label : ""
    if (!key.trim() || !label.trim()) {
      return errorResponse("key 与 label 不能为空", 400)
    }
    try {
      const domain = await createDomain(
        ctx.workspaceId,
        {
          key,
          label,
          labelEn: typeof body.labelEn === "string" ? body.labelEn : undefined,
          labelHk: typeof body.labelHk === "string" ? body.labelHk : undefined,
          description: typeof body.description === "string" ? body.description : undefined,
          parentKey: typeof body.parentKey === "string" ? body.parentKey : undefined,
          keywords: Array.isArray(body.keywords) ? (body.keywords as string[]) : undefined,
          sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : undefined,
        },
        actor,
      )
      return successResponse({ domain }, 201)
    } catch (e) {
      const msg = e instanceof Error ? e.message : "创建失败"
      return errorResponse(msg, 400)
    }
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/domains 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
