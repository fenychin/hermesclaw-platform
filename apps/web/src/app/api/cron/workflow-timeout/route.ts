import { ApiResponse } from '@/lib/server/api-response'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { MAX_WORKFLOW_RUN_DURATION_MS, DEFAULT_STEP_TIMEOUT_MS, RUN_HEARTBEAT_STALE_MS } from '@/lib/server/workflow/runtime-engine'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { verifyCronSecret } from '@/lib/server/cron-auth'

export async function GET(req: Request) {
  try {
    // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
    const authError = verifyCronSecret(req)
    if (authError) return authError

    // 1. 扫描整体超时的 WorkflowRun
    // T-C2 修复（心跳判死）：判死条件从「仅凭 startedAt 超时」改为
    //   a) 心跳停更：lastHeartbeatAt 超过 RUN_HEARTBEAT_STALE_MS 未续期
    //      （历史数据无心跳值时回退比较 startedAt）
    //   b) 绝对时长上限：startedAt 超过 MAX_WORKFLOW_RUN_DURATION_MS（即使心跳仍在）
    // 仅凭 startedAt 判死会击落仍存活的 run（空中击落竞态），且执行体可能把
    // 判死结果覆盖回 completed；心跳 + 引擎侧自检 + 条件化回写三重闭环解决。
    const heartbeatCutoff = new Date(Date.now() - RUN_HEARTBEAT_STALE_MS)
    const durationCutoff = new Date(Date.now() - MAX_WORKFLOW_RUN_DURATION_MS)
    const runningTimedOut = await prisma.workflowRun.findMany({
      where: {
        status: 'running',
        OR: [
          { lastHeartbeatAt: { lt: heartbeatCutoff } },
          { lastHeartbeatAt: null, startedAt: { lt: heartbeatCutoff } },
          { startedAt: { lt: durationCutoff } },
        ],
      }
    })
    let timedOutCount = 0
    for (const run of runningTimedOut) {
      await prisma.$transaction(async (tx) => {
        await tx.workflowRun.update({
          where: { runId: run.runId },
          data: { status: 'failed', errorMessage: 'WorkflowRun timed out', completedAt: new Date(), finishedAt: new Date() }
        })
        await tx.stepRun.updateMany({
          where: { runId: run.runId, status: { in: ['pending', 'running', 'waiting'] } },
          data: { status: 'failed', errorCode: 'TIMEOUT', errorMessage: 'Timed out', completedAt: new Date() }
        })
      })

      // 对齐顶层关联约定：传入 workflowRunId
      void writeAuditLog({
        actor: 'system',
        action: 'workflow.run.timeout',
        targetType: 'workflow',
        targetId: run.workflowId,
        detail: `WorkflowRun ${run.runId} timed out`,
        riskLevel: 'medium',
        workspaceId: run.workspaceId,
        workflowRunId: run.runId
      })
      timedOutCount++
    }

    // 2. 扫描单步超时的 StepRun (60 秒)
    const staleStepCutoff = new Date(Date.now() - DEFAULT_STEP_TIMEOUT_MS)
    const timedOutSteps = await prisma.stepRun.findMany({
      where: { status: 'running', startedAt: { lt: staleStepCutoff } }
    })
    for (const step of timedOutSteps) {
      await prisma.$transaction(async (tx) => {
        // 更新步骤为超时失败
        await tx.stepRun.update({
          where: { stepId: step.stepId },
          data: { status: 'failed', errorCode: 'STEP_TIMEOUT', errorMessage: 'Step timed out', completedAt: new Date() }
        })
        // 同步更新所属工作流为失败
        await tx.workflowRun.update({
          where: { runId: step.runId },
          data: { status: 'failed', errorMessage: `WorkflowRun failed due to step ${step.nodeId} timeout`, completedAt: new Date(), finishedAt: new Date() }
        })
      })

      // 对齐顶层关联约定：传入 workflowRunId
      void writeAuditLog({
        actor: 'system',
        action: 'workflow.step.timeout',
        targetType: 'workflow',
        targetId: step.nodeId,
        detail: `Step ${step.stepId} timed out`,
        riskLevel: 'high',
        workspaceId: step.workspaceId,
        workflowRunId: step.runId
      })
      void writeAuditLog({
        actor: 'system',
        action: 'workflow.run.timeout',
        targetType: 'workflow',
        targetId: step.runId,
        detail: `WorkflowRun ${step.runId} failed due to step ${step.nodeId} timeout`,
        riskLevel: 'high',
        workspaceId: step.workspaceId,
        workflowRunId: step.runId
      })
    }

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.workflow-timeout.completed',
      targetType: 'cron',
      targetId: 'workflow-timeout',
      detail: `Timeout sweep done. Runs: ${timedOutCount}, Steps: ${timedOutSteps.length}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return ApiResponse.ok({ timedOutCount, timedOutStepsCount: timedOutSteps.length })
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined
    logger.error('CRON workflow-timeout: failed', { error: message })
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.workflow-timeout.failed',
      targetType: 'cron',
      targetId: 'workflow-timeout',
      detail: `Timeout sweep failed: ${message || 'Unknown error'}`,
      riskLevel: 'medium',
      workspaceId: SYSTEM_WORKSPACE_ID
    })
    return NextResponse.json({
      success: false,
      error: { code: 'CRON_TIMEOUT_FAILED', message: message || 'Cron execution failed' }
    }, { status: 200 })
  }
}
