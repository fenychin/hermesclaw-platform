/**
 * [长期红线] PATCH 审批路径「批准 → 应用」联动回归测试（v3.44.08-dev）
 *
 * 背景（与连接器绑定断点同源的第二处 P0 断链）：
 *   前端审批详情页（reviewProposal）走 PATCH /api/harness/proposals/[id] → decideProposal。
 *   修复前该路径只推进 HarnessProposal.status：
 *     - low/medium → active：不调 applyProposalChangesIfAny，变更永不落地；
 *     - high/critical → canary：不创建 HarnessCanary 行（startCanary 校验 approved），
 *       巡检只扫 running canary → 永不晋级 → 变更永不应用；
 *     - 不联动关联 ApprovalCheckpoint → 检查点悬挂 72h 后 expired，技能绑定腿同样断裂。
 *
 * 本测试锁定 linkProposalDecisionToApply 的行为契约。禁止删除或弱化断言。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { HarnessProposal } from "@/generated/prisma-v3/client";
import { decideProposal } from "../harness-proposal-service";

// ────────────────────────── mocks ──────────────────────────
const mockProposalUpdate = vi.fn();
const mockCheckpointFindFirst = vi.fn();
const mockTransaction = vi.fn();
const mockDecideCheckpoint = vi.fn().mockResolvedValue({});
const mockStartCanary = vi.fn().mockResolvedValue({ canaryId: "hca-1" });
const mockCaptureSnapshot = vi.fn().mockResolvedValue({});
const mockGetLatestSnapshot = vi.fn().mockResolvedValue({ snapshotId: "snap-1" });
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    harnessProposal: {
      update: (...args: unknown[]) => mockProposalUpdate(...args),
    },
    approvalCheckpoint: {
      findFirst: (...args: unknown[]) => mockCheckpointFindFirst(...args),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => mockTransaction(fn),
  },
}));

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-1" }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: vi.fn().mockResolvedValue("system"),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@orrix/agent-os/kernel", () => ({
  rollbackHarnessProposal: vi.fn(),
}));

vi.mock("@/lib/server/approval", () => ({
  decideApprovalCheckpoint: (...args: unknown[]) => mockDecideCheckpoint(...args),
}));

vi.mock("@/lib/server/canary", () => ({
  startCanary: (...args: unknown[]) => mockStartCanary(...args),
}));

// 提案时效性守卫 mock：默认可应用
vi.mock("@/lib/server/harness/proposal-currency", () => ({
  checkProposalCurrency: vi.fn().mockResolvedValue({ applicable: true }),
}));

vi.mock("@/lib/server/harness-snapshot", () => ({
  captureSnapshot: (...args: unknown[]) => mockCaptureSnapshot(...args),
  getLatestSnapshot: (...args: unknown[]) => mockGetLatestSnapshot(...args),
}));

/** 构造 applyProposalChangesIfAny 的事务面 */
function createMockTx(proposal: Record<string, unknown> | null) {
  return {
    harnessProposal: { findUnique: vi.fn().mockResolvedValue(proposal) },
    agent: {
      findUnique: vi.fn().mockResolvedValue({ bindConnectors: "[]" }),
      update: vi.fn().mockResolvedValue({}),
    },
    connector: {
      findMany: vi.fn().mockResolvedValue([{ id: "conn-1", usedByAgents: "[]" }]),
      update: vi.fn().mockResolvedValue({}),
    },
  };
}

function buildExisting(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "db-proposal-1",
    proposalId: "HEP-1",
    workspaceId: "ws-1",
    status: "draft",
    proposedChange: {
      targetComponent: "connector_policy",
      automationLevel: "L3",
      riskLevel: "medium",
      agentId: "agent-1",
      connectorBindings: ["conn-1"],
    },
    ...overrides,
  } as unknown as HarnessProposal;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDecideCheckpoint.mockResolvedValue({});
  mockStartCanary.mockResolvedValue({ canaryId: "hca-1" });
  mockCaptureSnapshot.mockResolvedValue({});
  mockGetLatestSnapshot.mockResolvedValue({ snapshotId: "snap-1" });
  mockProposalUpdate.mockImplementation((_args: unknown) =>
    Promise.resolve({ id: "db-proposal-1", proposalId: "HEP-1", workspaceId: "ws-1", affectedAgents: '["agent-1"]' }),
  );
});

