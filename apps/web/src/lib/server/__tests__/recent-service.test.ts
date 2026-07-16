/**
 * Recent Records 过滤契约测试
 *
 * 核心契约（用户可感知事件 vs 治理/过程态/诊断型事件）：
 *   - USER_FACING_AUDIT_ACTIONS 白名单是单一真源
 *   - 未在白名单的 action（治理/过程态/诊断型）绝不出现在"最近"面板
 *   - 诊断型 detail（如 "blocks=answer" / "attempted read projection for ...") 不可作为 title
 *     出现；fallback 到 action 标签
 *   - 未知 type 不应回退到全量 AuditLog 查询
 *
 * 历史事故（已修复）：
 *   - /recent?types=conversation,project 出现多条 title="blocks=answer" / "attempted read ..."
 *     记录，trace 来自 AuditLog 的 conversation.projection.read /
 *     conversation.projection.cross_workspace_denied；点击后跳 404（targetId 不在
 *     Conversation 表中）。根因：原实现仅 notIn(["conversation.create",
 *     "conversation.message"]) + 前缀匹配 action.split(".")[0]，把内部诊断事件
 *     错误归类为"对话"型。
 *
 * CLAUDE.md §8.1 / 三域原则：治理/过程态不外露到首屏侧栏。
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mock prisma ----
const mockConversationFindMany = vi.fn();
const mockAuditLogFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findMany: (...args: unknown[]) => mockConversationFindMany(...args) },
    auditLog: { findMany: (...args: unknown[]) => mockAuditLogFindMany(...args) },
  },
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { getRecentRecords } from "@/lib/server/recent-service";

const WORKSPACE = "ws-test";
const USER = "user-test";

function makeConversation(overrides: Partial<{
  id: string;
  title: string;
  updatedAt: Date;
  projectId: string | null;
}> = {}) {
  return {
    id: overrides.id ?? "conv-uuid-1",
    title: overrides.title ?? "正常对话",
    updatedAt: overrides.updatedAt ?? new Date("2026-07-16T12:00:00Z"),
    projectId: overrides.projectId ?? null,
  };
}

function makeAuditLog(overrides: Partial<{
  id: string;
  action: string;
  detail: string | null;
  targetType: string;
  targetId: string;
  status: string;
  createdAt: Date;
}> = {}) {
  return {
    id: overrides.id ?? "log-1",
    action: overrides.action ?? "task.create",
    detail: overrides.detail ?? null,
    targetType: overrides.targetType ?? "task",
    targetId: overrides.targetId ?? "t-1",
    status: overrides.status ?? "success",
    riskLevel: "low",
    workflowRunId: null,
    actor: "user",
    createdAt: overrides.createdAt ?? new Date("2026-07-16T12:00:00Z"),
  };
}

beforeEach(() => {
  mockConversationFindMany.mockReset();
  mockAuditLogFindMany.mockReset();
  // 默认空结果
  mockConversationFindMany.mockResolvedValue([]);
  mockAuditLogFindMany.mockResolvedValue([]);
});

describe("recent-service / USER_FACING_AUDIT_ACTIONS 治理/诊断型排除", () => {
  it("type=conversation 只查 Conversation 表（不查 AuditLog）", async () => {
    mockConversationFindMany.mockResolvedValue([makeConversation({ title: "真对话" })]);

    await getRecentRecords(WORKSPACE, "conversation", USER);

    expect(mockConversationFindMany).toHaveBeenCalledTimes(1);
    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
  });

  it("type=all 时 AuditLog 查询仅限 USER_FACING_AUDIT_ACTIONS 白名单", async () => {
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE, "all", USER);

    expect(mockAuditLogFindMany).toHaveBeenCalledTimes(1);
    const where = mockAuditLogFindMany.mock.calls[0]?.[0]?.where as
      | { action: { in: string[] } }
      | undefined;
    expect(where).toBeDefined();
    expect(where!.action.in).toBeInstanceOf(Array);

    // 治理/过程态/诊断型 action 一律不在白名单内
    const blacklist = [
      "conversation.projection.read",
      "conversation.projection.cross_workspace_denied",
      "task.intent.classified",
      "model.route",
      "chat.cognitive_session.bound",
      "chat.started",
      "chat.delivery.requested",
      "workflow.run.started",
      "workflow.run.error",
      "workflow.run.dispatched",
      "workflow.step.error",
      "delivery.plan.created",
      "create.memory",
      "llm.output.format.violation",
      "capability.registered",
      "pack.install.started",
    ];
    for (const action of blacklist) {
      expect(where!.action.in).not.toContain(action);
    }
  });

  it("诊断型 AuditLog 记录（即使 action 偶然在白名单）也不会被错误展示", async () => {
    // 关键场景：AuditLog 中混入治理/过程态 detail
    mockAuditLogFindMany.mockResolvedValue([
      makeAuditLog({
        id: "log-projection-read-1",
        action: "task.create",  // 假设这条是真实任务
        detail: "blocks=answer,redacted_notice",  // 但 detail 错放了诊断型 payload
      }),
    ]);

    const result = await getRecentRecords(WORKSPACE, "all", USER);

    // 防御层：detail 是诊断型 payload 时不应作为 title，回退到 action 标签
    expect(result.records[0]?.title).not.toContain("blocks=");
    expect(result.records[0]?.title).not.toContain("redacted_notice");
    expect(result.records[0]?.title).toBe("新任务已创建");
  });

  it("审计 detail 以 'attempted ' 开头时也回退到 action 标签", async () => {
    mockAuditLogFindMany.mockResolvedValue([
      makeAuditLog({
        id: "log-x",
        action: "task.create",
        detail: "attempted read projection for conversation=9175a7d1-...",
      }),
    ]);

    const result = await getRecentRecords(WORKSPACE, "all", USER);
    expect(result.records[0]?.title).toBe("新任务已创建");
  });

  it("审计 detail 含 '=' 时也回退到 action 标签", async () => {
    mockAuditLogFindMany.mockResolvedValue([
      makeAuditLog({
        id: "log-y",
        action: "project.create",
        detail: "key1=value1,key2=value2",
      }),
    ]);

    const result = await getRecentRecords(WORKSPACE, "all", USER);
    expect(result.records[0]?.title).toBe("新项目已创建");
  });

  it("type=task 时 AuditLog 查询仅 in: ['task.*']", async () => {
    mockAuditLogFindMany.mockResolvedValue([]);

    await getRecentRecords(WORKSPACE, "task", USER);

    const where = mockAuditLogFindMany.mock.calls[0]?.[0]?.where as
      | { action: { in: string[] } }
      | undefined;
    expect(where).toBeDefined();
    expect(where!.action.in).toEqual(["task.create", "task.dispatch", "task.cancel"]);
  });

  it("未知 type 时 AuditLog 查询被跳过（不返回全量审计事件）", async () => {
    await getRecentRecords(WORKSPACE, "garbage", USER);

    // 关键：未知 type 不应触发任何 AuditLog 查询（防止全量审计外露）
    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
  });
});

describe("recent-service / 回归：原 blocks=answer 污染", () => {
  it("AuditLog 中 12 条 conversation.projection.read 不再外露到 type=all", async () => {
    // 模拟原事故的 AuditLog 数据
    mockAuditLogFindMany.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) =>
        makeAuditLog({
          id: `cm-projection-${i}-44frwhuv-${i}`.padEnd(30, "0"),
          action: "conversation.projection.read",
          detail: "blocks=answer",
          targetType: "conversation",
          targetId: "9175a7d1-8244-4edf-823a-ecae24ea19be",  // 不存在
          createdAt: new Date(Date.now() - i * 60_000),
        })
      )
    );

    const result = await getRecentRecords(WORKSPACE, "all", USER);

    // 这些治理型记录应被完全过滤
    expect(result.records).toHaveLength(0);
  });

  it("AuditLog 中 26 条 conversation.projection.cross_workspace_denied 不再外露", async () => {
    mockAuditLogFindMany.mockResolvedValue(
      Array.from({ length: 26 }, (_, i) =>
        makeAuditLog({
          id: `cm-deny-${i}-13gzwcms-${i}`.padEnd(30, "0"),
          action: "conversation.projection.cross_workspace_denied",
          detail: "attempted read projection for conversation=9175a7d1-...",
          targetType: "conversation",
          targetId: "9175a7d1-8244-4edf-823a-ecae24ea19be",
          createdAt: new Date(Date.now() - i * 60_000),
        })
      )
    );

    const result = await getRecentRecords(WORKSPACE, "all", USER);
    expect(result.records).toHaveLength(0);
  });
});

describe("recent-service / 排序契约", () => {
  it("合并结果按时间戳降序排列", async () => {
    mockConversationFindMany.mockResolvedValue([
      makeConversation({ id: "c-older", updatedAt: new Date("2026-07-16T10:00:00Z") }),
      makeConversation({ id: "c-newer", updatedAt: new Date("2026-07-16T12:00:00Z") }),
    ]);
    mockAuditLogFindMany.mockResolvedValue([
      makeAuditLog({
        id: "l-mid",
        action: "task.create",
        createdAt: new Date("2026-07-16T11:00:00Z"),
      }),
    ]);

    const result = await getRecentRecords(WORKSPACE, "all", USER);
    const ids = result.records.map((r) => r.id);
    expect(ids[0]).toBe("c-newer");
    expect(ids[1]).toBe("l-mid");
    expect(ids[2]).toBe("c-older");
  });
});
