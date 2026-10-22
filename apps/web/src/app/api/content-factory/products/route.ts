import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  listProducts,
  createProduct,
  createProductSchema,
} from "@/lib/server/content-factory/product-service"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const url = new URL(request.url)
  const includeArchived = url.searchParams.get("includeArchived") === "true"
  const brandKitId = url.searchParams.get("brandKitId") ?? undefined
  const rows = await listProducts(ctx.workspaceId, { brandKitId, includeArchived })
  return successResponse(rows)
}, "VIEWER")

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)
  const parsed = createProductSchema.safeParse(rawBody)
  if (!parsed.success) {
    return errorResponse(
      `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      400,
    )
  }
  const row = await createProduct(ctx.workspaceId, parsed.data)
  await recordContentFactoryAudit({
    workspaceId: ctx.workspaceId,
    actorId: ctx.userId ?? "unknown",
    action: AuditAction.GROWTH_PRODUCT_CREATE,
    entityType: "product",
    entityId: row.id,
    keyInput: { name: row.name, brandKitId: row.brandKitId },
    metadata: { source: "api", version: row.version },
  })
  return successResponse(row, 201)
}, "ADMIN")
