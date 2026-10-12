/**
 * 营销工作室模板收藏 API（用户级，落库 studio_template_favorites）
 *
 * GET    /api/growth/studio/favorites —— 当前用户收藏的模板 ID 列表
 * POST   /api/growth/studio/favorites —— body { templateId }：切换收藏（已收藏则取消），返回 { favorited }
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"

/** 收藏是用户级数据：缺 userId 一律 401，禁止回落共享桶（防跨用户收藏混淆） */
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
  const rows = await prisma.studioTemplateFavorite.findMany({
    where: { workspaceId: ctx.workspaceId, userId },
    select: { templateId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  })
  return Response.json({
    success: true,
    data: { templateIds: rows.map((row) => row.templateId) },
  })
}, "MEMBER")

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const userId = requireUserId(ctx)
  if (!userId) {
    return Response.json({ success: false, error: "未登录，无法收藏" }, { status: 401 })
  }
  const body = (await req.json().catch(() => null)) as { templateId?: string } | null
  const templateId = body?.templateId?.trim()
  if (!templateId) {
    return Response.json({ success: false, error: "templateId 不能为空" }, { status: 400 })
  }

  const where = {
    workspaceId_userId_templateId: {
      workspaceId: ctx.workspaceId,
      userId,
      templateId,
    },
  }
  const existing = await prisma.studioTemplateFavorite.findUnique({ where })
  if (existing) {
    await prisma.studioTemplateFavorite.delete({ where })
    return Response.json({ success: true, data: { templateId, favorited: false } })
  }
  await prisma.studioTemplateFavorite.create({
    data: { workspaceId: ctx.workspaceId, userId, templateId },
  })
  return Response.json(
    { success: true, data: { templateId, favorited: true } },
    { status: 201 },
  )
}, "MEMBER")
