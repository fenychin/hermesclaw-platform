import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  getProduct,
  updateProduct,
  archiveProduct,
  updateProductSchema,
} from "@/lib/server/content-factory/product-service"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const row = await getProduct(ctx.workspaceId, id)
    return successResponse(row)
  },
  "VIEWER",
)

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = updateProductSchema.safeParse(rawBody)
    if (!parsed.success) {
      return errorResponse(
        `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        400,
      )
    }
    const row = await updateProduct(ctx.workspaceId, id, parsed.data)
    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_PRODUCT_UPDATE,
      entityType: "product",
      entityId: row.id,
      keyInput: { name: row.name, version: row.version },
      metadata: { source: "api" },
    })
    return successResponse(row)
  },
  "ADMIN",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const row = await archiveProduct(ctx.workspaceId, id)
    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_PRODUCT_ARCHIVE,
      entityType: "product",
      entityId: row.id,
      keyInput: { name: row.name },
      metadata: { source: "api", archivedAt: row.archivedAt },
    })
    return successResponse(row)
  },
  "ADMIN",
)
