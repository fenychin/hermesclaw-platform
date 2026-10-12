/**
 * P0-2 回归测试:验证 SKILL_AUTOLEARN_ENABLED 自学习闭环
 *
 * 之前 .env.local 已开启 SKILL_AUTOLEARN_ENABLED=true,但 LearnedSkillDraft 表为空,
 * 说明自学习链路从未真正验证过。本测试通过直接调用 recordSkillDraftTrigger 造一条
 * draft,然后通过 /api/skill-drafts GET / approve POST 验证完整闭环。
 *
 * 验证流程:
 *   recordSkillDraftTrigger → /api/skill-drafts (list) → /api/skill-drafts/{id}/approve
 *
 * 关键断言:
 * 1. recordSkillDraftTrigger 返回 sld- 前缀的 skillDraftId
 * 2. LearnedSkillDraft 表写入 pending_review 状态记录
 * 3. ApprovalCheckpoint 同时创建(acp- 前缀)
 * 4. AuditLog 写入 skill.draft.trigger
 * 5. /api/skill-drafts GET 列表能查到该 draft
 * 6. /api/skill-drafts/{id}/approve POST 将状态升级为 approved
 * 7. 审批后 AuditLog 写入 skill.draft.approved
 *
 * 测试策略:
 * - Mock prisma + audit + approval,完全隔离 DB
 * - 直接调用 service + route handler(符合项目约束:发起真实函数调用)
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================
// Mock 依赖 — 使用 vi.hoisted 确保 vi.mock 工厂可访问
// ============================================================

const mocks = vi.hoisted(() => ({
  learnedSkillDraftCreate: vi.fn(),
  learnedSkillDraftFindUnique: vi.fn(),
  learnedSkillDraftUpdate: vi.fn(),
  learnedSkillDraftFindMany: vi.fn(),
  learnedSkillDraftGroupBy: vi.fn(),
  auditLogFindFirst: vi.fn(),
  memoryRevisionCreate: vi.fn(),
  createApprovalCheckpoint: vi.fn(),
  decideApprovalCheckpoint: vi.fn(),
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  checkAutomationGate: vi.fn().mockResolvedValue({ ok: true }),
  loggerWarn: vi.fn((msg: string, ctx?: unknown) => {
    console.log("[logger.warn]", msg, JSON.stringify(ctx));
  }),
  loggerError: vi.fn((msg: string, ctx?: unknown) => {
    console.log("[logger.error]", msg, JSON.stringify(ctx));
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    learnedSkillDraft: {
      create: (...args: unknown[]) => mocks.learnedSkillDraftCreate(...args),
      findUnique: (...args: unknown[]) => mocks.learnedSkillDraftFindUnique(...args),
      update: (...args: unknown[]) => mocks.learnedSkillDraftUpdate(...args),
      findMany: (...args: unknown[]) => mocks.learnedSkillDraftFindMany(...args),
      groupBy: (...args: unknown[]) => mocks.learnedSkillDraftGroupBy(...args),
    },
    auditLog: {
      findFirst: (...args: unknown[]) => mocks.auditLogFindFirst(...args),
    },
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mocks.writeAuditLog(...args),
  actorFromSession: vi.fn().mockResolvedValue({
    userId: "test-user-1",
    workspaceId: "ws-test-1",
    role: "ADMIN",
  }),
}));

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (...args: unknown[]) =>
    mocks.createApprovalCheckpoint(...args),
  decideApprovalCheckpoint: (...args: unknown[]) =>
    mocks.decideApprovalCheckpoint(...args),
  ApprovalConfirmationRequiredError: class extends Error {},
}));

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (...args: unknown[]) => mocks.checkAutomationGate(...args),
  checkConfirmValue: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: unknown, _role: string) => handler,
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: (...args: unknown[]) => mocks.loggerWarn(...args),
    error: (...args: unknown[]) => mocks.loggerError(...args),
  },
}));

vi.mock("@orrix/agent-os/event-contracts", () => ({
  AuditAction: {
    APPROVAL_REQUESTED: "approval.requested",
    APPROVAL_DECIDED: "approval.decided",
  },
  SKILL_DRAFT_VERSION: "0.1.0",
  ApprovalTriggerReason: {
    SKILL_DRAFT_REVIEW: "skill_draft_review",
  },
}));

// ============================================================
// 导入被测对象
// ============================================================
import { MemoryService } from "@/lib/server/memory-service";
import { GET as listSkillDrafts } from "@/app/api/skill-drafts/route";
import { POST as approveSkillDraft } from "@/app/api/skill-drafts/[id]/approve/route";

// ============================================================
// 测试用例
// ============================================================
describe("P0-2: SKILL_AUTOLEARN_ENABLED 自学习闭环回归测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.writeAuditLog.mockResolvedValue(undefined);
    mocks.createApprovalCheckpoint.mockResolvedValue({});
    mocks.decideApprovalCheckpoint.mockResolvedValue({});
    mocks.loggerWarn.mockClear();
    mocks.loggerError.mockClear();
  });

  it("recordSkillDraftTrigger 应生成 sld- 前缀 ID + 创建 ApprovalCheckpoint + 写审计", async () => {
    mocks.learnedSkillDraftCreate.mockResolvedValue({
      skillDraftId: "sld-test-uuid-1",
      id: 1,
    });
    mocks.createApprovalCheckpoint.mockResolvedValue({});

    const draftId = await MemoryService.recordSkillDraftTrigger({
      workspaceId: "ws-test-1",
      sourceSkillId: "skill-1",
      trigger: "技能执行失败:LLM_TIMEOUT",
      proposedContent: JSON.stringify({ suggestion: "优化 SKILL.md 超时提示" }),
      rationale: "测试自学习触发",
      proposedBy: "agent",
      actor: "agent-A1",
      sourceWorkflowRunId: "run-test-1",
    });

    // 诊断:输出所有 mock 调用情况(临时调试,可删除)
    // console.log("[debug] createApprovalCheckpoint calls:", mocks.createApprovalCheckpoint.mock.calls.length);
    // console.log("[debug] writeAuditLog calls:", mocks.writeAuditLog.mock.calls.length);
    // console.log("[debug] learnedSkillDraftCreate calls:", mocks.learnedSkillDraftCreate.mock.calls.length);

    expect(draftId).toBe("sld-test-uuid-1");
    expect(draftId).toMatch(/^sld-/);

    // 1. ApprovalCheckpoint 创建(acp- 前缀)— 2 个参数:input + options
    expect(mocks.createApprovalCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({
        checkpointId: expect.stringMatching(/^acp-/),
        workspaceId: "ws-test-1",
        triggerReason: "skill_draft_review",
        riskLevel: "medium",
        automationLevel: "L2",
      }),
      expect.objectContaining({
        writeAuditLog: expect.any(Function),
      }),
    );

    // 2. LearnedSkillDraft 写入 pending_review
    expect(mocks.learnedSkillDraftCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          skillDraftId: expect.stringMatching(/^sld-/),
          workspaceId: "ws-test-1",
          sourceSkillId: "skill-1",
          status: "pending_review",
          approvalCheckpointId: expect.stringMatching(/^acp-/),
        }),
      }),
    );

    // 3. AuditLog 写 skill.draft.trigger — targetId 是动态生成的 skillDraftId
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "agent-A1",
        action: "skill.draft.trigger",
        targetType: "learned_skill_draft",
        targetId: expect.stringMatching(/^sld-/),
        workspaceId: "ws-test-1",
        workflowRunId: "run-test-1",
      }),
    );
  });

  it("/api/skill-drafts GET 应返回该 workspace 的 draft 列表 + 分组统计", async () => {
    mocks.learnedSkillDraftFindMany.mockResolvedValue([
      {
        skillDraftId: "sld-1",
        sourceSkillId: "skill-1",
        sourceWorkflowRunId: "run-1",
        proposedBy: "agent",
        trigger: "技能执行失败",
        rationale: "测试",
        status: "pending_review",
        approvalCheckpointId: "acp-1",
        createdAt: new Date("2026-07-26T00:00:00Z"),
        updatedAt: new Date("2026-07-26T00:00:00Z"),
      },
    ]);
    mocks.learnedSkillDraftGroupBy.mockResolvedValue([
      { status: "pending_review", _count: { id: 1 } },
    ]);

    const req = new Request("http://localhost/api/skill-drafts?limit=10", {
      method: "GET",
    });
    const res = await listSkillDrafts(req, {
      params: Promise.resolve({}),
      workspaceId: "ws-test-1",
      userId: "test-user-1",
      role: "ADMIN",
    } as any);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.drafts).toHaveLength(1);
    expect(body.data.drafts[0].skillDraftId).toBe("sld-1");
    expect(body.data.stats.pending_review).toBe(1);
    expect(body.data.contractVersion).toBe("0.1.0");
  });

  it("/api/skill-drafts/{id}/approve 应将 pending_review 升级为 approved + 写审计", async () => {
    // 1. findUnique 返回 pending_review 状态的 draft
    mocks.learnedSkillDraftFindUnique.mockResolvedValue({
      skillDraftId: "sld-1",
      workspaceId: "ws-test-1",
      sourceWorkflowRunId: "run-1",
      approvalCheckpointId: "acp-1",
      status: "pending_review",
      trigger: "技能执行失败:LLM_TIMEOUT",
    });

    // 2. update 返回 approved 状态
    mocks.learnedSkillDraftUpdate.mockResolvedValue({
      skillDraftId: "sld-1",
      status: "approved",
      reviewedBy: "test-user-1",
      reviewedAt: new Date("2026-07-26T00:00:00Z"),
    });

    // 3. auditLogFindFirst 返回自己发起的(MEMBER 跨人防御用,ADMIN 豁免)
    mocks.auditLogFindFirst.mockResolvedValue({ actor: "test-user-1" });

    const req = new Request("http://localhost/api/skill-drafts/sld-1/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true, comment: "测试审批通过" }),
    });
    const res = await approveSkillDraft(
      req,
      {
        params: Promise.resolve({ id: "sld-1" }),
        workspaceId: "ws-test-1",
        userId: "test-user-1",
        role: "ADMIN",
      } as any,
      { params: Promise.resolve({ id: "sld-1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.status).toBe("approved");
    expect(body.data.reviewedBy).toBe("test-user-1");

    // 验证 update 被调用,状态改为 approved
    expect(mocks.learnedSkillDraftUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { skillDraftId: "sld-1" },
        data: expect.objectContaining({
          status: "approved",
          reviewedBy: "test-user-1",
        }),
      }),
    );

    // 验证 AuditLog 写 skill.draft.approved
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "test-user-1",
        action: "skill.draft.approved",
        targetType: "learned_skill_draft",
        targetId: "sld-1",
        workspaceId: "ws-test-1",
        workflowRunId: "run-1",
      }),
    );
  });

  it("跨 workspace 误批应返回 403(§6.4 RBAC 防御)", async () => {
    mocks.learnedSkillDraftFindUnique.mockResolvedValue({
      skillDraftId: "sld-1",
      workspaceId: "ws-OTHER", // 不属于当前 workspace
      approvalCheckpointId: "acp-1",
      status: "pending_review",
      trigger: "test",
    });

    const req = new Request("http://localhost/api/skill-drafts/sld-1/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    const res = await approveSkillDraft(
      req,
      {
        params: Promise.resolve({ id: "sld-1" }),
        workspaceId: "ws-test-1", // 当前 workspace
        userId: "test-user-1",
        role: "ADMIN",
      } as any,
      { params: Promise.resolve({ id: "sld-1" }) },
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("Forbidden");
    expect(body.error).toContain("workspace");

    // 关键:不应调用 update
    expect(mocks.learnedSkillDraftUpdate).not.toHaveBeenCalled();
  });

  it("已 approved 的 draft 再次审批应返回 200(幂等)", async () => {
    mocks.learnedSkillDraftFindUnique.mockResolvedValue({
      skillDraftId: "sld-1",
      workspaceId: "ws-test-1",
      approvalCheckpointId: "acp-1",
      status: "approved", // 已审批
      trigger: "test",
    });

    const req = new Request("http://localhost/api/skill-drafts/sld-1/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    const res = await approveSkillDraft(
      req,
      {
        params: Promise.resolve({ id: "sld-1" }),
        workspaceId: "ws-test-1",
        userId: "test-user-1",
        role: "ADMIN",
      } as any,
      { params: Promise.resolve({ id: "sld-1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.message).toContain("幂等");

    // 不应再次 update
    expect(mocks.learnedSkillDraftUpdate).not.toHaveBeenCalled();
  });

  it("已 rejected 的 draft 不可再 approve,返回 409", async () => {
    mocks.learnedSkillDraftFindUnique.mockResolvedValue({
      skillDraftId: "sld-1",
      workspaceId: "ws-test-1",
      approvalCheckpointId: "acp-1",
      status: "rejected",
      trigger: "test",
    });

    const req = new Request("http://localhost/api/skill-drafts/sld-1/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    const res = await approveSkillDraft(
      req,
      {
        params: Promise.resolve({ id: "sld-1" }),
        workspaceId: "ws-test-1",
        userId: "test-user-1",
        role: "ADMIN",
      } as any,
      { params: Promise.resolve({ id: "sld-1" }) },
    );

    expect(res.status).toBe(409);
  });
});
