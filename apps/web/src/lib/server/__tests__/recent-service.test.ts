/**
 * recent-service 单元测试 — v0.2
 *
 * 覆盖要点：
 *   - searchTerm 模糊匹配命中/不命中
 *   - limit 参数边界（默认 100，上限 200，非法值兜底）
 *   - userId 过滤保留（数据主权）
 *   - workspace 隔离
 *   - 异常容错（prisma 抛错时返回空数组）
 *
 * Mock 策略：
 *   - prisma.conversation.findMany / prisma.auditLog.findMany 返回固定数据
 *   - prisma.auditLog.create 不实际写入（仅 spy）
 *   - writeAgentLog mock 为 no-op
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mock prisma ----
// 注：vi.mock 工厂被提升到文件顶部，因此 mock 变量必须用 vi.hoisted 声明，
// 否则会触发 "Cannot access 'xxx' before initialization" ReferenceError
const {
  mockConversationFindMany,
  mockAuditLogFindMany,
  mockAuditLogCreate,
} = vi.hoisted(() => ({
  mockConversationFindMany: vi.fn(),
  mockAuditLogFindMany: vi.fn(),
  mockAuditLogCreate: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findMany: mockConversationFindMany,
    },
    auditLog: {
      findMany: mockAuditLogFindMany,
      create: mockAuditLogCreate,
    },
  },
}));

// ---- Mock writeAgentLog ----
vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(async () => {}),
}));

// ---- Mock logger ----
vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

import { getRecentRecords } from "@/lib/server/recent-service";

// ============================================================
// 测试数据
// ============================================================

const WORKSPACE_ID = "ws-test-1";
const USER_ID = "user-test-1";

const sampleConversations = [
  {
    id: "conv-1",
    title: "电池市场调研",
    projectId: null,
    updatedAt: new Date("2026-07-21T10:00:00.000Z"),
  },
  {
    id: "conv-2",
    title: "锂电池价格趋势",
    projectId: "proj-1",
    updatedAt: new Date("2026-07-20T15:00:00.000Z"),
  },
  {
    id: "conv-3",
    title: "营销策略讨论",
    projectId: null,
    updatedAt: new Date("2026-07-19T09:00:00.000Z"),
  },
];

const sampleAuditLogs = [
  {
    id: "log-1",
    action: "task.create",
    actor: "user-test-1",
    targetType: "task",
    targetId: "task-1",
    detail: "新任务：电池供应链调研",
    riskLevel: null,
    status: "success",
    workflowRunId: null,
    createdAt: new Date("2026-07-21T08:00:00.000Z"),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getRecentRecords — v0.2 基础行为", () => {
  it("type=all 应同时查 Conversation 与 AuditLog 并按时间合并", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue(sampleAuditLogs);

    const { records } = await getRecentRecords(WORKSPACE_ID, "all", USER_ID);

    // Conversation 查询被调用，且包含 userId 过滤
    expect(mockConversationFindMany).toHaveBeenCalledTimes(1);
    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.workspaceId).toBe(WORKSPACE_ID);
    expect(convCallArgs.where.userId).toBe(USER_ID);

    // AuditLog 查询被调用
    expect(mockAuditLogFindMany).toHaveBeenCalledTimes(1);

    // 合并后按时间降序排列
    expect(records.length).toBeGreaterThan(0);
    // 最新记录应是 conv-1（2026-07-21T10:00:00）
    expect(records[0].id).toBe("conv-1");
  });

  it("type=conversation 应只查 Conversation 表，不查 AuditLog", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);

    const { records } = await getRecentRecords(WORKSPACE_ID, "conversation", USER_ID);

    expect(mockConversationFindMany).toHaveBeenCalledTimes(1);
    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
    expect(records.length).toBe(3);
    expect(records.every((r) => r.type === "conversation")).toBe(true);
  });

  it("userId 未传时仍按 workspaceId 隔离（兼容 dev bypass）", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all");

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.workspaceId).toBe(WORKSPACE_ID);
    expect(convCallArgs.where.userId).toBeUndefined();
  });
});

describe("getRecentRecords — v0.2 searchTerm 搜索", () => {
  it("searchTerm 命中时应在 Conversation.title 上做 contains 匹配", async () => {
    mockConversationFindMany.mockResolvedValue(
      sampleConversations.filter((c) => c.title.includes("电池")),
    );
    mockAuditLogFindMany.mockResolvedValue([]);

    const { records } = await getRecentRecords(WORKSPACE_ID, "all", USER_ID, {
      searchTerm: "电池",
    });

    // Conversation 查询应包含 title contains 过滤
    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.title).toEqual({ contains: "电池" });

    // 返回结果仅包含匹配的对话
    expect(records.length).toBe(2);
    expect(records.every((r) => r.title.includes("电池"))).toBe(true);
  });

  it("searchTerm 为空字符串时应等同于未提供（不应用 contains 过滤）", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID, {
      searchTerm: "   ",
    });

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.title).toBeUndefined();
  });

  it("searchTerm 应同步应用到 AuditLog.detail", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID, {
      searchTerm: "供应链",
    });

    const auditCallArgs = mockAuditLogFindMany.mock.calls[0][0];
    expect(auditCallArgs.where.detail).toEqual({ contains: "供应链" });
  });

  it("searchTerm 不命中任何对话时应返回空数组", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    const { records } = await getRecentRecords(WORKSPACE_ID, "conversation", USER_ID, {
      searchTerm: "不存在的关键词",
    });

    expect(records).toEqual([]);
  });
});

describe("getRecentRecords — v0.2 limit 边界", () => {
  it("未传 limit 时应使用默认值 100", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID);

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(100);
  });

  it("limit 超过 200 时应自动截断到 200", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID, { limit: 500 });

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(200);
  });

  it("limit 为 0 或负数时应回退到默认值 100", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID, { limit: 0 });

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(100);
  });

  it("limit 为合法值 50 时应直接使用", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID, { limit: 50 });

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(50);
  });
});

describe("getRecentRecords — 异常容错", () => {
  it("prisma 抛错时应返回空数组而非 crash", async () => {
    mockConversationFindMany.mockRejectedValue(new Error("DB connection lost"));
    mockAuditLogFindMany.mockResolvedValue([]);

    const { records } = await getRecentRecords(WORKSPACE_ID, "all", USER_ID);

    expect(records).toEqual([]);
  });
});

// ============================================================
// v0.3 回归测试 — 治理型 AuditLog 不应污染【最近】面板
// 背景：原黑名单 notIn: ["conversation.create", "conversation.message"] 漏放
//       conversation.projection.* / conversation.render.* / conversation.update 等
//       治理型 action，导致 "blocks=answer" 和 "attempted read projection for conversation=..."
//       等奇怪信息反复出现在【最近】面板。v0.3 改为白名单模式彻底修复。
// ============================================================

describe("getRecentRecords — v0.3 白名单模式（治理型 action 不污染）", () => {
  /**
   * 治理型 action 黑名单 —— 这些 action 的 AuditLog 记录绝不应出现在 recent 结果中。
   * 每条都附带其典型 detail 内容（即用户看到的"奇怪信息"）。
   */
  const POLLUTING_ACTIONS_WITH_DETAIL: Array<{ action: string; detail: string; symptom: string }> = [
    {
      action: "conversation.projection.read",
      detail: "blocks=answer,task,workflow",
      symptom: "【最近】面板出现 'blocks=answer,task,workflow'",
    },
    {
      action: "conversation.projection.cross_workspace_denied",
      detail: "attempted read projection for conversation=9763392c-a447-4e4c-a469-e9ef4222 message=msg-xxx",
      symptom: "【最近】面板出现 'attempted read projection for conversation=...'",
    },
    {
      action: "conversation.projection.fallback_used",
      detail: "projection fallback to markdown",
      symptom: "【最近】面板出现渲染降级日志",
    },
    {
      action: "conversation.projection.invalid_block",
      detail: "invalid block kind=unknown",
      symptom: "【最近】面板出现无效 block 日志",
    },
    {
      action: "conversation.render.fallback_used",
      detail: "markdown render fallback",
      symptom: "【最近】面板出现 markdown 降级日志",
    },
    {
      action: "conversation.update",
      detail: "更新对话: conv-abc123",
      symptom: "【最近】面板出现 '更新对话: xxx'",
    },
    {
      action: "conversation.userId.backfill",
      detail: "backfill userId for conv-abc123",
      symptom: "【最近】面板出现回填补丁日志",
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    // Conversation 查询返回空，确保所有结果来自 AuditLog（验证白名单过滤）
    mockConversationFindMany.mockResolvedValue([]);
  });

  for (const { action, detail, symptom } of POLLUTING_ACTIONS_WITH_DETAIL) {
    it(`白名单模式排除 ${action}（症状：${symptom}）`, async () => {
      // 模拟 AuditLog 返回该治理型记录 + 一条合法 task.create 记录
      mockAuditLogFindMany.mockImplementation(async (args: { where: { action?: { in?: string[] } } }) => {
        const allowedActions = args.where.action?.in ?? [];
        // 模拟 prisma 的 in 过滤行为：只返回白名单中的 action
        const allLogs = [
          {
            id: `log-polluting-${action}`,
            action,
            actor: "user-test-1",
            targetType: "conversation",
            targetId: "conv-polluting",
            detail,
            riskLevel: "low",
            status: "success",
            workflowRunId: null,
            createdAt: new Date("2026-07-21T09:00:00.000Z"),
          },
          {
            id: "log-legitimate-task",
            action: "task.create",
            actor: "user-test-1",
            targetType: "task",
            targetId: "task-1",
            detail: "新任务：电池供应链调研",
            riskLevel: null,
            status: "success",
            workflowRunId: null,
            createdAt: new Date("2026-07-21T08:00:00.000Z"),
          },
        ];
        // prisma 的 in 过滤：只返回 action 在白名单中的记录
        return allLogs.filter((log) => allowedActions.includes(log.action));
      });

      const { records } = await getRecentRecords(WORKSPACE_ID, "all", USER_ID);

      // 关键断言：治理型记录绝不应出现在结果中
      const pollutingRecords = records.filter((r) => r.action === action);
      expect(pollutingRecords).toEqual([]);

      // 合法 task.create 记录应正常出现
      const taskRecords = records.filter((r) => r.action === "task.create");
      expect(taskRecords).toHaveLength(1);
      expect(taskRecords[0].title).toBe("新任务：电池供应链调研");

      // 验证 AuditLog 查询使用了白名单（in 而非 notIn）
      const auditCallArgs = mockAuditLogFindMany.mock.calls[0][0];
      expect(auditCallArgs.where.action).toHaveProperty("in");
      expect(auditCallArgs.where.action).not.toHaveProperty("notIn");
      // 白名单中不应包含治理型 action
      expect(auditCallArgs.where.action.in).not.toContain(action);
      // 白名单中应包含 task.create
      expect(auditCallArgs.where.action.in).toContain("task.create");
    });
  }

  it("白名单应包含所有 TYPE_ACTION_MAP 中的非 conversation action", async () => {
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE_ID, "all", USER_ID);

    const auditCallArgs = mockAuditLogFindMany.mock.calls[0][0];
    const whitelist = auditCallArgs.where.action.in as string[];

    // 应包含 task/project/file/upgrade/workflow/approval/connector 类型的 action
    expect(whitelist).toContain("task.create");
    expect(whitelist).toContain("project.create");
    expect(whitelist).toContain("file.upload");
    expect(whitelist).toContain("proposal.create");
    expect(whitelist).toContain("workflow.generate");
    expect(whitelist).toContain("approval.requested");
    expect(whitelist).toContain("connector.create");

    // 不应包含 conversation.* 前缀的 action（conversation 走 Conversation 表）
    expect(whitelist).not.toContain("conversation.create");
    expect(whitelist).not.toContain("conversation.message");
    expect(whitelist).not.toContain("conversation.projection.read");
  });

  it("type=conversation 不查 AuditLog（走 Conversation 表）", async () => {
    mockConversationFindMany.mockResolvedValue([
      {
        id: "conv-1",
        title: "测试对话",
        projectId: null,
        updatedAt: new Date("2026-07-21T10:00:00.000Z"),
      },
    ]);

    await getRecentRecords(WORKSPACE_ID, "conversation", USER_ID);

    // AuditLog 不应被调用
    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
  });
});
