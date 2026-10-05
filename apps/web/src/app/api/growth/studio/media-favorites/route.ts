/**
 * 营销工作室媒体收藏 API（用户级，落库 studio_media_favorites）
 *
 * 与模板收藏（/api/growth/studio/favorites → studio_template_favorites）同一套
 * 收藏体系与鉴权模式（workspace + user 隔离，缺登录 401），收藏统一走数据库。
 *
 * GET  /api/growth/studio/media-favorites —— 当前用户收藏的媒体列表
 *        （join assets 回填 fileName/fileType；已归档/已删除资产的收藏行
 *        惰性清理后不返回，保证收藏 tab 无死链）
 * POST /api/growth/studio/media-favorites —— body { assetId }：切换收藏
 *        （已收藏则取消），返回 { assetId, favorited }
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"

/** 收藏是用户级数据：缺 userId 一律 401（与模板收藏同一门禁语义） */
function requireUserId(ctx: WorkspaceContext): string | null {
  return ctx.userId?.trim() || null
}

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
) => {
  const userId = requireUserId(ctx)
  if (!userId) {
    return Response.json({ success: false, error: "未登录，无法读取收藏" }, { status: 401 })
  }
  const rows = await prisma.studioMediaFavorite.findMany({
    where: { workspaceId: ctx.workspaceId, userId },
    orderBy: { createdAt: "desc" },
  })
  if (rows.length === 0) {
    return Response.json({ success: true, data: { favorites: [] } })
  }

  // join assets 回填展示字段，并惰性清理死链（资产已归档/删除 → 收藏行连带删除）
  const assetIds = Array.from(new Set(rows.map((row) => row.assetId)))
  const assetRows = await prisma.asset.findMany({
    where: { workspaceId: ctx.workspaceId, id: { in: assetIds }, archivedAt: null },
    select: { id: true, fileName: true, fileType: true },
  })
  const assetById = new Map(assetRows.map((row) => [row.id, row]))
  const deadIds = rows.filter((row) => !assetById.has(row.assetId)).map((row) => row.assetId)
  if (deadIds.length > 0) {
    await prisma.studioMediaFavorite.deleteMany({
      where: { workspaceId: ctx.workspaceId, userId, assetId: { in: deadIds } },
    })
  }

  const favorites = rows
    .filter((row) => assetById.has(row.assetId))
    .map((row) => ({
      key: row.assetId,
      assetId: row.assetId,
      jobType: row.jobType,
      favoritedAt: row.createdAt.toISOString(),
      fileName: assetById.get(row.assetId)?.fileName ?? null,
      fileType: assetById.get(row.assetId)?.fileType ?? null,
    }))
  return Response.json({ success: true, data: { favorites } })
}, "MEMBER")

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const userId = requireUserId(ctx)
  if (!userId) {
    return Response.json({ success: false, error: "未登录，无法收藏" }, { status: 401 })
  }
  const body = (await req.json().catch(() => null)) as { assetId?: string; jobType?: string } | null
  const assetId = body?.assetId?.trim()
  if (!assetId) {
    return Response.json({ success: false, error: "assetId 不能为空" }, { status: 400 })
  }
  const jobType = body?.jobType?.trim() === "video" ? "video" : "image"

  const where = {
    workspaceId_userId_assetId: {
      workspaceId: ctx.workspaceId,
      userId,
      assetId,
    },
  }
  const existing = await prisma.studioMediaFavorite.findUnique({ where })
  if (existing) {
    await prisma.studioMediaFavorite.delete({ where })
    return Response.json({ success: true, data: { assetId, favorited: false } })
  }
  await prisma.studioMediaFavorite.create({
    data: { workspaceId: ctx.workspaceId, userId, assetId, jobType },
  })
  return Response.json(
    { success: true, data: { assetId, favorited: true } },
    { status: 201 },
  )
}, "MEMBER")
