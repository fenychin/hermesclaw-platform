/**
 * BrandKit Detail API —— GET / PATCH / DELETE（归档语义）
 *
 * Prompt 1（M1 品牌上下文层）：
 * - GET：id + workspaceId 双重隔离（getBrandKit 内部保证）
 * - PATCH：ADMIN 及以上；version 乐观递增；已归档禁编辑（409）；GROWTH_BRANDKIT_UPDATE 审计
 * - DELETE：软删除 = 只写 archivedAt，绝不物理删除；幂等；GROWTH_BRANDKIT_ARCHIVE 审计
 */
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  getBrandKit,
  updateBrandKit,
  archiveBrandKit,
  updateBrandKitSchema,
} from "@/lib/server/content-factory/brand-service"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params
    const row = await getBrandKit(ctx.workspaceId, id)
    return successResponse(row)
  },
  "VIEWER",
)

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = updateBrandKitSchema.safeParse(rawBody)
    if (!parsed.success) {
      return errorResponse(
        `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        400,
      )
    }

    const row = await updateBrandKit(ctx.workspaceId, id, parsed.data)

    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_BRANDKIT_UPDATE,
      entityType: "brandKit",
      entityId: id,
      keyInput: { name: row.name, version: row.version },
      metadata: { source: "api" },
    })

    return successResponse(row)
  },
  "ADMIN",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const row = await archiveBrandKit(ctx.workspaceId, id)

    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_BRANDKIT_ARCHIVE,
      entityType: "brandKit",
      entityId: id,
      keyInput: { name: row.name },
      metadata: { source: "api", archivedAt: row.archivedAt?.toISOString() ?? null },
    })

    return successResponse(row)
  },
  "ADMIN",
)
