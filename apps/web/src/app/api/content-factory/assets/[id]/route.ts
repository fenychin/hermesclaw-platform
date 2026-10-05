import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  getAsset,
  updateAsset,
  archiveAsset,
  updateAssetSchema,
} from "@/lib/server/content-factory/asset-service"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const row = await getAsset(ctx.workspaceId, id)
    return successResponse(row)
  },
  "VIEWER",
)

export const PATCH = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)
    const parsed = updateAssetSchema.safeParse(rawBody)
    if (!parsed.success) {
      return errorResponse(
        `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        400,
      )
    }
    const row = await updateAsset(ctx.workspaceId, id, parsed.data)
    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_ASSET_UPDATE,
      entityType: "asset",
      entityId: row.id,
      keyInput: { fileName: row.fileName, licenseStatus: row.licenseStatus },
      metadata: { source: "api", version: row.version },
    })
    return successResponse(row)
  },
  "ADMIN",
)

export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request, ctx, { params }) => {
    const { id } = await params
    const row = await archiveAsset(ctx.workspaceId, id)
    // 数据闭环：归档资产的媒体收藏行级联清理（收藏 tab 不残留死链）
    await prisma.studioMediaFavorite.deleteMany({
      where: { workspaceId: ctx.workspaceId, assetId: id },
    })
    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_ASSET_ARCHIVE,
      entityType: "asset",
      entityId: row.id,
      keyInput: { fileName: row.fileName },
      metadata: { source: "api", archivedAt: row.archivedAt },
    })
    return successResponse(row)
  },
  "ADMIN",
)
