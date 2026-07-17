/* eslint-disable @typescript-eslint/no-explicit-any */
import { ApiResponse } from '@/lib/server/api-response'; import { withRBAC } from '@/lib/server/api-handler'
import { getWorkflowRunStatus, WorkflowRunNotFoundError } from '@/lib/server/workflow/runtime-engine'; import { prisma } from '@/lib/prisma'
import { getWorkflowRunEvidence } from '@/lib/server/evidence-helpers'
import { getDeliveryPlanByWorkflowRun } from '@/lib/server/delivery-plan-service'
import { getDeliveryRecordByWorkflowRun } from '@/lib/server/delivery-evaluation-service'
import { resolveRollbackContract } from '@/lib/server/delivery-rollback-service'

export const GET = withRBAC(async (_req: Request, ctx: any, routeCtx: any) => {
  const { id } = await routeCtx.params
  try {
    const { run, steps, summary } = await getWorkflowRunStatus(id, ctx.workspaceId)
    const total = summary.total || 0; const progress = total > 0 ? Math.round(((summary.completed || 0) + (summary.skipped || 0)) / total * 100) : 0
    const runningStep = steps.find((s: any) => s.status === 'running')
    const currentNodeId = runningStep?.nodeId || steps.find((s: any) => s.status === 'pending')?.nodeId || null

    // 审计日志：最近 5 条（作为执行审计证据，明确标注数据源）
    const logs = await prisma.auditLog.findMany({
      where: { workspaceId: ctx.workspaceId, workflowRunId: id },
      orderBy: { createdAt: 'desc' },
      take: 5,
    })

    // ExecutionEvent 查找：优先 ExecutionSummary 表（治理闭环球），其次 dag-runner SSE 日志
    const summaries = await prisma.executionSummary.findMany({
      where: { workspaceId: ctx.workspaceId, workflowRunId: id },
      orderBy: { createdAt: 'desc' },
      take: 3,
    })

    // Memory 记录：关联此 WorkflowRun 的记忆体条目
    const memories = await prisma.memory.findMany({
      where: { workspaceId: ctx.workspaceId, workflowRunId: id },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, type: true, summary: true, source: true, createdAt: true },
    })

    // Task 记录：关联 projectId 的 Task
    // task-dispatch-service 在创建 Task 时 relatedId 存的是 taskId（即 envelope.taskId）
    // 而 run.inputContext?.taskId 即为该 taskId，用此查找
    let taskProjectId: string | null = null
    try {
      const inputCtx = (run.inputContext as any) || {}
      const taskId = inputCtx?.taskId || null
      if (taskId) {
        const task = await prisma.task.findFirst({
          where: { workspaceId: ctx.workspaceId, id: taskId },
          select: { projectId: true, title: true },
        })
        if (task?.projectId) taskProjectId = task.projectId
      }
    } catch {}

    // 兼容：relatedId 可能存 runId
    if (!taskProjectId) {
      try {
        const task = await prisma.task.findFirst({
          where: { workspaceId: ctx.workspaceId, relatedId: run.runId || id },
          select: { projectId: true },
        })
        if (task?.projectId) taskProjectId = task.projectId
      } catch {}
    }

    // 动作回执：来自 ActionReceipt 表，是外部执行的真实证据
    const receipts = await prisma.actionReceipt.findMany({
      where: { workspaceId: ctx.workspaceId, workflowRunId: id },
      orderBy: { executedAt: 'desc' },
      take: 20,
    })

    let checkpointId = null
    let approvalStatus: string | null = null
    let approvalRiskLevel: string | null = null
    let approvalAutomationLevel: string | null = null
    if (run.status === 'waiting') {
      const cp = await prisma.approvalCheckpoint.findFirst({
        where: { workflowRunId: id, decision: 'pending' },
        orderBy: { createdAt: 'desc' }
      })
      checkpointId = cp?.checkpointId || null
      approvalStatus = cp?.decision || null
      approvalRiskLevel = cp?.riskLevel || null
      approvalAutomationLevel = cp?.automationLevel || null
    }

    // Phase 2: 交付计划（DeliveryPlan）— 展示计划/审批/风险/自动化等级
    const plan = await getDeliveryPlanByWorkflowRun(id, ctx.workspaceId)

    // Phase 3: 交付记录（DeliveryRecord）— 完成裁定结果与证据
    const deliveryRecord = await getDeliveryRecordByWorkflowRun(id, ctx.workspaceId)

    // Phase 4: 回滚契约（RollbackContract）— 回滚可用性与状态
    const rollback = await resolveRollbackContract(id, ctx.workspaceId)

    const evidence = await getWorkflowRunEvidence(ctx.workspaceId, id)

    return ApiResponse.ok({
      status: run.status,
      policySnapshotVersion: evidence.policySnapshotVersion,
      auditTraceId: evidence.auditTraceId,
      leaseStatus: evidence.leaseStatus,
      runtimeHealth: evidence.runtimeHealth,
      currentNodeId,
      progress,
      checkpointId,
      taskProjectId,
      // Phase 2: 交付计划与审批门禁状态（前端展示用）
      plan: plan ? {
        planId: plan.planId,
        version: plan.version,
        status: plan.status,
        goal: plan.payload.goal,
        scope: plan.payload.scope,
        steps: plan.payload.steps,
        acceptanceCriteria: plan.payload.acceptanceCriteria,
        risks: plan.payload.risks,
        rollbackPlan: plan.payload.rollbackPlan,
        approvalCheckpointId: plan.approvalCheckpointId,
      } : null,
      approvalStatus: approvalStatus || (plan?.status === 'dispatched' ? 'auto-approved' : plan?.status || null),
      riskLevel: plan?.riskLevel || approvalRiskLevel || null,
      automationLevel: plan?.automationLevel || approvalAutomationLevel || null,
      // Phase 3: 交付记录（完成裁定结果，供卡片展示 delivery status + 证据）
      deliveryRecord: deliveryRecord ? {
        recordId: deliveryRecord.recordId,
        status: deliveryRecord.status,
        summary: deliveryRecord.summary,
        receiptIntegrity: deliveryRecord.receiptIntegrity,
        receiptCompleteness: deliveryRecord.receiptIntegrity,
        approvalStatus: deliveryRecord.approvalStatus,
        traceId: deliveryRecord.traceId,
        evaluatedAt: deliveryRecord.evaluatedAt,
      } : null,
      // Phase 4: 回滚契约（卡片展示 rollbackPlan/rollbackStatus/回滚证据）
      rollback: {
        available: rollback.available,
        method: rollback.method,
        status: rollback.status,
        rollbackPlan: rollback.rollbackPlan,
        reason: rollback.reason,
        rollbackRecordId: rollback.rollbackRecordId,
        checkpointId: rollback.checkpointId,
        evidence: rollback.evidence,
      },
      // Phase 4: 事件流状态（从 auditLogs + executionSummaries 推断）
      eventStreamStatus: run.status === 'waiting' ? 'waiting_approval' : (run.status === 'running' ? 'streaming' : (run.status === 'completed' ? 'completed' : run.status)),
      steps: steps.map((s: any) => ({
        nodeId: s.nodeId,
        nodeType: s.nodeType,
        status: s.status,
        outputData: s.outputData,
        errorMessage: s.errorMessage
      })),
      errorMessage: run.errorMessage || run.error || null,
      completedAt: run.completedAt || run.finishedAt || null,
      // 审计日志（标注数据源，不再伪装为 executionEvent）
      auditLogs: logs.map((log: any) => ({
        auditId: log.id,
        actor: log.actor,
        action: log.action,
        targetType: log.targetType,
        targetId: log.targetId,
        detail: log.detail,
        riskLevel: log.riskLevel,
        automationLevel: log.automationLevel,
        status: log.status,
        triggeredBy: log.triggeredBy,
        timestamp: log.createdAt.toISOString(),
        contextSnapshot: log.contextSnapshot,
      })),
      // 动作回执（真实 ActionReceipt 数据）
      actionReceipts: receipts.map((r: any) => ({
        receiptId: r.receiptId,
        receiptHash: r.receiptHash,
        taskId: r.taskId,
        connectorId: r.connectorId,
        outcome: r.outcome,
        executedAt: r.executedAt.toISOString(),
        errorCode: r.errorCode,
        failureReason: r.failureReason,
        retryable: r.retryable,
        durationMs: r.durationMs,
        version: r.version,
      })),
      // 治理数据（ExecutionSummary 表）
      executionSummaries: summaries.map((s: any) => ({
        summaryId: s.summaryId,
        taskId: s.taskId,
        finalStatus: s.finalStatus,
        eventCount: s.eventCount,
        createdAt: s.createdAt.toISOString(),
      })),
      // 记忆体关联
      memories: memories.map((m: any) => ({
        id: m.id,
        type: m.type,
        summary: m.summary,
        source: m.source,
        createdAt: m.createdAt.toISOString(),
      })),
    })
  } catch (err: any) {
    // P2-3.2 修复(2026-07-17): message.workflowRunId 回查时经常无对应行
    //   (dispatch 端不创建 WorkflowRun, 仅关联上游父工作流)。
    //   旧逻辑: 直接 catch → apiError JSON 404, dev 模式 Turbopack 还可能误返 HTML 500。
    //   新逻辑: WorkflowRunNotFoundError → success=true, status='not_found', items=[]
    //   让前端按「暂无任务」占位, 不显示红色错误。
    if (err instanceof WorkflowRunNotFoundError) {
      return ApiResponse.ok({
        status: 'not_found',
        progress: 0,
        steps: [],
        plan: null,
        deliveryRecord: null,
        rollback: null,
        evidence: null,
        errorMessage: null,
        completedAt: null,
        auditLogs: [],
        actionReceipts: [],
        executionSummaries: [],
        memories: [],
        auditTraceId: null,
        leaseStatus: null,
        runtimeHealth: null,
        currentNodeId: null,
        checkpointId: null,
        taskProjectId: null,
        approvalStatus: null,
        riskLevel: null,
        automationLevel: null,
        eventStreamStatus: 'not_found',
        policySnapshotVersion: null,
      })
    }
    return ApiResponse.apiError(err.message, 404, 'NOT_FOUND')
  }
}, 'MEMBER')
