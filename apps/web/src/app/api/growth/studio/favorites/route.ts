/**
 * 营销工作室模板收藏 API（用户级，落库 studio_template_favorites）
 *
 * GET    /api/growth/studio/favorites —— 当前用户收藏的模板 ID 列表
 * POST   /api/growth/studio/favorites —— body { templateId }：切换收藏（已收藏则取消），返回 { favorited }
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
) => {
  const rows = await prisma.studioTemplateFavorite.findMany({
    where: { workspaceId: ctx.workspaceId, userId: ctx.userId },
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
  const body = (await req.json().catch(() => null)) as { templateId?: string } | null
  const templateId = body?.templateId?.trim()
  if (!templateId) {
    return Response.json({ success: false, error: "templateId 不能为空" }, { status: 400 })
  }

  const where = {
    workspaceId_userId_templateId: {
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      templateId,
    },
  }
  const existing = await prisma.studioTemplateFavorite.findUnique({ where })
  if (existing) {
    await prisma.studioTemplateFavorite.delete({ where })
    return Response.json({ success: true, data: { templateId, favorited: false } })
  }
  await prisma.studioTemplateFavorite.create({
    data: { workspaceId: ctx.workspaceId, userId: ctx.userId, templateId },
  })
  return Response.json(
    { success: true, data: { templateId, favorited: true } },
    { status: 201 },
  )
}, "MEMBER")
