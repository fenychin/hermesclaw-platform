/**
 * GET /api/search/runs/[id]
 *
 * 单一接入点查询 search run 状态。
 * 行为等价于 /api/search/status/[id]，命名与 POST /api/search/runs 配对。
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 run id", 400)

      // 与 /api/search/status/[id] 同形：
      //  - OR 多字段查（taskId / id / workflowRunId / traceId）
      //  - 关联 ApprovalCheckpoint / AuditLog / Receipts / Evidence
      //  - 不引入新的数据库访问边界
      const task = await prisma.searchTask.findFirst({
        where: {
          OR: [
            { taskId: id },
            { id },
            { workflowRunId: id },
            { traceId: id },
          ],
          workspaceId: ctx.workspaceId,
        },
        include: {
          receipts: { orderBy: { executedAt: "asc" } },
          evidence: true,
        },
      })

      if (!task) {
        return errorResponse("搜索 run 不存在或无权访问", 404)
      }

      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: { taskId: task.taskId, workspaceId: ctx.workspaceId },
      })

      const auditLogs = await prisma.auditLog.findMany({
        where: {
          OR: [
            { targetId: task.taskId },
            { workflowRunId: task.workflowRunId },
          ],
          workspaceId: ctx.workspaceId,
        },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          actor: true,
          action: true,
          detail: true,
          riskLevel: true,
          status: true,
          createdAt: true,
        },
      })

      // receipt completeness
      const expectedSteps: string[] = []
      try {
        const plan = task.planJson as unknown as { stepIds?: string[] }
        if (plan && Array.isArray(plan.stepIds))
          expectedSteps.push(...plan.stepIds)
      } catch {
        // 静默
      }
      const completedSteps = task.receipts.length
      const receiptCompleteness =
        expectedSteps.length === 0
          ? { expected: 0, completed: completedSteps, ratio: 1 }
          : {
              expected: expectedSteps.length,
              completed: Math.min(completedSteps, expectedSteps.length),
              ratio: Math.min(completedSteps / expectedSteps.length, 1),
            }

      const evidencePackLinks = task.evidence
        ? {
            evidencePackId: task.evidence.evidencePackId,
            apiUrl: `/api/search/status/${task.taskId}/evidence`,
            sourceUrls: safeJsonArray(task.evidence.sourceUrls),
            // P1-1.2 修复(2026-07-17):补全 resultSnippets 字段回传
            // 前端 handleSearchSend 需要页面正文摘要(非仅 URL)注入 LLM 上下文
            resultSnippets: safeJsonObjectArray(task.evidence.resultSnippets),
            generatedAt: task.evidence.generatedAt,
            version: task.evidence.version,
          }
        : null

      const lastReceipt = task.receipts[task.receipts.length - 1]
      const successfulReceipt = task.receipts.find(
        (r) => r.outcome === "success",
      )
      const executionSummary = {
        taskId: task.taskId,
        status: task.executionStatus,
        attempts: task.attempts,
        lastEngineType: lastReceipt?.engineType ?? task.engineType,
        lastFailureReason: task.lastFailureReason,
        lastErrorMessage: task.lastErrorMessage,
        lastSuccessfulAt: successfulReceipt?.executedAt ?? null,
        completedAt: task.completedAt,
        totalDurationMs:
          task.completedAt && task.createdAt
            ? new Date(task.completedAt).getTime() -
              new Date(task.createdAt).getTime()
            : null,
      }

      return successResponse({
        taskId: task.taskId,
        workflowRunId: task.workflowRunId,
        traceId: task.traceId,
        executionStatus: task.executionStatus,
        approvalStatus: checkpoint?.decision ?? task.approvalStatus,
        riskLevel: task.riskLevel,
        engineType: task.engineType,
        intentType: task.intentType,
        query: task.query,
        receiptCompleteness,
        auditTrace: {
          auditId: auditLogs[0]?.id ?? null,
          logs: auditLogs,
        },
        evidencePackLinks,
        executionSummary,
        approvals: checkpoint
          ? {
              checkpointId: checkpoint.checkpointId,
              decision: checkpoint.decision,
              triggerReason: checkpoint.triggerReason,
              expiresAt: checkpoint.expiresAt,
              decidedAt: checkpoint.decidedAt,
              decidedBy: checkpoint.decidedBy,
            }
          : null,
      })
    } catch (error) {
      logger.error("[search/runs] 查询失败", {
        error: error instanceof Error ? error.message : String(error),
      })
      return errorResponse("查询搜索 run 状态失败", 500)
    }
  },
  "VIEWER",
)

function safeJsonArray(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}

/**
 * 解析 JSON 字符串为对象数组。
 * 用于 resultSnippets 字段（元素结构为 { url, title, snippet, ... }）。
 */
function safeJsonObjectArray(
  value: string | null | undefined,
): Array<{ url?: string; title?: string; snippet?: string; [key: string]: unknown }> {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as Array<{ url?: string; title?: string; snippet?: string }>) : []
  } catch {
    return []
  }
}
