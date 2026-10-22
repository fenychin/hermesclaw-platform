import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  listAssets,
  createAsset,
  createAssetSchema,
} from "@/lib/server/content-factory/asset-service"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const url = new URL(request.url)
  const includeArchived = url.searchParams.get("includeArchived") === "true"
  const brandKitId = url.searchParams.get("brandKitId") ?? undefined
  const productId = url.searchParams.get("productId") ?? undefined
  const rows = await listAssets(ctx.workspaceId, { brandKitId, productId, includeArchived })
  return successResponse(rows)
}, "VIEWER")

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)
  const parsed = createAssetSchema.safeParse(rawBody)
  if (!parsed.success) {
    return errorResponse(
      `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      400,
    )
  }
  const row = await createAsset(ctx.workspaceId, parsed.data)
  await recordContentFactoryAudit({
    workspaceId: ctx.workspaceId,
    actorId: ctx.userId ?? "unknown",
    action: AuditAction.GROWTH_ASSET_UPLOAD,
    entityType: "asset",
    entityId: row.id,
    keyInput: { fileName: row.fileName, licenseStatus: row.licenseStatus },
    metadata: { source: "api", version: row.version },
  })
  return successResponse(row, 201)
  // MEMBER：素材上传是工作室成员的日常内容生产动作（复刻弹窗产品图直传/素材中心上传共用），
  // ADMIN 门禁会把 MEMBER 的上传链路整个打断（数据链闭环修复）；改/删仍保持 ADMIN 治理门禁。
}, "MEMBER")
