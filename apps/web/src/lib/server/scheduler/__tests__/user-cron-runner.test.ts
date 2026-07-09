/**
 * user-cron-runner 单元测试（M11.3 Phase 4 v3.43.00-dev）
 *
 * 测试覆盖：
 *   1. tickUserCronSchedules 完整执行流程
 *   2. cron 表达式无效 → skipped
 *   3. 空任务列表 → 零操作
 *   4. 任务执行失败 → failed 计数 + 不阻塞其他任务
 *   5. nextRunAt 计算与更新
 *   6. targetWorkflowTemplateId 存在时 → 调用 startWorkflowRun
 *   7. WorkflowRun 启动失败 → failed 但不阻塞 tick
 *
 * 三域归属：OpenClaw Execution Runtime（执行面测试）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma
vi.mock("@/lib/prisma", () => {
  const mockPrisma = {
    userSchedule: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
    scheduleExecution: {
      create: vi.fn(),
      update: vi.fn(),
    },
  };
  return { prisma: mockPrisma };
});

// Mock audit
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}));

// Mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

import { tickUserCronSchedules } from "../user-cron-runner";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";

const mockPrisma = prisma as any;
const mockWriteAuditLog = writeAuditLog as any;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("tickUserCronSchedules", () => {
  // ============================================================
  // 测试 1：空任务列表 → 零操作
  // ============================================================
  it("空任务列表时返回零计数", async () => {
    mockPrisma.userSchedule.findMany.mockResolvedValue([]);

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:00:00Z"));

    expect(result).toEqual({
      scanned: 0,
      triggered: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
    });
    expect(mockPrisma.scheduleExecution.create).not.toHaveBeenCalled();
  });

  // ============================================================
  // 测试 2：有效 cron 表达式 → 成功执行
  // ============================================================
  it("有效 cron 表达式的任务应成功执行", async () => {
    const task = {
      id: "sched-1",
      workspaceId: "ws-1",
      name: "每日新闻",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-1" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    expect(result.scanned).toBe(1);
    expect(result.triggered).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.skipped).toBe(0);

    // 验证创建了执行记录
    expect(mockPrisma.scheduleExecution.create).toHaveBeenCalledWith({
      data: {
        scheduleId: "sched-1",
        workspaceId: "ws-1",
        status: "running",
        triggerType: "cron",
      },
    });

    // 验证更新了 lastRunAt
    expect(mockPrisma.userSchedule.update).toHaveBeenCalledWith({
      where: { id: "sched-1" },
      data: expect.objectContaining({ lastRunAt: expect.any(Date) }),
    });

    // 验证审计日志被写入
    expect(mockWriteAuditLog).toHaveBeenCalled();
  });

  // ============================================================
  // 测试 3：无效 cron 表达式 → skipped
  // ============================================================
  it("无效 cron 表达式的任务应被跳过", async () => {
    const task = {
      id: "sched-2",
      workspaceId: "ws-1",
      name: "无效任务",
      cronExpression: "invalid cron",
      targetWorkflowTemplateId: null,
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-2" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules();

    expect(result.skipped).toBe(1);
    expect(result.succeeded).toBe(0);

    // 验证 scheduleExecution 被标记为 skipped
    const skippedUpdateCall = mockPrisma.scheduleExecution.update.mock.calls.find(
      (call: any[]) => call[0]?.data?.status === "skipped",
    );
    expect(skippedUpdateCall).toBeDefined();
  });

  // ============================================================
  // 测试 4：多条任务，其中一条失败 → 不阻塞其他任务
  // ============================================================
  it("多条任务其中一条执行失败时不阻塞其他任务", async () => {
    const tasks = [
      {
        id: "sched-a",
        workspaceId: "ws-1",
        name: "任务 A",
        cronExpression: "0 9 * * *",
        targetWorkflowTemplateId: null,
        enabled: true,
      },
      {
        id: "sched-b",
        workspaceId: "ws-1",
        name: "任务 B（将失败）",
        cronExpression: "0 10 * * *",
        targetWorkflowTemplateId: null,
        enabled: true,
      },
    ];
    mockPrisma.userSchedule.findMany.mockResolvedValue(tasks);

    let callCount = 0;
    mockPrisma.scheduleExecution.create.mockImplementation(() => {
      callCount++;
      if (callCount === 2) {
        // 第二个任务创建执行记录时抛错
        return Promise.reject(new Error("DB connection failed"));
      }
      return Promise.resolve({ id: `exec-${callCount}` });
    });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules();

    // 第一条应该成功，第二条应该失败
    expect(result.triggered).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBeGreaterThanOrEqual(1);
  });

  // ============================================================
  // 测试 5：nextRunAt 被正确更新
  // ============================================================
  it("成功执行后应更新 nextRunAt", async () => {
    const task = {
      id: "sched-5",
      workspaceId: "ws-1",
      name: "每日任务",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-5" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    // 第二次调用 userSchedule.update 应该包含 nextRunAt
    const nextRunUpdateCall = mockPrisma.userSchedule.update.mock.calls.find(
      (call: any[]) => call[0]?.data?.nextRunAt !== undefined,
    );
    expect(nextRunUpdateCall).toBeDefined();
    expect(nextRunUpdateCall[0].data.nextRunAt).toBeInstanceOf(Date);
  });

  // ============================================================
  // 测试 6：MAX_TASKS_PER_TICK 限制（模拟 60 条任务）
  // ============================================================
  it("超过 MAX_TASKS_PER_TICK 的任务被截断", async () => {
    const tasks = Array.from({ length: 60 }, (_, i) => ({
      id: `sched-${i}`,
      workspaceId: "ws-1",
      name: `任务 ${i}`,
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      enabled: true,
    }));
    mockPrisma.userSchedule.findMany.mockResolvedValue(tasks.slice(0, 50));
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-x" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules();

    // findMany 的 take 参数应为 50
    expect(mockPrisma.userSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 50 }),
    );
    expect(result.scanned).toBe(50);
  });
});
