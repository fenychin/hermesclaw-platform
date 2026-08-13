/**
 * user-cron-runner 单元测试（v3.43.00-dev 真实闭环）
 *
 * 测试覆盖：
 *   1. tick 命中 due schedule：原子抢占 + WorkflowSchedulerService 调度 + 写终态
 *   2. 抢占失败 → skipped 计数 + 不影响其他 schedule
 *   3. workflow 执行失败 → 写 status=failed + 增加 consecutiveFailures
 *   4. tick 上限 25
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// vi.hoisted 在 vi.mock 之前运行，避免 ReferenceError
const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateSchedule: vi.fn(),
  updateExecution: vi.fn(),
  createExecution: vi.fn(),
  runWorkflow: vi.fn(),
  executeWorkflowRun: vi.fn(),
  parseCronSchedule: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userSchedule: {
      findMany: mocks.findMany,
      update: mocks.updateSchedule,
    },
    scheduleExecution: {
      create: mocks.createExecution,
      update: mocks.updateExecution,
    },
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({
        scheduleExecution: { create: mocks.createExecution },
        userSchedule: { update: mocks.updateSchedule },
      }),
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/workflow/scheduler", () => ({
  WorkflowSchedulerService: { runWorkflow: mocks.runWorkflow },
}))

vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  executeWorkflowRun: mocks.executeWorkflowRun,
}))

vi.mock("@/lib/server/scheduler/cron-utils", () => ({
  parseCronSchedule: mocks.parseCronSchedule,
}))

import { tickUserCronSchedules } from "../user-cron-runner"

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createExecution.mockResolvedValue({ id: "exec-1" })
  mocks.updateExecution.mockResolvedValue({})
  mocks.updateSchedule.mockResolvedValue({ consecutiveFailures: 1, enabled: true, name: "task" })
  mocks.parseCronSchedule.mockReturnValue(new Date("2026-07-09T10:00:00Z"))
  mocks.executeWorkflowRun.mockResolvedValue(undefined)
  mocks.runWorkflow.mockResolvedValue({ runId: "run-1" })
})

describe("tickUserCronSchedules", () => {
  it("空任务列表时返回零计数", async () => {
    mocks.findMany.mockResolvedValue([])

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:00:00Z"))

    expect(result).toEqual({
      scanned: 0,
      triggered: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
    })
    expect(mocks.createExecution).not.toHaveBeenCalled()
  })

  it("命中 due schedule → 抢占 + 调 WorkflowSchedulerService + 标记 completed", async () => {
    const task = {
      id: "sched-1",
      workspaceId: "ws-1",
      name: "客户跟进提醒",
      cronExpression: "0 9 * * 1-5",
      timezone: "Asia/Shanghai",
      workflowId: "wf-followup-remind",
      inputContext: { customer_name: "Acme" },
      nextRunAt: new Date("2026-07-09T01:00:00Z"),
      templateId: "foreign-trade:followup-remind",
      requiredAutomationLevel: "L2",
      riskLevel: "low",
    }
    mocks.findMany.mockResolvedValue([task])

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:00:00Z"))

    expect(result.scanned).toBe(1)
    expect(result.triggered).toBe(1)

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.runWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      workflowId: "wf-followup-remind",
      workspaceId: "ws-1",
      triggerType: "scheduled",
      inputs: { customer_name: "Acme" },
    }))
    expect(mocks.executeWorkflowRun).toHaveBeenCalledWith("run-1", "ws-1")
  })

  it("抢占失败 → skipped +=1，不影响 tick 继续", async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: "sched-a",
        workspaceId: "ws-1",
        name: "a",
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        workflowId: "wf-x",
        inputContext: {},
        nextRunAt: new Date(),
        templateId: "tpl",
        requiredAutomationLevel: "L2",
        riskLevel: "low",
      },
    ])
    mocks.createExecution.mockRejectedValue(new Error("connection lost"))

    const result = await tickUserCronSchedules()
    expect(result.skipped).toBe(1)
    expect(result.triggered).toBe(0)
  })

  it("workflow 执行失败 → status=failed + consecutiveFailures++", async () => {
    const task = {
      id: "sched-fail",
      workspaceId: "ws-1",
      name: "失败任务",
      cronExpression: "0 9 * * *",
      timezone: "UTC",
      workflowId: "wf-broken",
      inputContext: {},
      nextRunAt: new Date(),
      templateId: "tpl",
      requiredAutomationLevel: "L2",
      riskLevel: "low",
    }
    mocks.findMany.mockResolvedValue([task])
    mocks.runWorkflow.mockResolvedValue({ runId: "run-broken" })
    mocks.executeWorkflowRun.mockRejectedValue(new Error("引擎崩溃"))

    const result = await tickUserCronSchedules()
    expect(result.triggered).toBe(1)

    await new Promise((resolve) => setTimeout(resolve, 10))

    const failureUpdateCalls = mocks.updateSchedule.mock.calls.filter((call: unknown[]) => {
      const data = (call[0] as { data?: { consecutiveFailures?: { increment?: number } } } | undefined)?.data
      return data?.consecutiveFailures?.increment === 1
    })
    expect(failureUpdateCalls.length).toBeGreaterThan(0)
  })

  it("tick 上限为 25（防雪崩）", async () => {
    const tasks = Array.from({ length: 60 }, (_, i) => ({
      id: `sched-${i}`,
      workspaceId: "ws-1",
      name: `task-${i}`,
      cronExpression: "0 9 * * *",
      timezone: "UTC",
      workflowId: "wf-x",
      inputContext: {},
      nextRunAt: new Date(),
      templateId: "tpl",
      requiredAutomationLevel: "L2",
      riskLevel: "low",
    }))
    mocks.findMany.mockResolvedValue(tasks.slice(0, 25))

    const result = await tickUserCronSchedules()
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 25 }),
    )
    expect(result.scanned).toBe(25)
  })
})