import { z } from "zod"

export const USER_SCHEDULE_VERSION = "1.0.0" as const

const FIVE_FIELD_CRON_PATTERN = /^(\S+\s+){4}\S+$/

function isValidCronField(field: string, min: number, max: number): boolean {
  return field.split(",").every((segment) => {
    const [range, stepValue] = segment.split("/")
    if (stepValue !== undefined) {
      const step = Number(stepValue)
      if (!Number.isInteger(step) || step <= 0) return false
    }

    if (range === "*") return true
    const [startValue, endValue] = range.split("-")
    const start = Number(startValue)
    if (!Number.isInteger(start) || start < min || start > max) return false
    if (endValue === undefined) return true

    const end = Number(endValue)
    return Number.isInteger(end) && end >= start && end <= max
  })
}

function isValidFiveFieldCron(value: string): boolean {
  if (!FIVE_FIELD_CRON_PATTERN.test(value)) return false
  const [minute, hour, dayOfMonth, month, dayOfWeek] = value.split(/\s+/)
  return (
    isValidCronField(minute, 0, 59) &&
    isValidCronField(hour, 0, 23) &&
    isValidCronField(dayOfMonth, 1, 31) &&
    isValidCronField(month, 1, 12) &&
    isValidCronField(dayOfWeek, 0, 7)
  )
}

export const CronExpressionSchema = z
  .string()
  .trim()
  .refine(isValidFiveFieldCron, "必须使用有效的 5 段 Cron 表达式")

export const ScheduleTimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .refine((timezone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format()
      return true
    } catch {
      return false
    }
  }, "必须使用有效的 IANA 时区")

export const ScheduleOwnerSchema = z.enum(["local", "openclaw"])
export const ScheduleExecutionStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "skipped",
  "cancelled",
])
export const ScheduleTriggerTypeSchema = z.enum(["cron", "manual"])

export const ScheduleTemplateInputSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(["text", "textarea", "select", "number", "boolean"]),
  required: z.boolean(),
  placeholder: z.string().optional(),
  options: z.array(z.object({
    label: z.string().min(1),
    value: z.string(),
  })).optional(),
})

export const ScheduleTemplateSchema = z.object({
  version: z.literal(USER_SCHEDULE_VERSION),
  id: z.string().min(1),
  packId: z.string().min(1),
  packVersion: z.string().min(1),
  workflowId: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  defaultCron: CronExpressionSchema,
  riskLevel: z.enum(["low", "medium"]),
  requiredAutomationLevel: z.enum(["L1", "L2"]),
  inputs: z.array(ScheduleTemplateInputSchema),
})

export const CreateUserScheduleRequestSchema = z.object({
  version: z.literal(USER_SCHEDULE_VERSION).default(USER_SCHEDULE_VERSION),
  name: z.string().trim().min(1),
  description: z.string().trim().nullable().optional(),
  cronExpression: CronExpressionSchema,
  timezone: ScheduleTimezoneSchema.default("UTC"),
  templateId: z.string().min(1),
  inputContext: z.record(z.string(), z.unknown()).default({}),
  schedulerOwner: ScheduleOwnerSchema.default("local"),
  confirm: z.literal(true),
})

export const UpdateUserScheduleRequestSchema = z.object({
  version: z.literal(USER_SCHEDULE_VERSION).default(USER_SCHEDULE_VERSION),
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().nullable().optional(),
  cronExpression: CronExpressionSchema.optional(),
  timezone: ScheduleTimezoneSchema.optional(),
  inputContext: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
  confirm: z.literal(true),
})

export const UserScheduleSchema = z.object({
  version: z.literal(USER_SCHEDULE_VERSION),
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  cronExpression: CronExpressionSchema,
  timezone: ScheduleTimezoneSchema,
  packId: z.string().nullable(),
  packVersion: z.string().nullable(),
  workflowId: z.string().nullable(),
  templateId: z.string().nullable(),
  inputContext: z.record(z.string(), z.unknown()),
  schedulerOwner: ScheduleOwnerSchema,
  openclawJobId: z.string().nullable(),
  enabled: z.boolean(),
  lastRunAt: z.string().datetime().nullable(),
  nextRunAt: z.string().datetime().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const ScheduleExecutionSchema = z.object({
  version: z.literal(USER_SCHEDULE_VERSION),
  id: z.string(),
  scheduleId: z.string(),
  workspaceId: z.string(),
  scheduledFor: z.string().datetime(),
  status: ScheduleExecutionStatusSchema,
  triggerType: ScheduleTriggerTypeSchema,
  workflowRunId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  output: z.unknown().nullable(),
  triggeredAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
})

export type ScheduleOwner = z.infer<typeof ScheduleOwnerSchema>
export type ScheduleExecutionStatus = z.infer<typeof ScheduleExecutionStatusSchema>
export type ScheduleTemplateInput = z.infer<typeof ScheduleTemplateInputSchema>
export type ScheduleTemplate = z.infer<typeof ScheduleTemplateSchema>
export type CreateUserScheduleRequest = z.infer<typeof CreateUserScheduleRequestSchema>
export type UpdateUserScheduleRequest = z.infer<typeof UpdateUserScheduleRequestSchema>
export type UserSchedule = z.infer<typeof UserScheduleSchema>
export type ScheduleExecution = z.infer<typeof ScheduleExecutionSchema>
