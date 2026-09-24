/**
 * 营销工作室画廊统计 API（排序因子：复刻次数 > 点击量 > 每日轮换）
 *
 * GET /api/growth/studio/gallery-stats
 * 返回当前工作区：
 * - replicaCounts：按模板聚合的生成任务数（复刻次数，来自 GenerationJob.templateId）
 * - clickCounts：按模板聚合的卡片点击数（StudioTemplateStat）
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
) => {
  const [replicaGroups, clickStats] = await Promise.all([
    prisma.generationJob.groupBy({
      by: ["templateId"],
      where: { workspaceId: ctx.workspaceId, templateId: { not: null } },
      _count: { _all: true },
    }),
    prisma.studioTemplateStat.findMany({
      where: { workspaceId: ctx.workspaceId },
      select: { templateId: true, clickCount: true },
    }),
  ])

  const replicaCounts: Record<string, number> = {}
  for (const group of replicaGroups) {
    if (group.templateId) replicaCounts[group.templateId] = group._count._all
  }
  const clickCounts: Record<string, number> = {}
  for (const stat of clickStats) {
    clickCounts[stat.templateId] = stat.clickCount
  }

  return Response.json({ success: true, data: { replicaCounts, clickCounts } })
}, "MEMBER")

/**
 * POST /api/growth/studio/gallery-stats —— 卡片点击量上报（fire-and-forget）
 * body { templateId }：clickCount 原子自增 + lastClickedAt 更新
 */
export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const body = (await req.json().catch(() => null)) as { templateId?: string } | null
  const templateId = body?.templateId?.trim()
  if (!templateId) {
    return Response.json({ success: false, error: "templateId 不能为空" }, { status: 400 })
  }
  await prisma.studioTemplateStat.upsert({
    where: {
      workspaceId_templateId: { workspaceId: ctx.workspaceId, templateId },
    },
    create: { workspaceId: ctx.workspaceId, templateId, clickCount: 1, lastClickedAt: new Date() },
    update: { clickCount: { increment: 1 }, lastClickedAt: new Date() },
  })
  return Response.json({ success: true })
}, "MEMBER")
