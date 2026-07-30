/**
 * /api/orchestration/[sessionId]/kanban —— 多 Agent 协作看板视图（M11.2 #14）
 *
 * GET: 返回当前 session 下所有 SubAgentTask，按 subAgentId × 状态分列，
 * 同时返回关联的 workflowRunId 供前端查询 ActionReceipt。
 *
 * 输出结构：
 * {
 *   sessionId, sessionStatus, workflowRunId,
 *   columns: [
 *     { agentId, agentName, tasks, byStatus },
 *     ...
 *   ],
 *   summary: { pending, running, completed, failed, skipped, total }
 * }
 */
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"

export const runtime = "nodejs"

export const GET = withRBAC(
  async (req: Request, ctx: any, routeCtx: any) => {
    const { sessionId } = await routeCtx.params
    if (!sessionId) {
      return NextResponse.json({ success: false, error: "缺少 sessionId" }, { status: 400 })
    }

    const session = await prisma.orchestrationSession.findFirst({
      where: { sessionId, workspaceId: ctx.workspaceId },
      select: { sessionId: true, subAgentIds: true, status: true, workflowRunId: true },
    })
    if (!session) {
      return NextResponse.json({ success: false, error: "Session 未找到" }, { status: 404 })
    }

    const subAgentIds = (JSON.parse(session.subAgentIds) as string[]) ?? []
    if (subAgentIds.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          sessionId,
          sessionStatus: session.status,
          workflowRunId: session.workflowRunId,
          columns: [],
          summary: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 0, total: 0 },
        },
      })
    }

    // 抓取 sub-agent 元数据（最佳努力；找不到时显示 agentId 占位）
    const agents = await prisma.agent.findMany({
      where: { id: { in: subAgentIds } },
      select: { id: true, name: true },
    })
    const agentNameMap = new Map(agents.map((a) => [a.id, a.name]))

    // 抓取该 session 下的所有 SubAgentTask
    const tasks = await prisma.subAgentTask.findMany({
      where: { sessionId, workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "asc" },
    })

    // 按 agentId × status 分组
    const buckets = new Map<string, Map<string, typeof tasks>>()
    const summary = {
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      total: tasks.length,
    }
    for (const t of tasks) {
      if (!buckets.has(t.agentId)) buckets.set(t.agentId, new Map())
      const m = buckets.get(t.agentId)!
      if (!m.has(t.status)) m.set(t.status, [])
      m.get(t.status)!.push(t)
      if (t.status === "pending") summary.pending += 1
      else if (t.status === "running") summary.running += 1
      else if (t.status === "completed") summary.completed += 1
      else if (t.status === "failed") summary.failed += 1
      else if (t.status === "skipped") summary.skipped += 1
    }

    const columns = subAgentIds.map((agentId) => {
      const m = buckets.get(agentId) ?? new Map<string, typeof tasks>()
      const byStatus: Record<string, typeof tasks> = {}
      for (const [status, list] of m.entries()) byStatus[status] = list
      return {
        agentId,
        agentName: agentNameMap.get(agentId) ?? `(unknown:${agentId})`,
        tasks: tasks.filter((t) => t.agentId === agentId),
        byStatus,
      }
    })

    return NextResponse.json({
      success: true,
      data: {
        sessionId,
        sessionStatus: session.status,
        workflowRunId: session.workflowRunId,
        columns,
        summary,
      },
    })
  },
  "MEMBER",
)