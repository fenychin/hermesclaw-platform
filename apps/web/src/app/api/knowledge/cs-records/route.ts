/**
 * GET /api/knowledge/cs-records — 客服会话数据列表（2026-10-29 知识中心专属页签）
 *
 * 项目级对外智能客服的沉淀语料视图：以客户单个提问为节点的全量交互记录
 * （来源 CsInteractionRecord，W3 存档表）。供知识中心「客服数据」页签展示与检索。
 *
 * 门禁：projectId 必填 → resolveProjectAccess(VIEWER)（项目成员可读，管理员豁免）。
 */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext } from "@/lib/workspace"
import { resolveProjectAccess } from "@/lib/server/project-access"
import { logger } from "@/lib/logger"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const url = new URL(request.url)
    const projectId = url.searchParams.get("projectId") ?? ""
    const page = Math.max(Number(url.searchParams.get("page")) || 1, 1)
    const limit = Math.min(Number(url.searchParams.get("limit")) || 50, 100)
    const verdict = url.searchParams.get("verdict") ?? undefined

    if (!projectId) return errorResponse("projectId 为必填", 400)
    const access = await resolveProjectAccess(ctx, projectId)
    if (!access.ok) return errorResponse(access.message, access.status)

    const where: Record<string, unknown> = { workspaceId: ctx.workspaceId, projectId }
    if (verdict) where.satisfactionVerdict = verdict

    const [records, total, stats] = await Promise.all([
      prisma.csInteractionRecord.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true, channel: true, customerName: true, customerMessage: true,
          routedAgentName: true, routerDecision: true, replyExcerpt: true,
          satisfactionVerdict: true, escalatedToHuman: true, escalationCount: true, createdAt: true,
        },
      }),
      prisma.csInteractionRecord.count({ where }),
      prisma.csInteractionRecord.groupBy({
        by: ["satisfactionVerdict"],
        where: { workspaceId: ctx.workspaceId, projectId },
        _count: { _all: true },
      }),
    ])

    const statMap: Record<string, number> = {}
    for (const s of stats) statMap[s.satisfactionVerdict ?? "pending"] = s._count._all

    return successResponse({
      records: records.map((r) => ({ ...r, customerMessage: r.customerMessage.slice(0, 300), replyExcerpt: r.replyExcerpt?.slice(0, 300) ?? null })),
      total, page, limit, stats: statMap,
    })
  } catch (e) {
    logger.error("GET /api/knowledge/cs-records: 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}
