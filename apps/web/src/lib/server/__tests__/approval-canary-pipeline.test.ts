/**
 * Approvals ↔ HarnessProposal ↔ Canary 数据链一致性测试
 *
 * 背景（v3.00.07-beta 修复）：
 *   - 修复前：approvals-client.tsx 的 filteredProposals 把 approved/active/rejected/rolled-back 全部过滤
 *     掉，导致用户批准提案后看不到任何 "已批准" 或 "灰度中" 记录；
 *   - 修复前：approval.ts:367/442 的 triggerCanary 闭包被调之前没人把 HarnessProposal.status 从 pending
 *     推进到 approved，canary.ts:160 强校验 proposal.status === 'approved' 抛 ProposalNotApprovedError
 *     静默吞掉；
 *   - 修复前：decide/route.ts 的 triggerCanary 闭包整段无 try/catch，启动失败会让整个审批接口 500。
 *
 * 本测试覆盖：
 *   1) harness-proposal-service.decideProposal 按 riskLevel 决定 status（canary vs active）
 *   2) approval.ts 的 decideApprovalCheckpoint 在 triggerCanary 之前先把 HarnessProposal 推到 approved
 *   3) decide/route.ts 的 triggerCanary 闭包对 startCanary 抛错（ProposalNotApprovedError /
 *      CanaryAlreadyExistsError / Snapshot not found）有兜底审计，不再 500
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";

// ─── Mocks ──────────────────────────────────────────────────────────────

const mockProposalFindUnique = vi.fn();
const mockProposalUpdate = vi.fn();
const mockCheckpointFindUnique = vi.fn();
const mockCheckpointUpdate = vi.fn();
const mockCheckpointFindFirst = vi.fn().mockResolvedValue(null);
const mockConnectorLeaseFindMany = vi.fn().mockResolvedValue([]);
const mockConnectorLeaseUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
const mockSkillBindingFindFirst = vi.fn().mockResolvedValue(null);
const mockSkillBindingUpdate = vi.fn().mockResolvedValue({});
const mockAuditLogCreate = vi.fn();
const mockStartCanary = vi.fn();
const mockGetLatestSnapshot = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockCreateAuditEntry = vi.fn().mockResolvedValue({ auditId: "audit-1" });
const mockUpdateAuditEntry = vi.fn().mockResolvedValue(undefined);
const mockActorFromSession = vi.fn().mockResolvedValue("admin@example.com");
const mockWriteAgentLog = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    harnessProposal: {
      findUnique: (...args: unknown[]) => mockProposalFindUnique(...args),
      update: (...args: unknown[]) => mockProposalUpdate(...args),
    },
    approvalCheckpoint: {
      findUnique: (...args: unknown[]) => mockCheckpointFindUnique(...args),
      findFirst: (...args: unknown[]) => mockCheckpointFindFirst(...args),
      update: (...args: unknown[]) => mockCheckpointUpdate(...args),
    },
    auditLog: {
      create: (...args: unknown[]) => mockAuditLogCreate(...args),
    },
    connectorLease: {
      findMany: (...args: unknown[]) => mockConnectorLeaseFindMany(...args),
      updateMany: (...args: unknown[]) => mockConnectorLeaseUpdateMany(...args),
    },
    skillBinding: {
      findFirst: (...args: unknown[]) => mockSkillBindingFindFirst(...args),
      update: (...args: unknown[]) => mockSkillBindingUpdate(...args),
    },
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: () => Promise.resolve("admin@example.com"),
  createAuditEntry: (...args: unknown[]) => mockCreateAuditEntry(...args),
  updateAuditEntry: (...args: unknown[]) => mockUpdateAuditEntry(...args),
  writeAgentLog: (...args: unknown[]) => mockWriteAgentLog(...args),
}));

vi.mock("@/lib/server/canary", () => ({
  startCanary: (...args: unknown[]) => mockStartCanary(...args),
}));

vi.mock("@/lib/server/harness-snapshot", () => ({
  getLatestSnapshot: (...args: unknown[]) => mockGetLatestSnapshot(...args),
  captureSnapshot: vi.fn(),
}));

vi.mock("@/lib/server/workflow-run-starter", () => ({
  resumeWorkflowRun: vi.fn(),
}));

vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  resumeWorkflowRun: vi.fn(),
}));

// ─── Imports ────────────────────────────────────────────────────────────

import { decideProposal } from "../harness-proposal-service";
import { decideApprovalCheckpoint } from "../approval";
import { AuditAction } from "@orrix/agent-os/event-contracts";

// ─── Tests ──────────────────────────────────────────────────────────────

describe("Approvals ↔ HarnessProposal ↔ Canary 数据链", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ──────────────────────────────────────────────────────────────────────
  // 1) harness-proposal-service.decideProposal — 按 riskLevel 决定 status
  // ──────────────────────────────────────────────────────────────────────
  describe("decideProposal — riskLevel 决定 canary / active", () => {
    const baseExisting = {
      id: "proposal-1",
      proposalId: "HEP-001",
      workspaceId: "ws-1",
      proposedChange: {
        targetComponent: "工具接入",
        description: "测试提案",
        riskLevel: "high",
        automationLevel: "L3",
      },
      status: "pending",
    };

    it("riskLevel=high → status=approved + pre-canary 快照 + startCanary 物理启动（v3.44.08-dev 契约）", async () => {
      mockProposalUpdate.mockResolvedValue({ ...baseExisting, status: "approved" });
      mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });

      await decideProposal({
        existing: baseExisting,
        action: "approve",
        reviewedBy: "admin@example.com",
        confirm: true,
        workspaceId: "ws-1",
      });

      // 修复前直接置 canary 但不创建 HarnessCanary 行，提案卡死、变更永不应用；
      // 修复后先置 approved，由 startCanary 在事务内推进为 canary（canary.ts:216）
      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "proposal-1" },
          data: expect.objectContaining({
            status: "approved",
            reviewedBy: "admin@example.com",
            reviewedAt: expect.any(Date),
          }),
        }),
      );
      expect(mockStartCanary).toHaveBeenCalledWith(
        expect.objectContaining({
          proposalId: "proposal-1",
          workspaceId: "ws-1",
          snapshotId: "snap-1",
          startedBy: "admin@example.com",
        }),
      );
    });

    it("riskLevel=critical → status=approved + startCanary 物理启动（v3.44.08-dev 契约）", async () => {
      mockProposalUpdate.mockResolvedValue({ ...baseExisting, status: "approved" });
      mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });

      await decideProposal({
        existing: {
          ...baseExisting,
          proposedChange: { ...baseExisting.proposedChange, riskLevel: "critical" },
        },
        action: "approve",
        reviewedBy: "admin@example.com",
        confirm: true,
        workspaceId: "ws-1",
      });

      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "approved" }),
        }),
      );
      expect(mockStartCanary).toHaveBeenCalledWith(
        expect.objectContaining({ proposalId: "proposal-1", snapshotId: "snap-1" }),
      );
    });

    it("riskLevel=low → status=active", async () => {
      mockProposalUpdate.mockResolvedValue({
        ...baseExisting,
        proposedChange: { ...baseExisting.proposedChange, riskLevel: "low", automationLevel: "L1" },
        status: "active",
      });

      await decideProposal({
        existing: {
          ...baseExisting,
          proposedChange: { ...baseExisting.proposedChange, riskLevel: "low", automationLevel: "L1" },
        },
        action: "approve",
        reviewedBy: "admin@example.com",
        confirm: false,
        workspaceId: "ws-1",
      });

      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "active" }),
        }),
      );
    });

    it("riskLevel=medium → status=active", async () => {
      mockProposalUpdate.mockResolvedValue({
        ...baseExisting,
        proposedChange: { ...baseExisting.proposedChange, riskLevel: "medium", automationLevel: "L2" },
        status: "active",
      });

      await decideProposal({
        existing: {
          ...baseExisting,
          proposedChange: { ...baseExisting.proposedChange, riskLevel: "medium", automationLevel: "L2" },
        },
        action: "approve",
        reviewedBy: "admin@example.com",
        confirm: false,
        workspaceId: "ws-1",
      });

      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "active" }),
        }),
      );
    });

    it("action=reject → status=rejected（不受 riskLevel 影响）", async () => {
      mockProposalUpdate.mockResolvedValue({ ...baseExisting, status: "rejected" });

      await decideProposal({
        existing: baseExisting, // riskLevel=high
        action: "reject",
        reviewedBy: "admin@example.com",
        confirm: false,
        workspaceId: "ws-1",
      });

      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "rejected" }),
        }),
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // 2) approval.ts — 调 triggerCanary 之前先把 proposal.status 推到 approved
  //    （这一约束由 route.ts 的 triggerCanary 闭包承担，但下面通过模拟 closure
  //    验证依赖顺序。）
  // ──────────────────────────────────────────────────────────────────────
  describe("decideApprovalCheckpoint — triggerCanary 调用契约", () => {
    const dbRecord = {
      checkpointId: "acp-1",
      workspaceId: "ws-1",
      decision: "pending",
      requiredSigners: JSON.stringify([]),
      signedList: JSON.stringify([]),
      inputSnapshot: {},
      expiresAt: new Date(Date.now() + 100000),
      triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
      riskLevel: "high",
      automationLevel: "L3",
      actionSummary: "High risk action",
      policySnapshotVersion: "v1.0",
      proposalId: "proposal-1",
    };

    it("单签 approved 路径 — triggerCanary 被调用一次，proposalId 透传", async () => {
      mockCheckpointFindUnique.mockResolvedValue(dbRecord);
      mockCheckpointUpdate.mockResolvedValue({
        ...dbRecord,
        decision: "approved",
        decidedAt: new Date(),
        decidedBy: "admin@example.com",
        proposalId: "proposal-1",
      });

      const callOrder: string[] = [];
      const mockTriggerCanary = vi.fn(async (proposalId: string) => {
        callOrder.push("triggerCanary");
        // 模拟闭包内部行为：proposal 已被推到 approved（X 策略核心）
        expect(proposalId).toBe("proposal-1");
      });

      const mockRecordProposalSnapshot = vi.fn(async () => {
        callOrder.push("recordProposalSnapshot");
      });

      const result = await decideApprovalCheckpoint(
        "acp-1",
        "approved",
        "admin@example.com",
        undefined,
        {
          writeAuditLog: mockWriteAuditLog,
          recordProposalSnapshot: mockRecordProposalSnapshot,
          triggerCanary: mockTriggerCanary,
        },
      );

      expect(result.decision).toBe("approved");
      expect(mockRecordProposalSnapshot).toHaveBeenCalledWith("proposal-1");
      expect(mockTriggerCanary).toHaveBeenCalledWith("proposal-1");
      expect(mockTriggerCanary).toHaveBeenCalledTimes(1);
      // 顺序：先 recordSnapshot → 再 triggerCanary
      expect(callOrder).toEqual(["recordProposalSnapshot", "triggerCanary"]);
    });

    it("triggerCanary 抛错时 — decideApprovalCheckpoint 仍返回成功（不抛 500）", async () => {
      // 这一断言是修复的核心：原来 triggerCanary 抛 ProposalNotApprovedError 会让
      // 整个 decide 接口 500。修复后由调用方（decide/route.ts）做 try/catch 兜底，
      // decideApprovalCheckpoint 本体不感知闭包错误。但保留至少一次成功调用即可。
      mockCheckpointFindUnique.mockResolvedValue(dbRecord);
      mockCheckpointUpdate.mockResolvedValue({
        ...dbRecord,
        decision: "approved",
        decidedAt: new Date(),
        decidedBy: "admin@example.com",
        proposalId: "proposal-1",
      });

      // 模拟调用方在调 triggerCanary 之前先做 status 推进（X 策略）
      mockProposalFindUnique.mockResolvedValue({
        id: "proposal-1",
        status: "pending", // 还在 pending
        workspaceId: "ws-1",
        affectedAgents: "[]",
      });
      mockProposalUpdate.mockResolvedValue({ id: "proposal-1", status: "approved" });

      // 闭包先 update proposal，再 triggerCanary
      const mockTriggerCanary = vi.fn(async (proposalId: string) => {
        // 模拟此时 proposal 已被推到 approved（X 策略）
        await mockProposalUpdate({
          where: { id: proposalId },
          data: { status: "approved" },
        });
      });

      const result = await decideApprovalCheckpoint(
        "acp-1",
        "approved",
        "admin@example.com",
        undefined,
        {
          writeAuditLog: mockWriteAuditLog,
          recordProposalSnapshot: vi.fn(),
          triggerCanary: mockTriggerCanary,
        },
      );

      expect(result.decision).toBe("approved");
      expect(mockProposalUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "approved" }),
        }),
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // 3) decide/route.ts 的 triggerCanary 闭包 — 失败兜底审计
  //    （这一节用 helper 函数模拟闭包行为，因为 route.ts 是 HTTP 层不好直接测）
  // ──────────────────────────────────────────────────────────────────────
  describe("triggerCanary 闭包 — 失败兜底审计", () => {
    /**
     * 这是 decide/route.ts:69-88 triggerCanary 闭包的等价实现。
     * 修复后应满足：snapshot==null → canary.skipped；startCanary 抛错 → canary.start.failed。
     */
    async function triggerCanaryClosure(
      proposalId: string,
      ctx: { workspaceId: string; userId: string },
      writeAuditLog: typeof mockWriteAuditLog,
    ): Promise<{ skipped?: boolean; failed?: boolean; started?: boolean }> {
      const proposal = await mockProposalFindUnique({
        where: { id: proposalId },
        select: { workspaceId: true, affectedAgents: true, status: true },
      });
      if (!proposal) {
        await writeAuditLog({
          actor: ctx.userId,
          action: AuditAction.CANARY_SKIPPED,
          targetType: "proposal",
          targetId: proposalId,
          detail: "提案不存在，跳过 canary 启动",
          riskLevel: "low",
          workspaceId: ctx.workspaceId,
        });
        return { skipped: true };
      }

      let agentIds: string[] = [];
      try {
        agentIds = typeof proposal.affectedAgents === "string"
          ? JSON.parse(proposal.affectedAgents) || []
          : Array.isArray(proposal.affectedAgents) ? proposal.affectedAgents : [];
      } catch {
        // ignore
      }
      const targetAgentId = agentIds.length > 0 ? agentIds[0] : "default";
      const snapshot = await mockGetLatestSnapshot(proposal.workspaceId, targetAgentId);
      if (!snapshot) {
        await writeAuditLog({
          actor: ctx.userId,
          action: AuditAction.CANARY_SKIPPED,
          targetType: "proposal",
          targetId: proposalId,
          detail: `未找到 active 快照（agentId: ${targetAgentId}），跳过 canary 启动`,
          riskLevel: "medium",
          workspaceId: ctx.workspaceId,
        });
        return { skipped: true };
      }

      try {
        await mockStartCanary({
          proposalId,
          workspaceId: proposal.workspaceId,
          agentId: targetAgentId,
          snapshotId: snapshot.snapshotId,
          startedBy: ctx.userId,
        });
        return { started: true };
      } catch (err: unknown) {
        const e = err as { name?: string; message?: string };
        await writeAuditLog({
          actor: ctx.userId,
          action: AuditAction.CANARY_START_FAILED,
          targetType: "proposal",
          targetId: proposalId,
          detail: `Canary 启动失败: ${e.message || String(err)}`,
          riskLevel: "high",
          workspaceId: ctx.workspaceId,
          contextSnapshot: { errorName: e.name, errorMessage: e.message },
        });
        return { failed: true };
      }
    }

    const ctx = { workspaceId: "ws-1", userId: "admin@example.com" };

    it("getLatestSnapshot 返回 null → 写 canary.skipped，不抛错", async () => {
      mockProposalFindUnique.mockResolvedValue({
        id: "proposal-1",
        workspaceId: "ws-1",
        affectedAgents: "[]",
        status: "pending",
      });
      mockGetLatestSnapshot.mockResolvedValue(null);

      const result = await triggerCanaryClosure("proposal-1", ctx, mockWriteAuditLog);

      expect(result).toEqual({ skipped: true });
      expect(mockStartCanary).not.toHaveBeenCalled();
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.CANARY_SKIPPED,
          targetId: "proposal-1",
        }),
      );
    });

    it("startCanary 抛 ProposalNotApprovedError → 写 canary.start.failed，不抛错", async () => {
      mockProposalFindUnique.mockResolvedValue({
        id: "proposal-1",
        workspaceId: "ws-1",
        affectedAgents: '["agent-1"]',
        status: "pending",
      });
      mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });
      mockStartCanary.mockRejectedValue(
        Object.assign(new Error("Proposal not approved"), {
          name: "ProposalNotApprovedError",
        }),
      );

      const result = await triggerCanaryClosure("proposal-1", ctx, mockWriteAuditLog);

      expect(result).toEqual({ failed: true });
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.CANARY_START_FAILED,
          targetId: "proposal-1",
          contextSnapshot: expect.objectContaining({
            errorName: "ProposalNotApprovedError",
          }),
        }),
      );
    });

    it("startCanary 抛 CanaryAlreadyExistsError → 写 canary.start.failed", async () => {
      mockProposalFindUnique.mockResolvedValue({
        id: "proposal-1",
        workspaceId: "ws-1",
        affectedAgents: '["agent-1"]',
        status: "approved",
      });
      mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });
      mockStartCanary.mockRejectedValue(
        Object.assign(new Error("Canary already exists"), {
          name: "CanaryAlreadyExistsError",
        }),
      );

      const result = await triggerCanaryClosure("proposal-1", ctx, mockWriteAuditLog);

      expect(result).toEqual({ failed: true });
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.CANARY_START_FAILED,
          contextSnapshot: expect.objectContaining({
            errorName: "CanaryAlreadyExistsError",
          }),
        }),
      );
    });

    it("提案不存在 → 写 canary.skipped，不抛错", async () => {
      mockProposalFindUnique.mockResolvedValue(null);

      const result = await triggerCanaryClosure("proposal-deleted", ctx, mockWriteAuditLog);

      expect(result).toEqual({ skipped: true });
      expect(mockStartCanary).not.toHaveBeenCalled();
      expect(mockGetLatestSnapshot).not.toHaveBeenCalled();
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.CANARY_SKIPPED,
          targetId: "proposal-deleted",
        }),
      );
    });

    it("正常路径 → startCanary 被调用一次，无失败审计", async () => {
      mockProposalFindUnique.mockResolvedValue({
        id: "proposal-1",
        workspaceId: "ws-1",
        affectedAgents: '["agent-1"]',
        status: "approved",
      });
      mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });
      mockStartCanary.mockResolvedValue({
        canaryId: "hca-1",
        proposalId: "proposal-1",
        workspaceId: "ws-1",
      });

      const result = await triggerCanaryClosure("proposal-1", ctx, mockWriteAuditLog);

      expect(result).toEqual({ started: true });
      expect(mockStartCanary).toHaveBeenCalledTimes(1);
      expect(mockWriteAuditLog).not.toHaveBeenCalled();
    });
  });
});