import { CronExpressionParser } from "cron-parser"
import { CronExpressionSchema, ScheduleTimezoneSchema } from "@hermesclaw/event-contracts"

export interface CronSchedule {
  cronExpression: string
  timezone: string
}

export function parseCronSchedule(input: CronSchedule, from = new Date()): Date {
  const cronExpression = CronExpressionSchema.parse(input.cronExpression)
  const timezone = ScheduleTimezoneSchema.parse(input.timezone)

  return CronExpressionParser.parse(cronExpression, {
    currentDate: from,
    tz: timezone,
  }).next().toDate()
}
