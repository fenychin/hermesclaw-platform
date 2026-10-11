/**
 * [长期红线] MemoryPolicy 审批闭环回归测试（v3.44.08-dev）
 *
 * 背景（治理反转修复）：
 *   修复前 MemoryPolicyService.updatePolicy 在 topK > 30 需审批时，创建
 *   ApprovalCheckpoint 后仍无条件立即写入 Workspace.memoryPolicy——批准/拒绝
 *   均无消费者、拒绝也不回滚，审批形同虚设。
 *
 * 修复后契约：
 *   1. 需审批分支（topK > 30）：只创建检查点 + 审计，不写库，approvalStatus=pending_approval；
 *   2. 无需审批分支（topK ≤ 30）：即改即生效（行为不变）；
 *   3. applyByApproval（审批通过钩子）：从 inputSnapshot 取 newTopK/retrievalStrategy
 *      与当前策略合并落盘（保留 shortTermTtl 等未涉及字段）+ 写 memory.policy.applied 审计。
 *
 * 禁止删除或弱化断言。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryPolicyService, DEFAULT_MEMORY_POLICY } from "../memory-policy-service";
import { ApprovalTriggerReason, AuditAction } from "@orrix/agent-os/event-contracts";

const mockWorkspaceFindUnique = vi.fn();
const mockWorkspaceUpdate = vi.fn().mockResolvedValue({});
const mockCheckpointFindUnique = vi.fn();
const mockCreateCheckpoint = vi.fn().mockResolvedValue({});
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: (...args: unknown[]) => mockWorkspaceFindUnique(...args),
      update: (...args: unknown[]) => mockWorkspaceUpdate(...args),
    },
    approvalCheckpoint: {
      findUnique: (...args: unknown[]) => mockCheckpointFindUnique(...args),
    },
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: vi.fn().mockResolvedValue("system"),
}));

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (...args: unknown[]) => mockCreateCheckpoint(...args),
  PROPOSAL_APPROVAL_EXPIRY_MS: 72 * 60 * 60 * 1000,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockWorkspaceUpdate.mockResolvedValue({});
  mockCreateCheckpoint.mockResolvedValue({});
  mockWriteAuditLog.mockResolvedValue(undefined);
  // 当前策略 = 默认策略（topK 20）
  mockWorkspaceFindUnique.mockResolvedValue({
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
  });
});

describe("updatePolicy — 审批门禁与落盘时机", () => {
  it("topK=40（>30 需审批）：只建检查点不写库，返回 pending_approval", async () => {
    const result = await MemoryPolicyService.updatePolicy(
      "ws-1",
      { topK: 40 },
      "admin-1",
    );

    expect(result.approvalStatus).toBe("pending_approval");
    expect(result.approvalCheckpointId).toMatch(/^acp-/);
    // 治理红线：需审批时策略绝不能在提交瞬间写入
    expect(mockWorkspaceUpdate).not.toHaveBeenCalled();
    expect(mockCreateCheckpoint).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "memory.policy.update",
        workspaceId: "ws-1",
        detail: expect.stringContaining("待审批生效"),
      }),
    );
  });

  it("topK=20（≤30 无需审批）：即改即生效（行为不变）", async () => {
    const result = await MemoryPolicyService.updatePolicy(
      "ws-1",
      { topK: 20 },
      "admin-1",
    );

    expect(result.approvalStatus).toBe("none");
    expect(mockWorkspaceUpdate).toHaveBeenCalledTimes(1);
    expect(mockCreateCheckpoint).not.toHaveBeenCalled();
  });
});

describe("applyByApproval — 审批通过钩子落盘", () => {
  it("memory.policy.change 检查点：合并当前策略后写入 + 写 memory.policy.applied 审计", async () => {
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      triggerReason: ApprovalTriggerReason.MEMORY_POLICY_CHANGE,
      inputSnapshot: {
        previousTopK: 20,
        newTopK: 40,
        retrievalStrategy: "semantic",
        auditTraceId: "trace-1",
      },
    });

    await MemoryPolicyService.applyByApproval("acp-1", "admin-1");

    expect(mockWorkspaceUpdate).toHaveBeenCalledWith({
      where: { id: "ws-1" },
      data: {
        memoryPolicy: expect.objectContaining({
          ...DEFAULT_MEMORY_POLICY,
          topK: 40,
          retrievalStrategy: "semantic",
        }),
      },
    });
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "admin-1",
        action: AuditAction.MEMORY_POLICY_APPLIED,
        targetType: "memory_policy",
        targetId: "ws-1",
        workspaceId: "ws-1",
      }),
    );
  });

  it("triggerReason 不匹配的检查点静默返回，不写库", async () => {
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
      inputSnapshot: { newTopK: 40 },
    });

    await MemoryPolicyService.applyByApproval("acp-1", "admin-1");

    expect(mockWorkspaceUpdate).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).not.toHaveBeenCalled();
  });

  it("inputSnapshot 缺失 newTopK 时静默返回，不写库", async () => {
    mockCheckpointFindUnique.mockResolvedValue({
      workspaceId: "ws-1",
      triggerReason: ApprovalTriggerReason.MEMORY_POLICY_CHANGE,
      inputSnapshot: { previousTopK: 20 },
    });

    await MemoryPolicyService.applyByApproval("acp-1", "admin-1");

    expect(mockWorkspaceUpdate).not.toHaveBeenCalled();
  });
});
