/**
 * WorkflowRun Resolver — 治理主键 workflowRunId 统一解析服务
 *
 * P1-9 修复（AGENTS.md §3.5 v3.28 四层日志链）：
 * - 为 Canary / Snapshot / Rollback 等治理操作提供 workflowRunId 统一解析
 * - 优先级: 直接参数 > ApprovalCheckpoint > Proposal 关联 > TaskEnvelope 关联
 * - 不允许写 "unknown" / placeholder / 静默 null
 * - 无法解析时 fail-closed 返回 WORKFLOW_RUN_REQUIRED 或创建受 Hermes 管理的治理 WorkflowRun
 *
 * 归属域: Hermes Control Kernel（控制内核）
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import crypto from "crypto"

export class WorkflowRunRequiredError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly context: string
  ) {
    super(`WORKFLOW_RUN_REQUIRED: ${context}`)
    this.name = "WorkflowRunRequiredError"
  }
}

export interface ResolveWorkflowRunIdInput {
  /** 直接参数（最高优先级） */
  workflowRunId?: string
  /** proposalId 用于关联 ApprovalCheckpoint */
  proposalId?: string
  /** taskId 用于关联 TaskEnvelope */
  taskId?: string
  /** agentId 用于辅助查找（非直接关联键） */
  agentId?: string
  /** workspace 隔离 */
  workspaceId: string
  /** 调用上下文描述（用于审计与错误信息） */
  context: string
  /** 调用者标识 */
  actor?: string
  /** 是否在无法解析时创建治理 WorkflowRun（默认 false = fail-closed） */
  createGovernanceRunIfMissing?: boolean
}

/**
 * 解析 workflowRunId，确保治理审计可回放。
 *
 * 解析优先级:
 * 1. 直接参数 workflowRunId
 * 2. ApprovalCheckpoint.workflowRunId (via proposalId)
 * 3. TaskEnvelope.workflowRunId (via taskId)
 *
 * 无法解析时:
 * - createGovernanceRunIfMissing=true: 创建受 Hermes 管理的治理 WorkflowRun
 * - createGovernanceRunIfMissing=false (默认): 抛出 WorkflowRunRequiredError
 *
 * 禁止返回 undefined / null / "unknown" / placeholder。
 */
export async function resolveWorkflowRunId(
  input: ResolveWorkflowRunIdInput
): Promise<string> {
  const { workspaceId, context, actor = "system" } = input

  // 1. 直接参数
  if (input.workflowRunId && input.workflowRunId.trim()) {
    return input.workflowRunId.trim()
  }

  // 2. ApprovalCheckpoint (via proposalId)
  if (input.proposalId) {
    try {
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: { proposalId: input.proposalId, workspaceId },
        select: { workflowRunId: true, checkpointId: true },
        orderBy: { requestedAt: "desc" },
      })
      if (checkpoint?.workflowRunId) {
        return checkpoint.workflowRunId
      }
    } catch (err) {
      logger.error("[workflow-run-resolver] ApprovalCheckpoint lookup failed", {
        workspaceId,
        proposalId: input.proposalId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 3. TaskEnvelope (via taskId)
  if (input.taskId) {
    try {
      const envelope = await prisma.taskEnvelope.findUnique({
        where: { taskId: input.taskId },
        select: { workflowRunId: true },
      })
      if (envelope?.workflowRunId) {
        return envelope.workflowRunId
      }
    } catch (err) {
      logger.error("[workflow-run-resolver] TaskEnvelope lookup failed", {
        workspaceId,
        taskId: input.taskId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 4. 无法解析 — fail-closed 或创建治理 WorkflowRun
  if (input.createGovernanceRunIfMissing) {
    const governanceRunId = `run-gov-${crypto.randomUUID()}`
    const governanceTaskId = `task-gov-${crypto.randomUUID()}`

    try {
      // 查找或创建一个默认治理 workflow
      let workflow = await prisma.workflow.findFirst({
        where: { workspaceId, name: "Hermes Governance Workflow" },
        select: { id: true },
      })
      if (!workflow) {
        workflow = await prisma.workflow.create({
          data: {
            id: `wf-gov-${crypto.randomUUID()}`,
            workspaceId,
            name: "Hermes Governance Workflow",
            description: "Hermes 控制内核治理操作专用工作流（自动创建）",
            status: "active",
            nodes: "[]",
            edges: "[]",
          },
        })
      }

      await prisma.workflowRun.create({
        data: {
          runId: governanceRunId,
          workspaceId,
          workflowId: workflow.id,
          status: "completed",
          mode: "sequential",
          triggeredBy: actor,
          triggerType: "system",
          inputContext: {
            governanceContext: context,
            source: "workflow-run-resolver",
            createdAt: new Date().toISOString(),
          },
          startedAt: new Date(),
          completedAt: new Date(),
          durationMs: 0,
        },
      })

      await writeAuditLog({
        actor,
        action: "governance.workflow_run.created",
        targetType: "workflow_run",
        targetId: governanceRunId,
        detail: `治理 WorkflowRun 自动创建: ${context}`,
        riskLevel: "low",
        workspaceId,
        workflowRunId: governanceRunId,
        contextSnapshot: {
          governanceRunId,
          governanceTaskId,
          reason: "no_existing_workflow_run_for_governance_action",
          source: input.proposalId ? "proposal" : input.taskId ? "task" : "unknown",
          proposalId: input.proposalId,
          taskId: input.taskId,
        },
      })

      return governanceRunId
    } catch (err) {
      logger.error("[workflow-run-resolver] Failed to create governance WorkflowRun", {
        workspaceId,
        context,
        error: err instanceof Error ? err.message : String(err),
      })
      // 创建也失败，必须 fail-closed
    }
  }

  // 写审计：WORKFLOW_RUN_REQUIRED
  try {
    await writeAuditLog({
      actor,
      action: "governance.workflow_run.required",
      targetType: "workspace",
      targetId: workspaceId,
      detail: `治理操作缺少 workflowRunId，已 fail-closed: ${context}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        errorCode: "WORKFLOW_RUN_REQUIRED",
        context,
        proposalId: input.proposalId,
        taskId: input.taskId,
      },
    })
  } catch {
    // 审计写入失败不掩盖原始错误
  }

  throw new WorkflowRunRequiredError(workspaceId, context)
}
