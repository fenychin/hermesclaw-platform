/**
 * P0-4 红测试：验证 applyProposalChangesIfAny 补齐 Skill.usedByAgents 同步
 *
 * 背景（2026-07-07 审查发现）：
 *   - applyProposalChangesIfAny 历史上仅更新 Agent.bindSkills + SkillBinding 表，
 *     不更新 Skill.usedByAgents JSON 字段，导致正反向路径不对称：
 *     rollback.ts:447-491 在回滚时会更新 usedByAgents，但提案应用时不更新。
 *   - 这导致审批通过后 Skill.usedByAgents 永远为空，但回滚后会被清理，形成数据不一致。
 *
 * 本测试自证：提案应用后，受影响的 Skill.usedByAgents 字段被正确重建，
 * 以 SkillBinding 表为真相源，包含所有引用该 skillId 的 agentId。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { applyProposalChangesIfAny, serializeProposal } from "../harness-proposal-service";

// 提案时效性守卫 mock：本文件聚焦 P0-4 应用行为，默认放行
vi.mock("@/lib/server/harness/proposal-currency", () => ({
  checkProposalCurrency: vi.fn().mockResolvedValue({ applicable: true }),
}));

// Mock prisma（applyProposalChangesIfAny 接收 tx 参数，直接 mock tx 对象）
function createMockTx() {
  const mockFindUnique = vi.fn();
  const mockAgentUpdate = vi.fn().mockResolvedValue({});
  const mockSkillBindingFindMany = vi.fn().mockResolvedValue([]);
  const mockSkillBindingDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
  const mockSkillBindingCreate = vi.fn().mockResolvedValue({});
  const mockSkillUpdate = vi.fn().mockResolvedValue({});

  const tx = {
    harnessProposal: {
      findUnique: mockFindUnique,
    },
    agent: {
      update: mockAgentUpdate,
    },
    skillBinding: {
      findMany: mockSkillBindingFindMany,
      deleteMany: mockSkillBindingDeleteMany,
      create: mockSkillBindingCreate,
    },
    skill: {
      update: mockSkillUpdate,
    },
  };

  return {
    tx,
    mockFindUnique,
    mockAgentUpdate,
    mockSkillBindingFindMany,
    mockSkillBindingDeleteMany,
    mockSkillBindingCreate,
    mockSkillUpdate,
  };
}

describe("applyProposalChangesIfAny - P0-4 Skill.usedByAgents 同步验证", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("提案应用后同步更新 Skill.usedByAgents（以 SkillBinding 表为真相源）", async () => {
    const ctx = createMockTx();

    // 模拟提案：agent-1 绑定 skill-A 和 skill-B
    ctx.mockFindUnique.mockResolvedValue({
      id: "proposal-1",
      workspaceId: "ws-1",
      proposedChange: {
        targetComponent: "skill_binding",
        agentId: "agent-1",
        skillBindings: ["skill-A", "skill-B"],
      },
    });

    // 模拟现有 SkillBinding（旧绑定）：agent-1 已绑定 skill-A（将被保留），skill-C（将被删除）
    // Set 迭代顺序 = 插入顺序 = [skill-A, skill-C] ∪ [skill-A, skill-B] → {skill-A, skill-C, skill-B}
    // 所以 mockResolvedValueOnce 消费顺序为：skill-A → skill-C → skill-B
    ctx.mockSkillBindingFindMany
      // 第一次调用：收集受影响的 skillId（旧绑定）
      .mockResolvedValueOnce([{ skillId: "skill-A" }, { skillId: "skill-C" }])
      // 后续调用：重建 usedByAgents 时反查每个 skillId 的所有绑定
      // skill-A（Set 第 1 个）：被 agent-1 和 agent-2 引用
      .mockResolvedValueOnce([{ agentId: "agent-1" }, { agentId: "agent-2" }])
      // skill-C（Set 第 2 个）：被删除后不再有绑定（agent-1 的旧绑定被删，无其他 agent 引用）
      .mockResolvedValueOnce([])
      // skill-B（Set 第 3 个）：仅被 agent-1 引用
      .mockResolvedValueOnce([{ agentId: "agent-1" }]);

    await applyProposalChangesIfAny("proposal-1", ctx.tx);

    // 验证 Agent.bindSkills 被更新
    expect(ctx.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindSkills: JSON.stringify(["skill-A", "skill-B"]) },
    });

    // 验证旧 SkillBinding 被删除
    expect(ctx.mockSkillBindingDeleteMany).toHaveBeenCalledWith({
      where: { agentId: "agent-1" },
    });

    // 验证新 SkillBinding 被创建（2 个：skill-A + skill-B）
    expect(ctx.mockSkillBindingCreate).toHaveBeenCalledTimes(2);
    expect(ctx.mockSkillBindingCreate).toHaveBeenCalledWith({
      data: {
        workspaceId: "ws-1",
        agentId: "agent-1",
        skillId: "skill-A",
      },
    });
    expect(ctx.mockSkillBindingCreate).toHaveBeenCalledWith({
      data: {
        workspaceId: "ws-1",
        agentId: "agent-1",
        skillId: "skill-B",
      },
    });

    // P0-4 核心验证：Skill.usedByAgents 被同步更新
    // 受影响的 skillId 集合 = 旧绑定(skill-A, skill-C) ∪ 新绑定(skill-A, skill-B) = {skill-A, skill-B, skill-C}
    expect(ctx.mockSkillUpdate).toHaveBeenCalledTimes(3);

    // skill-A：被 agent-1 和 agent-2 引用
    expect(ctx.mockSkillUpdate).toHaveBeenCalledWith({
      where: { id: "skill-A" },
      data: { usedByAgents: JSON.stringify(["agent-1", "agent-2"]) },
    });

    // skill-B：仅被 agent-1 引用
    expect(ctx.mockSkillUpdate).toHaveBeenCalledWith({
      where: { id: "skill-B" },
      data: { usedByAgents: JSON.stringify(["agent-1"]) },
    });

    // skill-C：旧绑定被删除后无其他 agent 引用，usedByAgents 应为空数组
    expect(ctx.mockSkillUpdate).toHaveBeenCalledWith({
      where: { id: "skill-C" },
      data: { usedByAgents: JSON.stringify([]) },
    });
  });

  it("提案无 skill_binding 变更时不触发 Skill.usedByAgents 更新", async () => {
    const ctx = createMockTx();

    ctx.mockFindUnique.mockResolvedValue({
      id: "proposal-2",
      workspaceId: "ws-1",
      proposedChange: {
        targetComponent: "workflow_template", // 非 skill_binding
        agentId: "agent-1",
      },
    });

    await applyProposalChangesIfAny("proposal-2", ctx.tx);

    // 不应触发任何 Agent/SkillBinding/Skill 更新
    expect(ctx.mockAgentUpdate).not.toHaveBeenCalled();
    expect(ctx.mockSkillBindingDeleteMany).not.toHaveBeenCalled();
    expect(ctx.mockSkillBindingCreate).not.toHaveBeenCalled();
    expect(ctx.mockSkillUpdate).not.toHaveBeenCalled();
  });

  it("提案不存在时直接返回，不触发任何更新", async () => {
    const ctx = createMockTx();
    ctx.mockFindUnique.mockResolvedValue(null);

    await applyProposalChangesIfAny("nonexistent", ctx.tx);

    expect(ctx.mockAgentUpdate).not.toHaveBeenCalled();
    expect(ctx.mockSkillUpdate).not.toHaveBeenCalled();
  });

  it("提案应用时清空所有绑定（skillBindings 为空数组）时，旧绑定 Skill.usedByAgents 被清理", async () => {
    const ctx = createMockTx();

    ctx.mockFindUnique.mockResolvedValue({
      id: "proposal-3",
      workspaceId: "ws-1",
      proposedChange: {
        targetComponent: "skill_binding",
        agentId: "agent-1",
        skillBindings: [], // 清空所有绑定
      },
    });

    // 旧绑定：agent-1 绑定 skill-A
    ctx.mockSkillBindingFindMany
      .mockResolvedValueOnce([{ skillId: "skill-A" }]) // 收集旧绑定
      .mockResolvedValueOnce([]); // skill-A 重建后无绑定（agent-1 的被删，无其他 agent）

    await applyProposalChangesIfAny("proposal-3", ctx.tx);

    // 验证 Agent.bindSkills 被清空
    expect(ctx.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindSkills: JSON.stringify([]) },
    });

    // 旧 SkillBinding 被删除
    expect(ctx.mockSkillBindingDeleteMany).toHaveBeenCalledWith({
      where: { agentId: "agent-1" },
    });

    // 无新 SkillBinding 创建
    expect(ctx.mockSkillBindingCreate).not.toHaveBeenCalled();

    // P0-4 验证：skill-A 的 usedByAgents 被清理（agent-1 被移除，无其他 agent）
    expect(ctx.mockSkillUpdate).toHaveBeenCalledWith({
      where: { id: "skill-A" },
      data: { usedByAgents: JSON.stringify([]) },
    });
  });
});

/**
 * 回归测试（2026-08-26）：harness_config 提案序列化不应抛 Zod invalid_enum_value
 *
 * 背景：harness-config-propose 创建 proposedChange.targetComponent = "harness_config"，
 * 而 HarnessProposalSchema / TargetComponentSchema 枚举原先仅含六大中文组件，导致
 * GET /api/harness/proposals 在 serializeProposal 处抛错（黑屏/接口 500）。
 * 修复：TargetComponentSchema 追加 "harness_config"，此处自证不再抛错且保留原值。
 */
