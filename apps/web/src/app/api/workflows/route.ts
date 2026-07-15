import { prisma } from "@/lib/prisma"; import { logger } from "@/lib/logger"
import { successResponse, errorResponse, serializeWorkflow } from "@/lib/api-utils"
import { type WorkspaceContext } from "@/lib/workspace"; import type { Prisma } from "@/generated/prisma-v3/client"
import { withRBAC } from "@/lib/server/api-handler"

const INDUSTRY_KEYWORDS: Record<string, string[]> = { "foreign-trade": ["询盘", "开发信", "客户画像", "报价", "样品", "订单", "展会", "跟进"] }

// P1-7 修复：GET 补 withRBAC("VIEWER")，防止跨工作空间越权读取
export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)
    const industry = searchParams.get("industry"); const status = searchParams.get("status") ?? "active"
    const where: Prisma.WorkflowWhereInput = { workspaceId: ctx.workspaceId, status }
    const keywords = industry ? INDUSTRY_KEYWORDS[industry] : null
    if (keywords) where.OR = keywords.map(kw => ({ name: { contains: kw } }))
    const workflows = await prisma.workflow.findMany({ where, orderBy: { updatedAt: "desc" }, select: { id: true, name: true, description: true, status: true, nodes: true, edges: true, createdAt: true, updatedAt: true } })
    return successResponse({ workflows: workflows.map(wf => serializeWorkflow(wf)) })
  } catch (error) { logger.error("GET /api/workflows: 失败"); return errorResponse("服务器内部错误") }
}, "VIEWER")
