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
  const [replicaGroups, clickStats, metrics] = await Promise.all([
    prisma.generationJob.groupBy({
      by: ["templateId"],
      where: { workspaceId: ctx.workspaceId, templateId: { not: null } },
      _count: { _all: true },
    }),
    prisma.studioTemplateStat.findMany({
      where: { workspaceId: ctx.workspaceId },
      select: { templateId: true, clickCount: true },
    }),
    // 营销指引回流（闭环批次 C）：按归因快照冻结的 templateId 聚合发布表现（只读，
    // 不触发自动策略——§4.2 EvalRuleSet 修改须走提案审批）
    prisma.performanceMetric.findMany({
      where: { workspaceId: ctx.workspaceId },
      select: { attribution: true, impressions: true, views: true, conversions: true, leads: true },
      take: 2000,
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

  // 表现分数按模板聚合（attribution.templateId 冻结快照）：转化×20 + 线索×5 + 曝光/100
  const performanceScores: Record<string, { views: number; conversions: number; score: number }> = {}
  for (const metric of metrics) {
    const attribution = metric.attribution as { templateId?: unknown } | null
    const templateId =
      attribution && typeof attribution === "object" && typeof attribution.templateId === "string"
        ? attribution.templateId
        : null
    if (!templateId) continue
    const agg = performanceScores[templateId] ?? { views: 0, conversions: 0, score: 0 }
    const impressions = metric.impressions ?? 0
    const views = metric.views ?? 0
    const conversions = metric.conversions ?? 0
    const leads = metric.leads ?? 0
    agg.views += views || impressions
    agg.conversions += conversions
    agg.score += conversions * 20 + leads * 5 + Math.round((views || impressions) / 100)
    performanceScores[templateId] = agg
  }

  return Response.json({ success: true, data: { replicaCounts, clickCounts, performanceScores } })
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
