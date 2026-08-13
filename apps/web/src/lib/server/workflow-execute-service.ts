/**
 * Workflow Run Execute 治理服务
 *
 * 修复 P0-007：workflow-runs/[id]/execute 路径缺审计与审批回校。
 *
 * 将 /api/workflow-runs/[id]/execute 的治理逻辑收敛到此服务：
 * - 校验 WorkflowRun 归属当前 workspace
 * - 反向查验 pending ApprovalCheckpoint，存在则拦截
 * - 写入 task.dispatch 预审计（AGENTS.md §6.2）
 * - 调用 runtime-engine.executeWorkflowRun 并跟踪状态
 * - 执行错误不再静默吞掉，而是更新审计并记录日志
 *
 * 违反契约修复：AGENTS.md §6.2 审计必备、§3.5 审批引擎补充约定、
 *             §6.1 RBAC 与租户边界、§3.5 v3.11 Fast-fail 契约
 */
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { AppException } from "@/lib/server/exceptions"
import {
  executeWorkflowRun,
  type RuntimeEngineDeps,
} from "@/lib/server/workflow/runtime-engine"
import { logger } from "@/lib/logger"

export interface DispatchWorkflowExecutionInput {
  runId: string
  workspaceId: string
  actor: string
  deps?: RuntimeEngineDeps
}

export interface DispatchWorkflowExecutionResult {
  runId: string
  auditId: string
}

export class WorkflowRunOwnershipError extends AppException {
  constructor(runId: string, workspaceId: string) {
    super(
      "WORKFLOW_RUN_OWNERSHIP_DENIED",
      `WorkflowRun ${runId} 不属于当前工作空间 ${workspaceId}`,
      403,
      { runId, workspaceId },
    )
  }
}

export class WorkflowRunApprovalPendingError extends AppException {
  constructor(runId: string, checkpointId: string) {
    super(
      "WORKFLOW_RUN_APPROVAL_PENDING",
      `WorkflowRun ${runId} 存在待审批检查点 ${checkpointId}，禁止直接执行`,
      403,
      { runId, checkpointId },
    )
  }
}

export class WorkflowRunNotFoundError extends AppException {
  constructor(runId: string) {
    super("WORKFLOW_RUN_NOT_FOUND", `WorkflowRun 不存在：${runId}`, 404, {
      runId,
    })
  }
}

/**
 * 在治理校验通过后异步触发 WorkflowRun 执行。
 *
 * 返回时，执行已经启动；调用方可立即返回 HTTP 202/200。
 * 执行过程中的错误会通过 updateAuditEntry 更新为 failed 并写入 error 日志，
 * 不再静默吞掉。
 */
export async function dispatchWorkflowRunExecution(
  input: DispatchWorkflowExecutionInput,
): Promise<DispatchWorkflowExecutionResult> {
  const { runId, workspaceId, actor, deps } = input

  // 1. 查询 WorkflowRun 并校验归属（AGENTS.md §6.1）
  const run = await prisma.workflowRun.findUnique({
    where: { runId },
    select: {
      id: true,
      runId: true,
      workspaceId: true,
      workflowId: true,
      status: true,
      inputContext: true,
      envelopeSnapshot: true,
    },
  })
  if (!run) {
    throw new WorkflowRunNotFoundError(runId)
  }
  if (run.workspaceId !== workspaceId) {
    throw new WorkflowRunOwnershipError(runId, workspaceId)
  }

  // 2. 审批回校：查验是否存在 pending 状态的 ApprovalCheckpoint（AGENTS.md §3.5）
  const pendingCheckpoint = await prisma.approvalCheckpoint.findFirst({
    where: {
      workflowRunId: runId,
      decision: "pending",
      workspaceId,
    },
    select: { checkpointId: true },
    orderBy: { requestedAt: "desc" },
  })
  if (pendingCheckpoint) {
    throw new WorkflowRunApprovalPendingError(
      runId,
      pendingCheckpoint.checkpointId,
    )
  }

  // 3. task.dispatch 预审计（AGENTS.md §6.2 / §5 禁止静默执行）
  const inputTaskId = (run.inputContext as Record<string, unknown> | null)
    ?.taskId as string | undefined
  const envelopeTaskId = (run.envelopeSnapshot as Record<string, unknown> | null)
    ?.taskId as string | undefined
  const taskId = inputTaskId || envelopeTaskId || runId

  const audit = await createAuditEntry({
    actor,
    action: "task.dispatch",
    targetType: "workflow_run",
    targetId: runId,
    detail: `派发 WorkflowRun 执行: ${runId}`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: runId,
    contextSnapshot: {
      workflowId: run.workflowId,
      taskId,
      status: run.status,
    },
  })

  // 4. 触发执行；错误必须显式记录，禁止静默吞掉（AGENTS.md §3.5 v3.11）
  // P0-007: 成功和失败都必须更新审计状态
  executeWorkflowRun(runId, workspaceId, deps)
    .then(async () => {
      await updateAuditEntry({
        auditId: audit.auditId,
        status: "success",
        detail: `WorkflowRun 执行完成: ${runId}`,
      })
    })
    .catch(async (err) => {
      const errorMessage = err instanceof Error ? err.message : String(err)
      logger.error("[workflow-execute-service] WorkflowRun 执行失败", {
        runId,
        workspaceId,
        error: errorMessage,
      })
      await updateAuditEntry({
        auditId: audit.auditId,
        status: "failed",
        detail: `执行失败: ${errorMessage}`,
      })
    })

  // 预记录审计在同步阶段已创建；异步执行成功后由 runtime-engine 内部再更新为 success
  return { runId, auditId: audit.auditId }
}
