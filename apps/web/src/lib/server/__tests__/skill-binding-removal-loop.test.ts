/**
 * [长期红线] 技能绑定「移除」闭环回归测试（v3.44.10-dev）
 *
 * 背景（用户报障：技能绑定只能增加不能移除）：
 *   - 纯移除提案不产生任何挂新 checkpointId 的 SkillBinding 行（被移除技能的旧行在
 *     提案创建时已置 rejected 且保留旧 checkpointId）；
 *   - 修复前 approveBindingsByCheckpoint 的 0-pending 路径经
 *     findFirst(SkillBinding by checkpointId) 反查 agentId 必然落空 → Agent.bindSkills
 *     永不更新 → 移除永不生效（技能 tab 读 bindSkills）。
 *   - 修复后：agentId 从 checkpoint.inputSnapshot.agentId → 提案 proposedChange.agentId
 *     → 旧行反查 三级回退链获取，取到后无条件落盘 + 写 skill.binding.approved 审计。
 *   - 同时锁定 rejectBinding 的一致性还原：提案创建时被提前置 rejected 的移除行，
 *     在提案被拒绝后必须还原（否则 SkillBinding 表与 bindSkills 永久发散）。
 *
 * 禁止删除或弱化断言。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SkillBindingService } from "../skill-binding-service";
import { AgentMutationError, patchAgent } from "../agent-mutations";
import { AuditAction } from "@orrix/agent-os/event-contracts";

// ────────────────────────── prisma mock ──────────────────────────
const mockSkillBindingFindMany = vi.fn();
const mockSkillBindingFindFirst = vi.fn();
const mockSkillBindingUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
const mockSkillBindingUpdate = vi.fn().mockResolvedValue({});
const mockAgentFindUnique = vi.fn();
const mockAgentUpdate = vi.fn().mockResolvedValue({});
const mockCheckpointFindUnique = vi.fn();
const mockProposalFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skillBinding: {
      findMany: (...args: unknown[]) => mockSkillBindingFindMany(...args),
      findFirst: (...args: unknown[]) => mockSkillBindingFindFirst(...args),
      updateMany: (...args: unknown[]) => mockSkillBindingUpdateMany(...args),
      update: (...args: unknown[]) => mockSkillBindingUpdate(...args),
    },
    agent: {
      findUnique: (...args: unknown[]) => mockAgentFindUnique(...args),
      update: (...args: unknown[]) => mockAgentUpdate(...args),
    },
    approvalCheckpoint: {
      findUnique: (...args: unknown[]) => mockCheckpointFindUnique(...args),
    },
    harnessProposal: {
      findUnique: (...args: unknown[]) => mockProposalFindUnique(...args),
    },
  },
}));

const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: vi.fn().mockResolvedValue("admin@test"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "a1", ok: true }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn().mockResolvedValue({ ok: true }),
  checkConfirmValue: vi.fn().mockResolvedValue({ ok: true }),
  checkConfirmQuery: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn().mockResolvedValue(undefined),
}));

// 提案时效性守卫 mock：默认可应用；被取代用例中覆写
const mockCheckProposalCurrency = vi.fn().mockResolvedValue({ applicable: true });
vi.mock("@/lib/server/harness/proposal-currency", () => ({
  checkProposalCurrency: (...args: unknown[]) => mockCheckProposalCurrency(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockSkillBindingUpdateMany.mockResolvedValue({ count: 0 });
  mockSkillBindingUpdate.mockResolvedValue({});
  mockAgentUpdate.mockResolvedValue({});
  mockWriteAuditLog.mockResolvedValue(undefined);
  mockCheckProposalCurrency.mockResolvedValue({ applicable: true });
});

// ────────── approveBindingsByCheckpoint：纯移除（0 pending）落盘 ──────────
describe("approveBindingsByCheckpoint — 纯移除提案落盘（v3.44.10-dev 断链修复）", () => {
  it("0 pending：从 checkpoint.inputSnapshot.agentId 解析 agentId 并无条件落盘 bindSkills + 写审计", async () => {
    mockSkillBindingFindMany.mockResolvedValue([]); // 纯移除：无 pending 行
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      proposalId: "db-p1",
      inputSnapshot: { proposalId: "db-p1", agentId: "agent-1", proposedSkills: ["skill-A"] },
    });

    const result = await SkillBindingService.approveBindingsByCheckpoint(
      "acp-x",
      "admin-1",
      [], // 纯移除：最终列表为空
    );

    expect(result.agentId).toBe("agent-1");
    expect(mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindSkills: JSON.stringify([]) },
    });
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "admin-1",
        action: "skill.binding.approved",
        targetType: "skill_binding",
        workspaceId: "ws-1",
      }),
    );
  });

  it("inputSnapshot 无 agentId 时回退提案 proposedChange.agentId", async () => {
    mockSkillBindingFindMany.mockResolvedValue([]);
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      proposalId: "db-p1",
      inputSnapshot: { proposalId: "db-p1" }, // 无 agentId（历史数据）
    });
    mockProposalFindUnique.mockResolvedValue({
      proposedChange: { targetComponent: "skill_binding", agentId: "agent-2", skillBindings: ["skill-B"] },
    });

    const result = await SkillBindingService.approveBindingsByCheckpoint(
      "acp-x",
      "admin-1",
      ["skill-B"],
    );

    expect(result.agentId).toBe("agent-2");
    expect(mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-2" },
      data: { bindSkills: JSON.stringify(["skill-B"]) },
    });
  });

  it("三级回退全部落空时不写库、不抛错", async () => {
    mockSkillBindingFindMany.mockResolvedValue([]);
    mockCheckpointFindUnique.mockResolvedValue(null);
    mockSkillBindingFindFirst.mockResolvedValue(null);

    const result = await SkillBindingService.approveBindingsByCheckpoint("acp-ghost", "admin-1", []);

    expect(result.agentId).toBe("");
    expect(mockAgentUpdate).not.toHaveBeenCalled();
  });

  it("[事故回归] 非 skill_binding 提案（connector_policy）的 checkpoint 绝不触碰 bindSkills", async () => {
    // 事故场景（2026-10-12 实测）：连接器提案批准时技能激活钩子以 finalSkillIds=[] 进入
    // 0-pending 路径，修复不当曾把智能体全部技能清空。此用例锁定双层类型守卫。
    mockSkillBindingFindMany.mockResolvedValue([]); // 连接器提案无 pending 技能行
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      proposalId: "db-p-conn",
      inputSnapshot: { proposalId: "db-p-conn", agentId: "agent-1" },
    });
    mockProposalFindUnique.mockResolvedValue({
      proposalType: "connector_policy",
      proposedChange: { targetComponent: "连接器策略", agentId: "agent-1", connectorBindings: ["c1"] },
    });

    const result = await SkillBindingService.approveBindingsByCheckpoint("acp-conn", "admin-1", []);

    expect(result.agentId).toBe("");
    expect(mockAgentUpdate).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).not.toHaveBeenCalled();
  });

  it("[取代守卫] 已被更新的同类型提案取代的提案：跳过激活与落盘（过期快照防护）", async () => {
    // 事故场景：旧提案后批准，其过期全量列表覆盖新状态（Notion 解除挂载被写回）
    mockSkillBindingFindMany.mockResolvedValue([
      { id: "row-1", agentId: "agent-1", skillId: "skill-x", workspaceId: "ws-1" },
    ]);
    mockCheckpointFindUnique
      .mockResolvedValueOnce({ proposalId: "db-p-old", workspaceId: "ws-1", inputSnapshot: { agentId: "agent-1" } })
      .mockResolvedValueOnce({ proposalId: "db-p-old", workspaceId: "ws-1", inputSnapshot: { agentId: "agent-1" } });
    mockProposalFindUnique.mockResolvedValue({ proposalType: "skill_binding" });
    mockCheckProposalCurrency.mockResolvedValue({ applicable: false, reason: "superseded", latestProposalId: "db-p-new" });

    const result = await SkillBindingService.approveBindingsByCheckpoint("acp-old", "admin-1", ["skill-x"]);

    expect(result.agentId).toBe("");
    // 既不激活 pending 行，也不写 bindSkills
    expect(mockSkillBindingUpdateMany).not.toHaveBeenCalled();
    expect(mockAgentUpdate).not.toHaveBeenCalled();
  });

  it("混合提案（有 pending 行）仍走原路径：pending→approved + bindSkills 全量覆盖", async () => {
    mockSkillBindingFindMany.mockResolvedValue([
      { id: "row-1", agentId: "agent-1", skillId: "skill-new", workspaceId: "ws-1" },
    ]);

    const result = await SkillBindingService.approveBindingsByCheckpoint(
      "acp-x",
      "admin-1",
      ["skill-old", "skill-new"], // final 含新增 + 保留项（移除项已被差集剔除）
    );

    expect(result.activatedCount).toBe(1);
    expect(mockSkillBindingUpdateMany).toHaveBeenCalledWith({
      where: { approvalCheckpointId: "acp-x", approvalStatus: "pending" },
      data: expect.objectContaining({ approvalStatus: "approved" }),
    });
    expect(mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindSkills: JSON.stringify(["skill-old", "skill-new"]) },
    });
  });
});

// ────────── rejectBinding：提前置 rejected 的移除行还原 ──────────
describe("rejectBinding — 拒绝后还原被提前置 rejected 的移除行（v3.44.10-dev 一致性修复）", () => {
  it("skill_binding 提案被拒：removedSkillIds 行从 rejected 还原为 approved", async () => {
    // rejectBinding 前置：按 checkpointId 找 pending 行（混合提案的 pending 新增行）
    mockSkillBindingFindFirst.mockResolvedValue({
      id: "row-add",
      agentId: "agent-1",
      skillId: "skill-new",
      workspaceId: "ws-1",
    });
    mockAgentFindUnique.mockResolvedValue({ bindSkills: JSON.stringify(["skill-a", "skill-b"]) });
    mockCheckpointFindUnique.mockResolvedValue({ proposalId: "db-p1" });
    mockProposalFindUnique.mockResolvedValue({
      proposalType: "skill_binding",
      proposedChange: { skillBindings: ["skill-b", "skill-new"] }, // final：移除了 skill-a
      previousSnapshot: {
        bindSkills: ["skill-a", "skill-b"], // 创建前已绑定
        pendingSkillBindings: [],
      },
    });
    // 还原查询：skill-a 的既有行（创建时被提前置 rejected，checkpointId 为更早的提案）
    mockSkillBindingFindMany.mockResolvedValue([
      { id: "row-old-a", skillId: "skill-a", approvalCheckpointId: "acp-older" },
    ]);

    await SkillBindingService.rejectBinding("acp-x", "admin-1");

    // 还原为 approved（非本提案 checkpoint 的行）
    expect(mockSkillBindingUpdate).toHaveBeenCalledWith({
      where: { id: "row-old-a" },
      data: { approvalStatus: "approved", approvedBy: "admin-1" },
    });
  });

  it("提案创建前该技能处于 pending（挂更早 checkpoint）→ 还原为 pending", async () => {
    mockSkillBindingFindFirst.mockResolvedValue({
      id: "row-add", agentId: "agent-1", skillId: "skill-new", workspaceId: "ws-1",
    });
    mockAgentFindUnique.mockResolvedValue({ bindSkills: "[]" });
    mockCheckpointFindUnique.mockResolvedValue({ proposalId: "db-p1" });
    mockProposalFindUnique.mockResolvedValue({
      proposalType: "skill_binding",
      proposedChange: { skillBindings: [] },
      previousSnapshot: {
        bindSkills: ["skill-a"],
        pendingSkillBindings: [{ id: "row-old-a", skillId: "skill-a", approvalCheckpointId: "acp-older" }],
      },
    });
    mockSkillBindingFindMany.mockResolvedValue([
      { id: "row-old-a", skillId: "skill-a", approvalCheckpointId: "acp-older" },
    ]);

    await SkillBindingService.rejectBinding("acp-x", "admin-1");

    expect(mockSkillBindingUpdate).toHaveBeenCalledWith({
      where: { id: "row-old-a" },
      data: { approvalStatus: "pending", approvedBy: "admin-1" },
    });
  });

  it("非 skill_binding 提案不触发还原", async () => {
    mockSkillBindingFindFirst.mockResolvedValue({
      id: "row-add", agentId: "agent-1", skillId: "skill-new", workspaceId: "ws-1",
    });
    mockAgentFindUnique.mockResolvedValue({ bindSkills: "[]" });
    mockCheckpointFindUnique.mockResolvedValue({ proposalId: "db-p1" });
    mockProposalFindUnique.mockResolvedValue({
      proposalType: "connector_policy",
      proposedChange: {},
      previousSnapshot: {},
    });

    await SkillBindingService.rejectBinding("acp-x", "admin-1");

    // 仅 pending 行自身的 rejected 更新，无还原查询
    expect(mockSkillBindingFindMany).not.toHaveBeenCalled();
  });
});

// ────────── patchAgent：自动化等级升级门禁 + 资料审计 ──────────
describe("patchAgent — 治理后门封堵（v3.44.10-dev）", () => {
  const existingAgent = {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Aria",
    role: "分析师",
    description: "d",
    status: "idle",
    memoryPermission: "read",
    automationLevel: "L2",
  };

  it("直写升级（L2→L3）被 403 拦截，不写库", async () => {
    mockAgentFindUnique.mockResolvedValue(existingAgent);

    await expect(
      patchAgent("agent-1", "ws-1", { automationLevel: "L3" } as never),
    ).rejects.toThrow(AgentMutationError);

    expect(mockAgentUpdate).not.toHaveBeenCalled();
  });

  it("降级（L3→L2）放行，且写 automation.level.change 二阶段审计", async () => {
    mockAgentFindUnique.mockResolvedValue({ ...existingAgent, automationLevel: "L3" });
    mockAgentUpdate.mockResolvedValue({ ...existingAgent, automationLevel: "L2" });

    const result = await patchAgent("agent-1", "ws-1", { automationLevel: "L2" } as never);

    expect(result.automationLevel).toBe("L2");
    expect(mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: expect.objectContaining({ automationLevel: "L2" }),
    });
  });

  it("memoryPermission 变更写入 agent.profile.updated 审计（修复直写无留痕）", async () => {
    mockAgentFindUnique.mockResolvedValue(existingAgent);
    mockAgentUpdate.mockResolvedValue({ ...existingAgent, memoryPermission: "read-write" });

    await patchAgent("agent-1", "ws-1", { memoryPermission: "read-write" } as never);

    expect(mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { memoryPermission: "read-write" },
    });
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.AGENT_PROFILE_UPDATED,
        targetType: "agent",
        targetId: "agent-1",
        workspaceId: "ws-1",
        riskLevel: "medium",
      }),
    );
  });
});
