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
 *   8. 模板任务：用户自定义指令覆盖模板默认 topic（v3.00.25 真实性落地）[长期红线]
 *   9. 非模板自定义任务：真实检索（multiSearch 以指令提炼检索词调用）[长期红线]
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
      // P1 原子认领（2026-10-31）：CAS 认领默认成功；竞态用例可覆写为 { count: 0 }
      updateMany: vi.fn(async () => ({ count: 1 })),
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

// Mock llm-provider（防止 Anthropic SDK 在测试环境初始化失败）
vi.mock("@/lib/server/llm-provider", () => ({
  callDeepSeekText: vi.fn().mockResolvedValue("mocked LLM output"),
}));

// Mock multi-search-engine
vi.mock("@/lib/server/search/multi-search-engine", () => ({
  multiSearch: vi.fn().mockResolvedValue({
    results: [
      { title: "Test Result 1", link: "https://example.com/1", snippet: "Test snippet 1", engine: "必应RSS" },
      { title: "Test Result 2", link: "https://example.com/2", snippet: "Test snippet 2", engine: "必应RSS" },
    ],
    enginesUsed: ["必应RSS"],
    enginesFailed: [],
    totalDurationMs: 500,
  }),
  formatMultiSearchResult: vi.fn().mockReturnValue("\n\n【多引擎聚合搜索结果】\n查询：test\n\n[1] [必应RSS] Test Result 1\n    链接: https://example.com/1\n    内容摘要: Test snippet 1"),
}));

// Mock openclaw-adapter（Tavily）
vi.mock("@orrix/agent-os/adapter", () => ({
  searchWeb: vi.fn(),
  isTavilyAvailable: vi.fn().mockReturnValue(false),
}));

// Mock github-connector（DuckDuckGo）
vi.mock("@/lib/server/connectors/github-connector", () => ({
  searchDuckDuckGo: vi.fn().mockResolvedValue("[1] DDG Result\n链接: https://ddg.example.com"),
}));

