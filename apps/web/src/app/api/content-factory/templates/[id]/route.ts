/**
 * Template Detail API —— GET / PATCH / DELETE（归档语义）
 *
 * Prompt 2（M2-A 创意模板合同层）：
 * - GET：id + workspaceId 双重隔离（getTemplate 内部保证）
 * - PATCH：ADMIN 及以上；仅 draft 可改（published 后内容不可修改，409）；
 *   expectedVersion 乐观锁（错误版本 409）；GROWTH_TEMPLATE_UPDATE 审计
 * - DELETE：软删除 = 只写 archivedAt，绝不物理删除；幂等；GROWTH_TEMPLATE_ARCHIVE 审计
 */
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  getTemplate,
  updateTemplate,
  archiveTemplate,
  updateTemplateSchema,
} from "@/lib/server/content-factory/template-service"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params
    const row = await getTemplate(ctx.workspaceId, id)
    return successResponse(row)
  },
  "VIEWER",
)

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = updateTemplateSchema.safeParse(rawBody)
    if (!parsed.success) {
      return errorResponse(
        `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        400,
      )
    }

    const row = await updateTemplate(ctx.workspaceId, id, parsed.data)

    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_TEMPLATE_UPDATE,
      entityType: "creativeTemplate",
      entityId: id,
      keyInput: { code: row.code, name: row.name, version: row.version },
      metadata: { source: "api" },
    })

    return successResponse(row)
  },
  "ADMIN",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const row = await archiveTemplate(ctx.workspaceId, id)

    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_TEMPLATE_ARCHIVE,
      entityType: "creativeTemplate",
      entityId: id,
      keyInput: { code: row.code, name: row.name },
      metadata: { source: "api", archivedAt: row.archivedAt?.toISOString() ?? null },
    })

    return successResponse(row)
  },
  "ADMIN",
)
