/**
 * GET /api/projects/[id]/discussions/recommend — 智能组队推荐
 * （ruflo APSC 信息素思想：按讨论贡献 EMA 排序本项目智能体，供发起弹窗展示 ⭐ 推荐与默认排序）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { assertProjectAccess } from "@/lib/server/project-access"
import { prisma } from "@/lib/prisma"

export const GET = withRBAC<RouteContext<{ id: string }>>(async (_req, ctx, routeCtx) => {
  try {
    const { id: projectId } = await routeCtx.params
    const access = await assertProjectAccess(ctx, projectId, "VIEWER")
    if (access instanceof Response) return access

    const members = await prisma.projectMember.findMany({
      where: { projectId, workspaceId: ctx.workspaceId, memberType: "AGENT" },
      select: {
        agentId: true,
        discussionStats: true,
        agent: { select: { id: true, name: true, role: true } },
      },
    })

    const items = members
      .map((m) => {
        let ema: number | null = null
        let discussions = 0
        try {
          const stats = m.discussionStats ? (JSON.parse(m.discussionStats) as { ema?: number; discussions?: number }) : null
          if (stats && typeof stats.ema === "number") ema = stats.ema
          if (stats && typeof stats.discussions === "number") discussions = stats.discussions
        } catch { /* 档案损坏按无记录 */ }
        return {
          agentId: m.agent?.id ?? m.agentId,
          name: m.agent?.name ?? "",
          role: m.agent?.role ?? "",
          ema,
          discussions,
          recommended: ema !== null && ema >= 0.7,
        }
      })
      .sort((a, b) => (b.ema ?? -1) - (a.ema ?? -1)) // 无档案排后，EMA 降序

    return successResponse({ items })
  } catch (e) {
    logger.error("GET /api/projects/[id]/discussions/recommend: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