describe("decideProposal — PATCH 审批路径的「批准 → 应用」联动", () => {
  it("low/medium 提案无检查点：置 active 并在事务内执行变更应用（connector_policy 落盘）", async () => {
    const tx = createMockTx({
      id: "db-proposal-1",
      workspaceId: "ws-1",
      proposedChange: {
        targetComponent: "connector_policy",
        agentId: "agent-1",
        connectorBindings: ["conn-1"],
      },
    });
    mockCheckpointFindFirst.mockResolvedValue(null);
    mockTransaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    const result = await decideProposal({
      existing: buildExisting(),
      action: "approve",
      reviewedBy: "admin-1",
      confirm: true,
      workspaceId: "ws-1",
    });

    expect(result.ok).toBe(true);
    // low/medium 直接激活
    expect(mockProposalUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "db-proposal-1" },
        data: expect.objectContaining({ status: "active" }),
      }),
    );
    // 联动应用：connector 绑定真正落盘
    expect(tx.agent.update).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindConnectors: JSON.stringify(["conn-1"]) },
    });
    expect(mockDecideCheckpoint).not.toHaveBeenCalled();
    expect(mockStartCanary).not.toHaveBeenCalled();
  });

  it("有关联 pending 检查点：交由 decideApprovalCheckpoint 统一落钩子，不再重复 apply", async () => {
    const tx = createMockTx(null);
    mockCheckpointFindFirst.mockResolvedValue({ checkpointId: "acp-1" });
    mockTransaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(tx));

    await decideProposal({
      existing: buildExisting(),
      action: "approve",
      reviewedBy: "admin-1",
      confirm: true,
      workspaceId: "ws-1",
    });

    expect(mockDecideCheckpoint).toHaveBeenCalledTimes(1);
    expect(mockDecideCheckpoint).toHaveBeenCalledWith(
      "acp-1",
      "approved",
      "admin-1",
      expect.stringContaining("HEP-1"),
      expect.objectContaining({ runL3Gate: expect.any(Function) }),
    );
    // 应用统一由检查点钩子负责，避免与 skill 腿双写
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("high 风险提案：先置 approved，捕获 pre-canary 快照并物理启动 Canary", async () => {
    mockCheckpointFindFirst.mockResolvedValue(null);

    await decideProposal({
      existing: buildExisting({
        proposedChange: {
          targetComponent: "connector_policy",
          automationLevel: "L3",
          riskLevel: "high",
          agentId: "agent-1",
          connectorBindings: ["conn-1"],
        },
      }),
      action: "approve",
      reviewedBy: "admin-1",
      confirm: true,
      workspaceId: "ws-1",
    });

    // 修复点：不再直接置 canary（startCanary 校验 approved），先 approved
    expect(mockProposalUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "approved" }),
      }),
    );
    expect(mockCaptureSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", agentId: "agent-1", proposalId: "db-proposal-1", snapshotType: "pre-canary" }),
    );
    expect(mockStartCanary).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: "db-proposal-1", workspaceId: "ws-1", agentId: "agent-1", snapshotId: "snap-1", startedBy: "admin-1" }),
    );
  });

  it("reject 且有关联 pending 检查点：联动 decideApprovalCheckpoint(rejected) 驳回技能绑定腿", async () => {
    mockCheckpointFindFirst.mockResolvedValue({ checkpointId: "acp-1" });

    const result = await decideProposal({
      existing: buildExisting(),
      action: "reject",
      reviewedBy: "admin-1",
      confirm: false,
      workspaceId: "ws-1",
    });

    expect(result.ok).toBe(true);
    expect(mockDecideCheckpoint).toHaveBeenCalledWith(
      "acp-1",
      "rejected",
      "admin-1",
      expect.any(String),
      expect.objectContaining({ runL3Gate: expect.any(Function) }),
    );
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("联动失败不阻断提案决策：返回 ok 并写 approval.link_failed 降级审计", async () => {
    mockCheckpointFindFirst.mockResolvedValue(null);
    mockTransaction.mockRejectedValue(new Error("tx failed"));

    const result = await decideProposal({
      existing: buildExisting(),
      action: "approve",
      reviewedBy: "admin-1",
      confirm: true,
      workspaceId: "ws-1",
    });

    expect(result.ok).toBe(true);
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "approval.link_failed",
        targetType: "proposal",
        targetId: "db-proposal-1",
        workspaceId: "ws-1",
      }),
    );
  });
});
