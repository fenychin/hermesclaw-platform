/**
 * 用户级定时任务调度执行器（v3.43.00-dev 真实闭环重构）
 *
 * 三域归属：OpenClaw Execution Runtime
 *
 * 调用入口：
 *   - 系统级 Cron：/api/cron/user-cron-tick（每分钟由 Vercel / 阿里云 Cron 触发）
 *   - 手动触发：/api/schedules/[id]/trigger（统一走 schedule-service.triggerSchedule）
 *
 * 执行流程（每 tick）：
 *   1. claimDueSchedules：原子抢占 due schedule，写 ScheduleExecution + 推进 nextRunAt
 *   2. 对每条 claim 调 triggerSchedule 内的执行路径（WorkflowSchedulerService.runWorkflow + executeWorkflowRun）
 *   3. 终态回写到 ScheduleExecution + UserSchedule.lastRunAt/consecutiveFailures/lastError
 *   4. 连续失败 ≥3 → 自动停用 schedule 并写高风险 AuditLog
 *
 * 安全约束：
 *   - 单 tick 抢占上限 MAX_TASKS_PER_TICK=25，避免 cron 端点自身超时
 *   - Cron 表达式解析失败 → 跳过（schedule 已配置无效表达式的，由 schedule-service.update 时校验）
 *   - 失败按 schedule 维度累加，避免一条坏 schedule 拖垮整个 tick
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { WorkflowSchedulerService } from "@/lib/server/workflow/scheduler"
import { executeWorkflowRun } from "@/lib/server/workflow/runtime-engine"
import { parseCronSchedule } from "@/lib/server/scheduler/cron-utils"

const MAX_TASKS_PER_TICK = 25
const MAX_CONSECUTIVE_FAILURES = 3

export interface TickResult {
  scanned: number
  triggered: number
  succeeded: number
  failed: number
  skipped: number
}

/**
 * 执行一次 cron tick —— 由 /api/cron/user-cron-tick 调用
 *
 * 流程：
 *   1. 抢占 due schedule（原子写 ScheduleExecution + 推进 nextRunAt）
 *   2. 对每条 claim 异步执行真实工作流
 *   3. 终态回写
 */
