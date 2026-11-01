import { ApiResponse } from '@/lib/server/api-response'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/server/audit'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { MAX_WORKFLOW_RUN_DURATION_MS, DEFAULT_STEP_TIMEOUT_MS, RUN_HEARTBEAT_STALE_MS } from '@/lib/server/workflow/runtime-engine'
import { sweepTimedOutOrchestrationSessions } from '@/lib/server/orchestrator'
import { logger } from '@/lib/logger'
import { NextResponse } from 'next/server'
import { verifyCronSecret } from '@/lib/server/cron-auth'

// P1 修复（2026-10-31）：并发锁防止 cron 重叠执行（对齐 intel-heartbeat 范式）。
// busybox crond 每分钟起新实例，不等待上一轮完成；锁只防同进程重复扫描，
// 跨进程正确性由下方条件化回写（CAS）保证。
let sweepInFlight = false

export async function GET(req: Request) {
  // P0 修复：并发锁防止 cron 重叠执行
  if (sweepInFlight) {
    logger.warn('[workflow-timeout] 上一轮巡检尚未完成，跳过本次')
    return ApiResponse.ok({ skipped: true, reason: 'previous sweep still in flight' })
  }
  sweepInFlight = true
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
      // 条件化回写（P1 修复 2026-10-31）：status:'running' 谓词防 TOCTOU ——
      // 扫描后自然完成的 run 不得被翻成 failed（任务真相源保护，与引擎侧
      // WorkflowRunAlreadyCompletedError 自终止闭环互补）。
      let runClaimed = 0
      await prisma.$transaction(async (tx) => {
        runClaimed = (
          await tx.workflowRun.updateMany({
            where: { runId: run.runId, status: 'running' },
            data: { status: 'failed', errorMessage: 'WorkflowRun timed out', completedAt: new Date(), finishedAt: new Date() }
          })
        ).count
        if (runClaimed === 0) return
        await tx.stepRun.updateMany({
          where: { runId: run.runId, status: { in: ['pending', 'running', 'waiting'] } },
          data: { status: 'failed', errorCode: 'TIMEOUT', errorMessage: 'Timed out', completedAt: new Date() }
        })
      })
      if (runClaimed === 0) {
        logger.info(`[workflow-timeout] run ${run.runId} 已在扫描后自然完成，跳过判死`)
        continue
      }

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
      // 条件化回写（P1 修复 2026-10-31）：仅当 step 仍处 running 才判死；
      // 所属 run 仅在仍 running 时联动失败（已完成的 run 不得被翻成 failed）
      let stepClaimed = 0
      await prisma.$transaction(async (tx) => {
        stepClaimed = (
          await tx.stepRun.updateMany({
            where: { stepId: step.stepId, status: 'running' },
            data: { status: 'failed', errorCode: 'STEP_TIMEOUT', errorMessage: 'Step timed out', completedAt: new Date() }
          })
        ).count
        if (stepClaimed === 0) return
        await tx.workflowRun.updateMany({
          where: { runId: step.runId, status: 'running' },
          data: { status: 'failed', errorMessage: `WorkflowRun failed due to step ${step.nodeId} timeout`, completedAt: new Date(), finishedAt: new Date() }
        })
      })
      if (stepClaimed === 0) {
        logger.info(`[workflow-timeout] step ${step.stepId} 已在扫描后自然完成，跳过判死`)
        continue
      }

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

    // §3.5：OrchestrationSession 超时巡检（runOrchestration 已移除应用内 Promise.race，
    // 会话级超时统一由本补偿器驱动；waiting-human 合法暂停态由 sweep 内部排除）
    let sessionsSwept = 0
    try {
      const sessionSweep = await sweepTimedOutOrchestrationSessions()
      sessionsSwept = sessionSweep.swept
    } catch (sessionSweepErr) {
      // 会话巡检失败不阻断 run/step 巡检结果
      logger.warn('[workflow-timeout] OrchestrationSession 巡检失败', {
        error: sessionSweepErr instanceof Error ? sessionSweepErr.message : String(sessionSweepErr),
      })
    }

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    void writeAuditLog({
      actor: 'system',
      action: 'maintenance.workflow-timeout.completed',
      targetType: 'cron',
      targetId: 'workflow-timeout',
      detail: `Timeout sweep done. Runs: ${timedOutCount}, Steps: ${timedOutSteps.length}, Sessions: ${sessionsSwept}`,
      riskLevel: 'low',
      workspaceId: SYSTEM_WORKSPACE_ID
    })

    return ApiResponse.ok({ timedOutCount, timedOutStepsCount: timedOutSteps.length, sessionsSweptCount: sessionsSwept })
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
  } finally {
    sweepInFlight = false
  }
}
