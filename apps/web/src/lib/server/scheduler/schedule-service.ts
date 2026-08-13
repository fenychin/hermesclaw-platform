import { prisma } from "@/lib/prisma"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { WorkflowSchedulerService } from "@/lib/server/workflow/scheduler"
import { executeWorkflowRun } from "@/lib/server/workflow/runtime-engine"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { checkConfirmValue } from "@/lib/server/guardrail"
import {
  getRunnableScheduleTemplate,
  validateTemplateInputs,
} from "@/lib/server/scheduler/schedule-template-catalog"
import {
  CreateUserScheduleRequest,
  UpdateUserScheduleRequest,
  type UserSchedule,
  type ScheduleExecution,
} from "@hermesclaw/event-contracts"
import { parseCronSchedule } from "@/lib/server/scheduler/cron-utils"

const MAX_CONSECUTIVE_FAILURES = 3

export interface ScheduleCreateInput {
  workspaceId: string
  actor: string
  request: CreateUserScheduleRequest
}

export interface ScheduleUpdateInput {
  workspaceId: string
  actor: string
  scheduleId: string
  request: UpdateUserScheduleRequest
}

export interface ScheduleTriggerInput {
  workspaceId: string
  actor: string
  scheduleId: string
  triggerType: "cron" | "manual"
}

