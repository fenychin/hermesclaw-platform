import { prisma } from "@/lib/prisma"; import { logger } from "@/lib/logger"
import { successResponse, errorResponse, serializeWorkflow } from "@/lib/api-utils"
import { type WorkspaceContext } from "@/lib/workspace"; import type { Prisma } from "@/generated/prisma-v3/client"
import { withRBAC } from "@/lib/server/api-handler"

const INDUSTRY_KEYWORDS: Record<string, string[]> = { "foreign-trade": ["询盘", "开发信", "客户画像", "报价", "样品", "订单", "展会", "跟进"] }

// P1-7 修复：GET 补 withRBAC("VIEWER")，防止跨工作空间越权读取
export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)

    // P2 修复断点 D：当提供 bindingId 时，返回该 binding 关联的 WorkflowRun 列表
    // 前端 evidence 页面调用 /api/workflows?bindingId=xxx 期望返回 { runs: WorkflowRun[] }
    // 链路：bindingId → TesterWorkspaceBinding(campaignId+userId) → InviteOnboardingOutbox(workflowRunId) → WorkflowRun
    const bindingId = searchParams.get("bindingId")
    if (bindingId) {
      const binding = await prisma.testerWorkspaceBinding.findUnique({
        where: { bindingId },
        select: { campaignId: true, userId: true, workspaceId: true },
      })
      if (!binding) {
        return successResponse({ runs: [] })
      }
      const outboxes = await prisma.inviteOnboardingOutbox.findMany({
        where: {
          campaignId: binding.campaignId,
          userId: binding.userId,
          workspaceId: binding.workspaceId,
          workflowRunId: { not: null },
        },
        select: { workflowRunId: true },
        take: 500,
      })
      const runIds = outboxes.map((o) => o.workflowRunId).filter((v): v is string => v !== null)
      if (runIds.length === 0) {
        return successResponse({ runs: [] })
      }
      const runs = await prisma.workflowRun.findMany({
        where: { runId: { in: runIds } },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: {
          runId: true,
          workflowId: true,
          status: true,
          mode: true,
          triggeredBy: true,
          triggerType: true,
          startedAt: true,
          completedAt: true,
          durationMs: true,
          errorMessage: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      return successResponse({ runs })
    }

    const industry = searchParams.get("industry"); const status = searchParams.get("status") ?? "active"
    const where: Prisma.WorkflowWhereInput = { workspaceId: ctx.workspaceId, status }
    const keywords = industry ? INDUSTRY_KEYWORDS[industry] : null
    if (keywords) where.OR = keywords.map(kw => ({ name: { contains: kw } }))
    // 性能修复（2026-09-03）：nodes/edges 为大 JSON 字段，无 take 会拖慢大工作区列表
    const workflows = await prisma.workflow.findMany({ where, orderBy: { updatedAt: "desc" }, take: 200, select: { id: true, name: true, description: true, status: true, nodes: true, edges: true, createdAt: true, updatedAt: true } })
    return successResponse({ workflows: workflows.map(wf => serializeWorkflow(wf)) })
  } catch (error) { logger.error("GET /api/workflows: 失败"); return errorResponse("服务器内部错误") }
}, "VIEWER")
