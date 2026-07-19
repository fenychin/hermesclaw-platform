import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { successResponse, errorResponse } from "@/lib/api-utils"; import { buildWorkspaceContext } from "@/lib/workspace"

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params; const ctx = await buildWorkspaceContext(request)
    const limit = parseInt(new URL(request.url).searchParams.get("limit") || "20", 10)
    // R-03: 排除软删除项目
    const existing = await prisma.project.findFirst({ where: { id, workspaceId: ctx.workspaceId, deletedAt: null } })
    if (!existing) return errorResponse("项目不存在", 404)
    // R-02: 优先用显式 projectId 外键查询，兜底匹配旧 inputContext JSON 路径（向后兼容）
    const runs = await prisma.workflowRun.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        OR: [
          { projectId: id },
          { inputContext: { path: "$.projectId", equals: id } } as any,
          { input: { contains: id } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    })
    return successResponse({ workflowRuns: runs.map((r: any) => ({ id: r.id, runId: r.runId, status: r.status, mode: r.mode, triggeredBy: r.triggeredBy, triggerType: r.triggerType, createdAt: r.createdAt.toISOString(), startedAt: r.startedAt?.toISOString() ?? null, completedAt: r.completedAt?.toISOString() ?? null, durationMs: r.durationMs, errorMessage: r.errorMessage })) })
  } catch (error) { logger.error('GET /api/projects/[id]/workflow-runs: 失败'); return errorResponse("服务器内部错误") }
}