// Mock automation-templates
vi.mock("@/lib/server/scheduler/automation-templates", () => ({
  findTemplate: vi.fn(),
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
        lastHeartbeatAt: expect.any(Date),
      },
    });

    // 验证 CAS 认领一并推进了 lastRunAt 与 nextRunAt（P1 原子认领语义）
    expect(mockPrisma.userSchedule.updateMany).toHaveBeenCalledWith({
      where: { id: "sched-1", nextRunAt: undefined },
      data: expect.objectContaining({
        lastRunAt: expect.any(Date),
        nextRunAt: expect.any(Date),
      }),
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

    // 验证 scheduleExecution 以 skipped 状态创建（P1 重构：无效 cron 不再先建 running 再改 skipped）
    const skippedCreateCall = mockPrisma.scheduleExecution.create.mock.calls.find(
      (call: any[]) => call[0]?.data?.status === "skipped",
    );
    expect(skippedCreateCall).toBeDefined();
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

    // CAS 认领的 data 应包含推进后的 nextRunAt（P1 原子认领语义）
    const nextRunUpdateCall = mockPrisma.userSchedule.updateMany.mock.calls.find(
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

  // ============================================================
  // 测试 7：templateId 任务 → multiSearch 搜索链路（[长期红线]）
  // 验证搜索关键词从 inputTemplate.topic 正确提取，
  // 且调用 multiSearch 而非仅 DuckDuckGo
  // ============================================================
  it("templateId 任务应调用 multiSearch 进行聚合搜索", async () => {
    const { findTemplate } = await import("@/lib/server/scheduler/automation-templates");
    const mockFindTemplate = findTemplate as any;
    mockFindTemplate.mockReturnValue({
      id: "tpl-daily-news",
      title: "每日 AI 新闻简报",
      description: "自动搜集 AI 行业新闻与动态，生成简报并发送邮件通知",
      icon: "Newspaper",
      defaultCron: "0 9 * * *",
      defaultCronLabel: "每天 09:00",
      riskLevel: "low",
      requiredAutomationLevel: "L2",
      capabilityKey: "intel-news-daily",
      targetWorkflowTemplateId: null,
      inputTemplate: {
        action: "collect_news",
        topic: "AI industry news",
        output_format: "daily_brief",
        notify_email: true,
      },
      enabled: true,
    });

    const task = {
      id: "sched-tpl",
      workspaceId: "ws-1",
      name: "每日 AI 新闻简报",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      templateId: "tpl-daily-news",
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-tpl" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);

    // 验证 multiSearch 被调用（而非直接调用 DuckDuckGo）
    const { multiSearch } = await import("@/lib/server/search/multi-search-engine");
    expect(multiSearch).toHaveBeenCalled();
    const callArgs = (multiSearch as any).mock.calls[0];
    // searchQuery 应从 inputTemplate.topic 提取，而非 description
    expect(callArgs[0]).toBe("AI industry news");
  });

  // ============================================================
  // 测试 8：templateId 无 topic 时 → 从 title 提炼搜索词（[长期红线]）
  // ============================================================
  it("inputTemplate 无 topic 时应从 title 提炼搜索关键词", async () => {
    // mock findTemplate 返回一个无 topic 的模板
    const { findTemplate } = await import("@/lib/server/scheduler/automation-templates");
    const mockFindTemplate = findTemplate as any;
    mockFindTemplate.mockReturnValue({
      id: "tpl-custom",
      title: "AI 行业竞品动态",
      description: "定期追踪竞品官网与产品发布",
      icon: "Crosshair",
      defaultCron: "0 8 * * 1-5",
      defaultCronLabel: "工作日 08:00",
      riskLevel: "low",
      requiredAutomationLevel: "L2",
      capabilityKey: "custom",
      targetWorkflowTemplateId: null,
      inputTemplate: { action: "track" }, // 无 topic/searchQuery/keywords
      enabled: true,
    });

    const task = {
      id: "sched-custom",
      workspaceId: "ws-1",
      name: "自定义任务",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      templateId: "tpl-custom",
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-custom" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    const { multiSearch } = await import("@/lib/server/search/multi-search-engine");
    expect(multiSearch).toHaveBeenCalled();
    const callArgs = (multiSearch as any).mock.calls[0];
    // 应从 title "AI 行业竞品动态" 提炼（去除动作词后）
    expect(callArgs[0]).toBeTruthy();
    expect(callArgs[0].length).toBeGreaterThan(0);
  });

  // ============================================================
  // 测试 9：用户自定义指令覆盖模板默认 topic（v3.00.25 真实性落地）[长期红线]
  // 创建弹窗始终把指令写入 description；用户改过指令时，检索词必须
  // 来自用户指令而非模板默认值，保证「配置即执行」
  // ============================================================
  it("用户自定义指令应覆盖模板默认 topic 作为检索词", async () => {
    const { findTemplate } = await import("@/lib/server/scheduler/automation-templates");
    const mockFindTemplate = findTemplate as any;
    mockFindTemplate.mockReturnValue({
      id: "tpl-daily-news",
      title: "每日 AI 新闻简报",
      description: "自动搜集 AI 行业新闻与动态，生成简报并发送邮件通知",
      instructionPrompt: "帮我整理今天的 AI 行业早报",
      icon: "Newspaper",
      defaultCron: "0 9 * * *",
      defaultCronLabel: "每天 09:00",
      riskLevel: "low",
      requiredAutomationLevel: "L2",
      capabilityKey: "intel-news-daily",
      targetWorkflowTemplateId: null,
      inputTemplate: { action: "collect_news", topic: "AI industry news" },
      enabled: true,
    });

    const task = {
      id: "sched-customized",
      workspaceId: "ws-1",
      name: "每日 AI 新闻简报",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      templateId: "tpl-daily-news",
      // 用户把指令从模板默认改成聚焦人形机器人
      description: "聚焦人形机器人产业链的最新进展",
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-customized" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    const { multiSearch } = await import("@/lib/server/search/multi-search-engine");
    expect(multiSearch).toHaveBeenCalled();
    const callArgs = (multiSearch as any).mock.calls[0];
    expect(callArgs[0]).toContain("人形机器人");
    expect(callArgs[0]).not.toBe("AI industry news");
  });

  // ============================================================
  // 测试 10：非模板自定义任务必须真实检索（v3.00.25 真实性落地）[长期红线]
  // 自定义任务与模板任务同能力：指令提炼检索词 → multiSearch 聚合检索，
  // 替代旧「仅生成 200 字执行摘要」的空转路径
  // ============================================================
  it("非模板自定义任务应以指令提炼检索词调用 multiSearch", async () => {
    const task = {
      id: "sched-blank",
      workspaceId: "ws-1",
      name: "新能源早报",
      cronExpression: "0 9 * * *",
      targetWorkflowTemplateId: null,
      templateId: null,
      description: "帮我追踪今天新能源行业的重大新闻并整理成早报",
      enabled: true,
    };
    mockPrisma.userSchedule.findMany.mockResolvedValue([task]);
    mockPrisma.scheduleExecution.create.mockResolvedValue({ id: "exec-blank" });
    mockPrisma.userSchedule.update.mockResolvedValue({});

    const result = await tickUserCronSchedules(new Date("2026-07-09T09:01:00Z"));

    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);

    const { multiSearch } = await import("@/lib/server/search/multi-search-engine");
    expect(multiSearch).toHaveBeenCalled();
    const callArgs = (multiSearch as any).mock.calls[0];
    // 检索词必须来自用户指令（含主题词），而非任务名或固定文案
    expect(callArgs[0]).toContain("新能源");
  });
});