export async function tickUserCronSchedules(now: Date = new Date()): Promise<TickResult> {
  const result: TickResult = {
    scanned: 0,
    triggered: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
  }

  try {
    const dueTasks = await prisma.userSchedule.findMany({
      where: {
        schedulerOwner: "local",
        enabled: true,
        workflowId: { not: null },
        nextRunAt: { lte: now },
      },
      orderBy: { nextRunAt: "asc" },
      take: MAX_TASKS_PER_TICK,
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        cronExpression: true,
        timezone: true,
        workflowId: true,
        inputContext: true,
        nextRunAt: true,
        templateId: true,
        packId: true,
      },
    })

    result.scanned = dueTasks.length

    for (const task of dueTasks) {
      if (!task.workflowId || !task.nextRunAt) continue
      let executionId: string
      try {
        executionId = await claimExecution(task, now)
      } catch (err) {
        logger.warn("[user-cron-runner] 抢占 schedule 失败，跳过本轮", {
          scheduleId: task.id,
          error: err instanceof Error ? err.message : String(err),
        })
        result.skipped++
        continue
      }

      result.triggered++
      void runAndFinalize({
        scheduleId: task.id,
        workspaceId: task.workspaceId,
        scheduleName: task.name,
        cronExpression: task.cronExpression,
        timezone: task.timezone,
        workflowId: task.workflowId,
        inputContext: (task.inputContext as Record<string, unknown>) ?? {},
        executionId,
        scheduledFor: task.nextRunAt,
      })
        .then((outcome) => {
          if (outcome === "completed") result.succeeded++
          else result.failed++
        })
        .catch(() => {
          result.failed++
        })
    }
  } catch (err) {
    logger.error("[user-cron-runner] tick 整体失败", {
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return result
}

async function claimExecution(
  task: {
    id: string
    workspaceId: string
    nextRunAt: Date | null
    cronExpression: string
    timezone: string
  },
  now: Date,
): Promise<string> {
  const scheduledFor = task.nextRunAt ?? now
  return prisma.$transaction(async (tx) => {
    const execution = await tx.scheduleExecution.create({
      data: {
        scheduleId: task.id,
        workspaceId: task.workspaceId,
        scheduledFor,
        status: "running",
        triggerType: "cron",
      },
    })

    const nextRunAt = (() => {
      try {
        return parseCronSchedule(
          { cronExpression: task.cronExpression, timezone: task.timezone },
          new Date(scheduledFor.getTime() + 60_000),
        )
      } catch {
        return new Date(now.getTime() + 60 * 60 * 1000)
      }
    })()

    await tx.userSchedule.update({
      where: { id: task.id },
      data: { nextRunAt, lastRunAt: now },
    })

    return execution.id
  })
}

async function runAndFinalize(input: {
  scheduleId: string
  workspaceId: string
  scheduleName: string
  cronExpression: string
  timezone: string
  workflowId: string
  inputContext: Record<string, unknown>
  executionId: string
  scheduledFor: Date
}): Promise<"completed" | "failed"> {
  const { scheduleId, workspaceId, scheduleName, cronExpression, timezone, workflowId, inputContext, executionId, scheduledFor } = input

  await writeAuditLog({
    actor: "system",
    action: "schedule.execution.started",
    targetType: "userSchedule",
    targetId: scheduleId,
    detail: `定时任务「${scheduleName}」开始执行（cron）`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { executionId, triggerType: "cron" },
  })

  // 高风险 / L3+ 模板已在 schedule-service.createSchedule 阶段被 listRunnableScheduleTemplates 过滤掉
  // （要求 automationLevel=L1|L2、riskLevel=low|medium、requiredSkills 已注册、Workflow 已 active）
  // 因此本路径只可能执行通过校验的真正可执行模板。

  try {
    const scheduleResult = await WorkflowSchedulerService.runWorkflow({
      workflowId,
      workspaceId,
      inputs: inputContext,
      triggerType: "scheduled",
      triggeredBy: `schedule:${scheduleId}`,
    })

    await prisma.scheduleExecution.update({
      where: { id: executionId },
      data: { workflowRunId: scheduleResult.runId },
    })

    if (scheduleResult.runId) {
      try {
        await executeWorkflowRun(scheduleResult.runId, workspaceId)
      } catch (runErr) {
        const message = runErr instanceof Error ? runErr.message : String(runErr)
        logger.error("[user-cron-runner] 工作流执行异常", {
          scheduleId,
          workflowRunId: scheduleResult.runId,
          error: message,
        })
        await prisma.scheduleExecution.update({
          where: { id: executionId },
          data: {
            status: "failed",
            finishedAt: new Date(),
            errorMessage: message,
          },
        })
        await incrementFailureAndMaybeDisable(scheduleId, workspaceId, scheduleName, message)
        return "failed"
      }
    }

    await prisma.scheduleExecution.update({
      where: { id: executionId },
      data: {
        status: "completed",
        finishedAt: new Date(),
      },
    })

    await writeAuditLog({
      actor: "system",
      action: "schedule.execution.completed",
      targetType: "userSchedule",
      targetId: scheduleId,
      detail: `定时任务「${scheduleName}」执行完成${scheduleResult.runId ? `（WorkflowRun: ${scheduleResult.runId}）` : ""}`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: { executionId, triggerType: "cron" },
      ...(scheduleResult.runId ? { workflowRunId: scheduleResult.runId } : {}),
    })

    return "completed"
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await prisma.scheduleExecution.update({
      where: { id: executionId },
      data: {
        status: "failed",
        finishedAt: new Date(),
        errorMessage: message,
      },
    })
    await incrementFailureAndMaybeDisable(scheduleId, workspaceId, scheduleName, message)
    return "failed"
  }
}

async function incrementFailureAndMaybeDisable(
  scheduleId: string,
  workspaceId: string,
  scheduleName: string,
  errorMessage: string,
): Promise<void> {
  const updated = await prisma.userSchedule.update({
    where: { id: scheduleId },
    data: {
      consecutiveFailures: { increment: 1 },
      lastError: errorMessage.slice(0, 500),
    },
    select: { consecutiveFailures: true, enabled: true, name: true },
  })

  if (updated.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && updated.enabled) {
    await prisma.userSchedule.update({
      where: { id: scheduleId },
      data: { enabled: false, consecutiveFailures: 0 },
    })
    await writeAuditLog({
      actor: "system",
      action: "schedule.auto-disabled",
      targetType: "userSchedule",
      targetId: scheduleId,
      detail: `定时任务「${scheduleName}」连续失败 ${MAX_CONSECUTIVE_FAILURES} 次，已自动停用`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: { lastError: errorMessage.slice(0, 200) },
    })
  }
}