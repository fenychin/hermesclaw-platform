import { describe, expect, it } from "vitest"
import {
  CreateUserScheduleRequestSchema,
  ScheduleExecutionSchema,
  ScheduleTemplateSchema,
  ScheduleTimezoneSchema,
  USER_SCHEDULE_VERSION,
} from "../user-schedule"

describe("UserSchedule contract", () => {
  it("接受版本化的真实工作流模板", () => {
    const result = ScheduleTemplateSchema.parse({
      version: USER_SCHEDULE_VERSION,
      id: "foreign-trade:followup-remind",
      packId: "foreign-trade",
      packVersion: "1.2.0",
      workflowId: "followup-remind",
      title: "客户跟进提醒",
      description: "根据客户阶段生成跟进提醒",
      defaultCron: "0 9 * * 1-5",
      riskLevel: "low",
      requiredAutomationLevel: "L2",
      inputs: [
        { key: "customer_name", label: "客户名称", type: "text", required: true },
      ],
    })

    expect(result.workflowId).toBe("followup-remind")
  })

  it("拒绝没有真实模板引用的创建请求", () => {
    const result = CreateUserScheduleRequestSchema.safeParse({
      name: "只有名称的任务",
      cronExpression: "0 9 * * *",
      timezone: "Asia/Shanghai",
      inputContext: {},
      confirm: true,
    })

    expect(result.success).toBe(false)
  })

  it("拒绝非法 Cron 表达式", () => {
    const result = CreateUserScheduleRequestSchema.safeParse({
      name: "客户跟进提醒",
      cronExpression: "每天上午九点",
      timezone: "Asia/Shanghai",
      templateId: "foreign-trade:followup-remind",
      inputContext: {},
      confirm: true,
    })

    expect(result.success).toBe(false)
  })

  it("拒绝非法 IANA 时区", () => {
    expect(ScheduleTimezoneSchema.safeParse("Shanghai Time").success).toBe(false)
  })

  it("拒绝旧的 success 执行状态", () => {
    const result = ScheduleExecutionSchema.safeParse({
      version: USER_SCHEDULE_VERSION,
      id: "exec-1",
      scheduleId: "schedule-1",
      workspaceId: "default",
      scheduledFor: "2026-07-17T01:00:00.000Z",
      status: "success",
      triggerType: "cron",
      workflowRunId: "run-1",
      errorMessage: null,
      output: null,
      triggeredAt: "2026-07-17T01:00:00.000Z",
      finishedAt: "2026-07-17T01:01:00.000Z",
    })

    expect(result.success).toBe(false)
  })
})