describe("serializeProposal - harness_config targetComponent 兼容性", () => {
  it("harness_config 提案可通过序列化且保留 targetComponent 原值", () => {
    const p = {
      id: "proposal-harness-1",
      proposalId: "HEP-123",
      workspaceId: "ws-1",
      triggeredBy: "manual",
      triggerReason: "手动调整 Harness 配置",
      problemStatement: "调整运行时 Harness 配置",
      evidence: ["手动"],
      proposedChange: {
        targetComponent: "harness_config",
        description: "整段快照变更",
        riskLevel: "medium",
        automationLevel: "L2",
        agentId: "agent-1",
        harnessConfig: { before: {}, after: {} },
      },
      requiresHumanApproval: true,
      estimatedImpact: "调整运行时参数",
      affectedAgents: JSON.stringify(["agent-1"]),
      rollbackPlan: "恢复 before 快照",
      status: "pending",
      previousSnapshot: JSON.stringify({ agentId: "agent-1" }),
      signalSnapshot: JSON.stringify({}),
      createdAt: new Date("2026-08-26T00:00:00Z"),
      updatedAt: new Date("2026-08-26T00:00:00Z"),
    };

    expect(() => serializeProposal(p)).not.toThrow();
    const serialized = serializeProposal(p);
    expect(serialized.proposedChange.targetComponent).toBe("harness_config");
  });
});
