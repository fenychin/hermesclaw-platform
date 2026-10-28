import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { successResponse, errorResponse } from "@/lib/api-utils"; import { buildWorkspaceContext } from "@/lib/workspace"
import { assertProjectAccess } from "@/lib/server/project-access"

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params; const ctx = await buildWorkspaceContext(request)
    const limit = parseInt(new URL(request.url).searchParams.get("limit") || "20", 10)
    // R-03: 排除软删除项目；2026-10-15 叠加项目成员门禁
    const access = await assertProjectAccess(ctx, id, "VIEWER")
    if (access instanceof Response) return access
    // P2 兜底查询收窄（第三波 2026-07-20）：移除 OR 三条件兜底
    //   - 原 OR 含 { projectId: id } + { inputContext: { path: "$.projectId", equals: id } }
    //     + { input: { contains: id } }，JSON 路径 + LIKE 模糊匹配走全表扫描，性能差且存在误匹配
    //   - 前置条件：用户需执行 `pnpm tsx apps/web/scripts/backfill-workflow-run-project-id.ts --apply`
    //     完成历史数据回填，否则未回填的旧 run 将不可见（已在 README + backfill 脚本中提示）
    //   - workspaceId SQL 层过滤防跨租户（与 line 9 项目校验对齐）
    const runs = await prisma.workflowRun.findMany({
      where: { workspaceId: ctx.workspaceId, projectId: id },
      orderBy: { createdAt: "desc" },
      take: limit,
    })
    return successResponse({ workflowRuns: runs.map((r) => ({ id: r.id, runId: r.runId, status: r.status, mode: r.mode, triggeredBy: r.triggeredBy, triggerType: r.triggerType, createdAt: r.createdAt.toISOString(), startedAt: r.startedAt?.toISOString() ?? null, completedAt: r.completedAt?.toISOString() ?? null, durationMs: r.durationMs, errorMessage: r.errorMessage })) })
  } catch (error) { logger.error('GET /api/projects/[id]/workflow-runs: 失败'); return errorResponse("服务器内部错误") }
}