function toIsoString(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

function toScheduleDto(record: {
  id: string
  workspaceId: string
  name: string
  description: string | null
  cronExpression: string
  timezone: string
  packId: string | null
  packVersion: string | null
  workflowId: string | null
  templateId: string | null
  inputContext: unknown
  schedulerOwner: string
  openclawJobId: string | null
  enabled: boolean
  lastRunAt: Date | null
  nextRunAt: Date | null
  consecutiveFailures: number
  lastError: string | null
  createdAt: Date
  updatedAt: Date
}): UserSchedule {
  return {
    version: "1.0.0",
    id: record.id,
    workspaceId: record.workspaceId,
    name: record.name,
    description: record.description,
    cronExpression: record.cronExpression,
    timezone: record.timezone,
    packId: record.packId,
    packVersion: record.packVersion,
    workflowId: record.workflowId,
    templateId: record.templateId,
    inputContext: (record.inputContext as Record<string, unknown>) ?? {},
    schedulerOwner: record.schedulerOwner as UserSchedule["schedulerOwner"],
    openclawJobId: record.openclawJobId,
    enabled: record.enabled,
    lastRunAt: toIsoString(record.lastRunAt),
    nextRunAt: toIsoString(record.nextRunAt),
    consecutiveFailures: record.consecutiveFailures,
    lastError: record.lastError,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
}

function toExecutionDto(record: {
  id: string
  scheduleId: string
  workspaceId: string
  scheduledFor: Date
  status: string
  triggerType: string
  workflowRunId: string | null
  errorMessage: string | null
  output: unknown
  triggeredAt: Date
  finishedAt: Date | null
}): ScheduleExecution {
  return {
    version: "1.0.0",
    id: record.id,
    scheduleId: record.scheduleId,
    workspaceId: record.workspaceId,
    scheduledFor: record.scheduledFor.toISOString(),
    status: record.status as ScheduleExecution["status"],
    triggerType: record.triggerType as ScheduleExecution["triggerType"],
    workflowRunId: record.workflowRunId,
    errorMessage: record.errorMessage,
    output: record.output,
    triggeredAt: record.triggeredAt.toISOString(),
    finishedAt: toIsoString(record.finishedAt),
  }
}

export class ScheduleValidationError extends Error {
  constructor(message: string, public readonly statusCode = 400) {
    super(message)
    this.name = "ScheduleValidationError"
  }
}

export async function createSchedule({ workspaceId, actor, request }: ScheduleCreateInput): Promise<UserSchedule> {
  const template = await getRunnableScheduleTemplate(workspaceId, request.templateId)
  if (!template) {
    throw new ScheduleValidationError(`模板「${request.templateId}」在当前工作空间不可用`, 400)
  }

  const missing = validateTemplateInputs(template, request.inputContext)
  if (missing.length > 0) {
    throw new ScheduleValidationError(
      `模板「${template.title}」缺少必填输入：${missing.join("、")}`,
      400,
    )
  }

  const nextRunAt = parseCronSchedule({
    cronExpression: request.cronExpression,
    timezone: request.timezone,
  })

  const [packId, workflowPackName] = template.id.split(":")
  const created = await prisma.userSchedule.create({
    data: {
      workspaceId,
      name: request.name.trim(),
      description: request.description?.trim() || null,
      cronExpression: request.cronExpression,
      timezone: request.timezone,
      templateId: template.id,
      packId,
      packVersion: template.packVersion,
      workflowId: template.workflowId,
      inputContext: request.inputContext as object,
      schedulerOwner: request.schedulerOwner,
      enabled: false,
      nextRunAt,
    },
  })

  await writeAuditLog({
    actor,
    action: "schedule.created",
    targetType: "userSchedule",
    targetId: created.id,
    detail: `创建定时任务「${created.name}」，模板：${workflowPackName ?? template.id}，cron: ${created.cronExpression} (${created.timezone})，owner: ${created.schedulerOwner}（待确认启用）`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: {
      templateId: template.id,
      packId,
      packVersion: template.packVersion,
      workflowId: template.workflowId,
      nextRunAt: nextRunAt.toISOString(),
      schedulerOwner: created.schedulerOwner,
    },
  })

  return toScheduleDto(created)
}

export async function updateSchedule({ workspaceId, actor, scheduleId, request }: ScheduleUpdateInput): Promise<UserSchedule> {
  const existing = await prisma.userSchedule.findUnique({
    where: { id: scheduleId },
    select: { id: true, workspaceId: true, name: true, cronExpression: true, timezone: true, enabled: true, inputContext: true, templateId: true },
  })
  if (!existing || existing.workspaceId !== workspaceId) {
    throw new ScheduleValidationError("定时任务不存在", 404)
  }

  const updateData: Record<string, unknown> = {}
  if (typeof request.name === "string") updateData.name = request.name.trim()
  if (request.description !== undefined) updateData.description = request.description?.trim() || null
  if (typeof request.cronExpression === "string") updateData.cronExpression = request.cronExpression
  if (typeof request.timezone === "string") updateData.timezone = request.timezone
  if (request.inputContext) {
    updateData.inputContext = request.inputContext
  }
  if (typeof request.enabled === "boolean") {
    updateData.enabled = request.enabled
    if (!request.enabled) updateData.consecutiveFailures = 0
  }
  if (typeof request.cronExpression === "string" || typeof request.timezone === "string") {
    updateData.nextRunAt = parseCronSchedule({
      cronExpression: (updateData.cronExpression as string) ?? existing.cronExpression,
      timezone: (updateData.timezone as string) ?? existing.timezone,
    })
  }

  const updated = await prisma.userSchedule.update({ where: { id: scheduleId }, data: updateData })

  const action =
    typeof request.enabled === "boolean"
      ? request.enabled
        ? "schedule.enabled"
        : "schedule.disabled"
      : "schedule.updated"
  await writeAuditLog({
    actor,
    action,
    targetType: "userSchedule",
    targetId: scheduleId,
    detail: `${action === "schedule.updated" ? "更新" : request.enabled ? "启用" : "停用"}定时任务「${existing.name}」`,
    riskLevel: request.enabled === false ? "medium" : "low",
    workspaceId,
    contextSnapshot: {
      previous: { name: existing.name, cron: existing.cronExpression, tz: existing.timezone, enabled: existing.enabled },
      current: { name: updated.name, cron: updated.cronExpression, tz: updated.timezone, enabled: updated.enabled },
    },
  })

  return toScheduleDto(updated)
}

export async function deleteSchedule({ workspaceId, actor, scheduleId }: { workspaceId: string; actor: string; scheduleId: string }): Promise<void> {
  const existing = await prisma.userSchedule.findUnique({
    where: { id: scheduleId },
    select: { id: true, workspaceId: true, name: true, openclawJobId: true, schedulerOwner: true },
  })
  if (!existing || existing.workspaceId !== workspaceId) {
    throw new ScheduleValidationError("定时任务不存在", 404)
  }

  if (existing.openclawJobId && existing.schedulerOwner === "openclaw") {
    try {
      const { deleteScheduleViaOpenClaw } = await import("@/lib/server/adapters/openclaw/cron-adapter")
      await deleteScheduleViaOpenClaw(scheduleId, workspaceId)
    } catch (err) {
      logger.warn("[ScheduleService] OpenClaw cron 删除失败，但继续本地删除", {
        scheduleId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  await writeAuditLog({
    actor,
    action: "schedule.deleted",
    targetType: "userSchedule",
    targetId: scheduleId,
    detail: `删除定时任务「${existing.name}」`,
    riskLevel: "high",
    workspaceId,
    contextSnapshot: { name: existing.name, schedulerOwner: existing.schedulerOwner, openclawJobId: existing.openclawJobId },
  })

  await prisma.userSchedule.delete({ where: { id: scheduleId } })
}

export interface ScheduleTriggerResult {
  executionId: string
  status: ScheduleExecution["status"]
  workflowRunId: string | null
  output: unknown
}

export async function triggerSchedule({ workspaceId, actor, scheduleId, triggerType }: ScheduleTriggerInput): Promise<ScheduleTriggerResult> {
  const guard = await checkConfirmValue(true, "执行定时任务需二次确认")
  if (!guard.ok) {
    throw new ScheduleValidationError("需先二次确认", 400)
  }

  const schedule = await prisma.userSchedule.findUnique({
    where: { id: scheduleId },
    select: {
      id: true,
      workspaceId: true,
      name: true,
      enabled: true,
      workflowId: true,
      inputContext: true,
      templateId: true,
      packId: true,
      consecutiveFailures: true,
      cronExpression: true,
      timezone: true,
      description: true,
      lastRunAt: true,
      nextRunAt: true,
      schedulerOwner: true,
      openclawJobId: true,
      packVersion: true,
      createdAt: true,
      updatedAt: true,
      lastError: true,
    },
  })
  if (!schedule || schedule.workspaceId !== workspaceId) {
    throw new ScheduleValidationError("定时任务不存在", 404)
  }
  if (!schedule.workflowId) {
    throw new ScheduleValidationError("定时任务尚未关联可执行的工作流", 400)
  }
  if (!schedule.enabled && triggerType === "cron") {
    throw new ScheduleValidationError("已停用的定时任务不会触发", 400)
  }

  const template = await getRunnableScheduleTemplate(workspaceId, schedule.templateId ?? "")
  if (!template) {
    throw new ScheduleValidationError("定时任务关联的模板已失效，请重新选择", 400)
  }

  const automationGate = await checkAutomationGate({
    automationLevel: template.requiredAutomationLevel,
    riskLevel: template.riskLevel,
    confirmed: true,
    actionName: `执行定时任务：${schedule.name}`,
  })
  if (!automationGate.ok) return automationGate.response as unknown as ScheduleTriggerResult

  const scheduledFor = schedule.nextRunAt ?? new Date()
  const claimedExecution = await prisma.scheduleExecution.create({
    data: {
      scheduleId: schedule.id,
      workspaceId,
      scheduledFor,
      status: "running",
      triggerType,
    },
  })

  await prisma.userSchedule.update({
    where: { id: schedule.id },
    data: { lastRunAt: new Date() },
  })

  await writeAuditLog({
    actor,
    action: "schedule.execution.started",
    targetType: "userSchedule",
    targetId: schedule.id,
    detail: `定时任务「${schedule.name}」开始执行（triggerType=${triggerType}）`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: {
      executionId: claimedExecution.id,
      triggerType,
      scheduledFor: scheduledFor.toISOString(),
    },
  })

  try {
    const scheduleResult = await WorkflowSchedulerService.runWorkflow({
      workflowId: schedule.workflowId,
      workspaceId,
      inputs: (schedule.inputContext as Record<string, unknown>) ?? {},
      triggerType: triggerType === "cron" ? "scheduled" : "manual",
      triggeredBy: `schedule:${schedule.id}`,
    })

    const completedExecution = await prisma.scheduleExecution.update({
      where: { id: claimedExecution.id },
      data: {
        status: "running",
        workflowRunId: scheduleResult.runId,
      },
    })

    if (scheduleResult.runId) {
      executeWorkflowRun(scheduleResult.runId, workspaceId).catch(async (err) => {
        logger.error("[ScheduleService] 工作流执行异常", {
          scheduleId: schedule.id,
          workflowRunId: scheduleResult.runId,
          error: err instanceof Error ? err.message : String(err),
        })
        await prisma.scheduleExecution.update({
          where: { id: claimedExecution.id },
          data: {
            status: "failed",
            finishedAt: new Date(),
            errorMessage: err instanceof Error ? err.message : String(err),
          },
        })
        await incrementFailureAndMaybeDisable(schedule.id, workspaceId, err instanceof Error ? err.message : String(err))
      })
    }

    return {
      executionId: completedExecution.id,
      status: completedExecution.status as ScheduleExecution["status"],
      workflowRunId: completedExecution.workflowRunId,
      output: null,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await prisma.scheduleExecution.update({
      where: { id: claimedExecution.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        errorMessage: message,
      },
    })
    await incrementFailureAndMaybeDisable(schedule.id, workspaceId, message)
    throw err
  }
}

async function incrementFailureAndMaybeDisable(scheduleId: string, workspaceId: string, errorMessage: string): Promise<void> {
  const result = await prisma.userSchedule.update({
    where: { id: scheduleId },
    data: {
      consecutiveFailures: { increment: 1 },
      lastError: errorMessage.slice(0, 500),
    },
    select: { consecutiveFailures: true, name: true, enabled: true },
  })

  if (result.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && result.enabled) {
    await prisma.userSchedule.update({
      where: { id: scheduleId },
      data: { enabled: false, consecutiveFailures: 0 },
    })
    await writeAuditLog({
      actor: "system",
      action: "schedule.auto-disabled",
      targetType: "userSchedule",
      targetId: scheduleId,
      detail: `定时任务「${result.name}」连续失败 ${MAX_CONSECUTIVE_FAILURES} 次，已自动停用`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: { lastError: errorMessage.slice(0, 200) },
    })
  }
}

export interface ClaimedTick {
  scheduleId: string
  scheduledFor: Date
  executionId: string
}

export async function claimDueSchedules(now = new Date(), limit = 25): Promise<ClaimedTick[]> {
  const candidates = await prisma.userSchedule.findMany({
    where: {
      schedulerOwner: "local",
      enabled: true,
      workflowId: { not: null },
      nextRunAt: { lte: now },
    },
    orderBy: { nextRunAt: "asc" },
    take: limit,
    select: {
      id: true,
      workspaceId: true,
      cronExpression: true,
      timezone: true,
      inputContext: true,
      nextRunAt: true,
    },
  })

  const claimed: ClaimedTick[] = []
  for (const candidate of candidates) {
    if (!candidate.nextRunAt) continue
    try {
      const execution = await prisma.scheduleExecution.create({
        data: {
          scheduleId: candidate.id,
          workspaceId: candidate.workspaceId,
          scheduledFor: candidate.nextRunAt,
          status: "running",
          triggerType: "cron",
        },
      })
      const nextRunAt = parseCronSchedule(
        { cronExpression: candidate.cronExpression, timezone: candidate.timezone },
        new Date(candidate.nextRunAt.getTime() + 60_000),
      )
      await prisma.userSchedule.update({
        where: { id: candidate.id },
        data: { nextRunAt },
      })
      claimed.push({
        scheduleId: candidate.id,
        scheduledFor: candidate.nextRunAt,
        executionId: execution.id,
      })
    } catch (err) {
      logger.warn("[claimDueSchedules] 抢占失败", {
        scheduleId: candidate.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return claimed
}

export async function finalizeExecution(executionId: string, result: {
  status: ScheduleExecution["status"]
  workflowRunId?: string | null
  errorMessage?: string | null
  output?: unknown
}): Promise<void> {
  await prisma.scheduleExecution.update({
    where: { id: executionId },
    data: {
      status: result.status,
      finishedAt: new Date(),
      ...(result.workflowRunId !== undefined ? { workflowRunId: result.workflowRunId } : {}),
      ...(result.errorMessage ? { errorMessage: result.errorMessage.slice(0, 500) } : {}),
      ...(result.output ? { output: result.output as object } : {}),
    },
  })
}

export { toScheduleDto, toExecutionDto }