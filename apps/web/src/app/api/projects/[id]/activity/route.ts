/**
 * GET /api/projects/[id]/activity
 *
 * 返回项目级活动流：AgentLog + AuditLog，按时间倒序合并。
 * 用于项目详情页"动态"Tab 的真实数据源。
 *
 * 归属域：Hermes（控制核监控层）
 * 输入契约：projectId (URL param) + workspaceId (from session)
 * 输出契约：{ events: UnifiedActivityEvent[] }
 * 过滤逻辑：AgentLog 通过 workflowRunId 关联到本项目的 WorkflowRun 进行过滤
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, type WorkspaceContext } from "@/lib/workspace"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"

interface UnifiedActivityEvent {
  id: string
  type: "agent-log" | "audit-log"
  action: string
  detail: string
  actor: string
  status: string
  riskLevel: string | null
  timestamp: string
  workflowRunId: string | null
}

/** AgentLog 活动流所需字段最小面（与下方 select 对齐，映射与 catch 空数组共用） */
interface AgentLogBrief {
  id: string
  agentId: string | null
  source: string
  taskName: string
  status: string
  detail: string | null
  riskLevel: string | null
  workflowRunId: string | null
  createdAt: Date
}

/** AuditLog 活动流所需字段最小面 */
interface AuditLogBrief {
  id: string
  actor: string
  action: string
  detail: string | null
  status: string
  riskLevel: string | null
  workflowRunId: string | null
  createdAt: Date
}

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id: projectId } = await routeCtx.params
    const url = new URL(request.url)
    const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "20", 10) || 20, 1), 100)

    // 验证项目归属（R-03: 排除软删除项目）
    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: ctx.workspaceId, deletedAt: null },
      select: { id: true },
    })
    if (!project) return errorResponse("项目不存在", 404)

    // 1. 查找属于本项目的 workflowRun IDs（作为 AgentLog 过滤依据）
    // P2 兜底查询收窄（第三波 2026-07-20）：移除 OR 三条件兜底（JSON 路径 + input LIKE）
    //   - 前置条件：用户需运行 backfill-workflow-run-project-id.ts --apply 回填历史数据
    //   - workspaceId SQL 层过滤防跨租户
    // 性能修复（2026-09-03）：活动页只需近期上下文，runId 集合原先无界增长
    // （既拖慢本查询，又让下游 in 查询退化），现按时间倒序截取最近 200 条。
    const projectRuns = await prisma.workflowRun.findMany({
      where: { workspaceId: ctx.workspaceId, projectId },
      select: { runId: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    })
    const projectRunIds = projectRuns.map((r: { runId: string }) => r.runId)

    // 2. 并行查询 AgentLog + AuditLog
    // P3 一致性修复（第三波 2026-07-20）：AuditLog OR 条件清理
    //   - 移除冗余的 { targetId: projectId }（已被 { targetType: "project", targetId: projectId } 覆盖，
    //     且前者会误匹配 targetType=agent 但 targetId 恰为 projectId 的脏数据）
    //   - 移除 "__none__" 兜底值（用条件分支替代，避免 Prisma 拒绝空 in 数组）
    const auditWhere: {
      workspaceId: string;
      OR: Array<{ targetType: string; targetId: string } | { workflowRunId: { in: string[] } }>;
    } = {
      workspaceId: ctx.workspaceId,
      OR: [{ targetType: "project", targetId: projectId }],
    }
    if (projectRunIds.length > 0) {
      auditWhere.OR.push({ workflowRunId: { in: projectRunIds } })
    }
    const [agentLogs, auditLogs] = await Promise.all([
      // AgentLog：仅取属于本项目的 workflowRun 的日志
      projectRunIds.length > 0
        ? prisma.agentLog.findMany({
            where: {
              workspaceId: ctx.workspaceId,
              workflowRunId: { in: projectRunIds },
            },
            orderBy: { createdAt: "desc" },
            take: limit,
            select: {
              id: true, agentId: true, source: true, taskName: true,
              status: true, detail: true, riskLevel: true,
              workflowRunId: true, createdAt: true,
            },
          })
        : Promise.resolve([]),
      // AuditLog：按 projectId 直接/间接关联
      prisma.auditLog.findMany({
        where: auditWhere,
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true, actor: true, action: true, detail: true,
          targetType: true, targetId: true, riskLevel: true,
          status: true, workflowRunId: true, createdAt: true,
        },
      }),
    ]).catch((err) => {
      logger.error("GET /api/projects/[id]/activity: 查询失败", { error: err instanceof Error ? err.message : "未知" })
      return [[], []] as [AgentLogBrief[], AuditLogBrief[]]
    })

    // 3. 合并 + 排序
    const agentEvents: UnifiedActivityEvent[] = agentLogs.map((a: AgentLogBrief) => ({
      id: a.id,
      type: "agent-log" as const,
      action: a.taskName,
      detail: a.detail ?? "",
      actor: a.agentId || a.source || "system",
      status: a.status,
      riskLevel: a.riskLevel,
      timestamp: a.createdAt.toISOString(),
      workflowRunId: a.workflowRunId,
    }))

    const auditEvents: UnifiedActivityEvent[] = auditLogs.map((a: AuditLogBrief) => ({
      id: a.id,
      type: "audit-log" as const,
      action: a.action,
      detail: a.detail ?? "",
      actor: a.actor || "system",
      status: a.status,
      riskLevel: a.riskLevel,
      timestamp: a.createdAt.toISOString(),
      workflowRunId: a.workflowRunId,
    }))

    const events = [...agentEvents, ...auditEvents]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, limit)

    return successResponse({ events, total: events.length, projectId })
  } catch (error) {
    logger.error("GET /api/projects/[id]/activity: 失败", { error: error instanceof Error ? error.message : "未知" })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
