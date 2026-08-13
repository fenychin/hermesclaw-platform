/**
 * PR-3 — GET /api/research/status
 *
 * 简化版:不实现完整 SSE,只返回 WorkflowRun + EvaluationReport + SearchReport 当前状态。
 * 后续 PR 引入 SSE(SSE 推 step event)——任务清单§8 D8 留作 placeholder。
 *
 * RBAC=VIEWER,workspaceId 隔离
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      const url = new URL(request.url)
      const taskId = url.searchParams.get("taskId")
      const workflowRunId = url.searchParams.get("workflowRunId")
      if (!taskId && !workflowRunId) {
        return errorResponse("缺少 taskId 或 workflowRunId 查询参数", 400)
      }
      const where: Record<string, unknown> = { workspaceId: ctx.workspaceId }
      if (taskId) where.taskId = taskId
      if (workflowRunId) where.runId = workflowRunId

      const run = await prisma.workflowRun.findFirst({ where, orderBy: { startedAt: "desc" } })
      if (!run) return errorResponse("未找到 workflow run", 404)

      // 拉 StepRun 列表
      const stepRuns = await prisma.stepRun.findMany({
        where: { runId: run.runId },
        orderBy: { startedAt: "asc" },
      })
      // 拉 EvaluationReport(如有)
      const evaluation = await prisma.evaluationReport.findFirst({
        where: { workflowRunId: run.runId },
        orderBy: { createdAt: "desc" },
      })
      // 拉 SearchReport V2(如有)
      const searchReport = await prisma.searchReport.findFirst({
        where: { workflowRunId: run.runId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          schemaVersion: true,
          reportRevision: true,
          presentationStatus: true,
          traceId: true,
          previousRevisionId: true,
          qualityJson: true,
        },
      })
      // 拉 ExecutionSummary
      const summary = await prisma.executionSummary.findFirst({
        where: { workflowRunId: run.runId },
        orderBy: { createdAt: "desc" },
      })

      return successResponse({
        taskId,
        workflowRunId: run.runId,
        status: run.status,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        errorMessage: run.errorMessage,
        stepRuns: stepRuns.map((s) => ({
          stepId: s.stepId,
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          status: s.status,
          startedAt: s.startedAt,
          completedAt: s.completedAt,
          durationMs: s.durationMs,
          errorMessage: s.errorMessage,
        })),
        evaluationReport: evaluation
          ? {
              reportId: evaluation.reportId,
              score: evaluation.score,
              status: evaluation.status,
              summaryMd: evaluation.summaryMd,
              issues: evaluation.issues,
              createdAt: evaluation.createdAt,
            }
          : null,
        searchReport: searchReport
          ? {
              reportId: searchReport.id,
              title: searchReport.title,
              schemaVersion: searchReport.schemaVersion,
              reportRevision: searchReport.reportRevision,
              presentationStatus: searchReport.presentationStatus,
              traceId: searchReport.traceId,
              previousRevisionId: searchReport.previousRevisionId,
            }
          : null,
        executionSummary: summary
          ? {
              summaryId: summary.summaryId,
              finalStatus: summary.finalStatus,
              eventCount: summary.eventCount,
              completedAt: summary.completedAt,
            }
          : null,
      })
    } catch (err) {
      logger.error("research: status 异常")
      return errorResponse(
        `research.status 内部错误: ${err instanceof Error ? err.message : String(err)}`,
        500,
      )
    }
  },
  "VIEWER",
)
