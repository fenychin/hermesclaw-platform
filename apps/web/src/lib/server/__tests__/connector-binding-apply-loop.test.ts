/**
 * [长期红线] 连接器绑定提案「审批 → 应用」闭环回归测试（v3.44.08-dev）
 *
 * 背景（用户报障：审批通过后 Zoho Mail 等连接器永不绑定到智能体）：
 *   - createConnectorBindingProposal 只创建 HarnessProposal(proposalType=connector_policy)
 *     + ApprovalCheckpoint，proposedChange.connectorBindings 存最终绑定列表；
 *   - 修复前唯一的 applier applyProposalChangesIfAny 只有 skill_binding / harness_config
 *     两个分支，审批通过后没有任何代码写 Agent.bindConnectors —— 闭环断点。
 *
 * 本测试锁定闭环「应用」层的行为契约：
 *   1. applyConnectorBindingProposalDecision：仅对 connector_policy 提案应用，
 *      落盘 Agent.bindConnectors + 同步 Connector.usedByAgents 反向索引 + 写
 *      connector.binding.applied 审计（顶层 workspaceId/targetType/targetId 关联）；
 *   2. applyProposalChangesIfAny：connector_policy / 历史值「连接器策略」分支
 *      在 canary 晋级 / 激活路径下同样落盘（幂等）。
 *
 * 禁止删除或弱化断言。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  applyConnectorBindingProposalDecision,
  applyConnectorBindingsToAgent,
} from "../connector-binding-proposal-service";
import { applyProposalChangesIfAny } from "../harness-proposal-service";
import { AuditAction } from "@orrix/agent-os/event-contracts";

// ────────────────────────── mocks ──────────────────────────
const mockProposalFindFirst = vi.fn();
const mockTransaction = vi.fn();
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    harnessProposal: {
      findFirst: (...args: unknown[]) => mockProposalFindFirst(...args),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => mockTransaction(fn),
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
  actorFromSession: vi.fn().mockResolvedValue("system"),
}));

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: vi.fn(),
  PROPOSAL_APPROVAL_EXPIRY_MS: 72 * 60 * 60 * 1000,
}));

// 提案时效性守卫 mock：默认可应用
vi.mock("@/lib/server/harness/proposal-currency", () => ({
  checkProposalCurrency: vi.fn().mockResolvedValue({ applicable: true }),
}));

/** 构造事务 mock（applyConnectorBindingsToAgent 的 tx 面 + applyProposalChangesIfAny 的提案读取） */
function createMockTx(
  agent: { bindConnectors: string } | null,
  connectors: Array<{ id: string; usedByAgents: string }>,
  proposal: Record<string, unknown> | null = null,
) {
  const mockAgentFindUnique = vi.fn().mockResolvedValue(agent);
  const mockAgentUpdate = vi.fn().mockResolvedValue({});
  const mockConnectorFindMany = vi.fn().mockResolvedValue(connectors);
  const mockConnectorUpdate = vi.fn().mockResolvedValue({});
  const mockProposalFindUnique = vi.fn().mockResolvedValue(proposal);

  const tx = {
    harnessProposal: {
      findUnique: mockProposalFindUnique,
    },
    agent: {
      findUnique: mockAgentFindUnique,
      update: mockAgentUpdate,
    },
    connector: {
      findMany: mockConnectorFindMany,
      update: mockConnectorUpdate,
    },
  };
  return {
    tx,
    mockAgentFindUnique,
    mockAgentUpdate,
    mockConnectorFindMany,
    mockConnectorUpdate,
    mockProposalFindUnique,
  };
}

const APPROVED_CONNECTOR_PROPOSAL = {
  id: "db-proposal-1",
  proposalId: "HEP-1791120236409",
  workspaceId: "ws-user-1",
  proposalType: "connector_policy",
  status: "approved",
  proposedChange: {
    targetComponent: "连接器策略",
    description: "将智能体「外贸跟单助手」的连接器绑定修改为 2 个",
    riskLevel: "medium",
    automationLevel: "L3",
    agentId: "default:agent-006",
    connectorBindings: ["conn-zoho-mail", "conn-zoho-crm"],
    addedCount: 2,
    removedCount: 1,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockWriteAuditLog.mockResolvedValue(undefined);
});

// ────────────── applyConnectorBindingProposalDecision ──────────────
describe("applyConnectorBindingProposalDecision — 审批通过后连接器绑定落盘", () => {
  it("approved 的 connector_policy 提案：落盘 Agent.bindConnectors + 同步 usedByAgents + 写闭环审计", async () => {
    const txMock = createMockTx(
      { bindConnectors: JSON.stringify(["conn-old-1"]) },
      [
        { id: "conn-zoho-mail", usedByAgents: "[]" },
        { id: "conn-zoho-crm", usedByAgents: "[]" },
        { id: "conn-old-1", usedByAgents: JSON.stringify(["default:agent-006", "agent-9"]) },
      ],
    );
    mockProposalFindFirst.mockResolvedValue(APPROVED_CONNECTOR_PROPOSAL);
    mockTransaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(txMock.tx));

    const result = await applyConnectorBindingProposalDecision(
      "db-proposal-1",
      "ws-user-1",
      "admin-1",
    );

    expect(result.applied).toBe(true);
    expect(result.proposalId).toBe("HEP-1791120236409");

    // Agent.bindConnectors 落盘为最终列表
    expect(txMock.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "default:agent-006" },
      data: { bindConnectors: JSON.stringify(["conn-zoho-mail", "conn-zoho-crm"]) },
    });

    // 反向索引：added=2 个连接器追加 agentId；removed=1 个移除 agentId
    expect(txMock.mockConnectorFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["conn-zoho-mail", "conn-zoho-crm", "conn-old-1"] } },
      select: { id: true, usedByAgents: true },
    });
    expect(txMock.mockConnectorUpdate).toHaveBeenCalledWith({
      where: { id: "conn-zoho-mail" },
      data: { usedByAgents: JSON.stringify(["default:agent-006"]) },
    });
    expect(txMock.mockConnectorUpdate).toHaveBeenCalledWith({
      where: { id: "conn-zoho-crm" },
      data: { usedByAgents: JSON.stringify(["default:agent-006"]) },
    });
    expect(txMock.mockConnectorUpdate).toHaveBeenCalledWith({
      where: { id: "conn-old-1" },
      data: { usedByAgents: JSON.stringify(["agent-9"]) },
    });

    // 闭环审计：CONNECTOR_BINDING_APPLIED + 顶层 workspaceId/targetType/targetId（§3.5）
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "admin-1",
        action: AuditAction.CONNECTOR_BINDING_APPLIED,
        targetType: "agent",
        targetId: "default:agent-006",
        workspaceId: "ws-user-1",
      }),
    );
  });

  it("非 connector_policy 提案（如 skill_binding）不应用、不写审计", async () => {
    mockProposalFindFirst.mockResolvedValue({
      ...APPROVED_CONNECTOR_PROPOSAL,
      proposalType: "skill_binding",
    });

    const result = await applyConnectorBindingProposalDecision(
      "db-proposal-1",
      "ws-user-1",
      "admin-1",
    );

    expect(result.applied).toBe(false);
    expect(result.reason).toBe("not_connector_policy");
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).not.toHaveBeenCalled();
  });

  it("rejected / rolled_back / deprecated 状态的提案禁止应用（回滚路径负责还原）", async () => {
    for (const status of ["rejected", "rolled_back", "deprecated"]) {
      vi.clearAllMocks();
      mockProposalFindFirst.mockResolvedValue({
        ...APPROVED_CONNECTOR_PROPOSAL,
        status,
      });
      const result = await applyConnectorBindingProposalDecision(
        "db-proposal-1",
        "ws-user-1",
        "admin-1",
      );
      expect(result.applied).toBe(false);
      expect(result.reason).toBe("blocked_status");
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockWriteAuditLog).not.toHaveBeenCalled();
    }
  });

  it("payload 缺失 agentId / connectorBindings 时拒绝应用（malformed_payload）", async () => {
    mockProposalFindFirst.mockResolvedValue({
      ...APPROVED_CONNECTOR_PROPOSAL,
      proposedChange: { targetComponent: "连接器策略", description: "坏数据" },
    });

    const result = await applyConnectorBindingProposalDecision(
      "db-proposal-1",
      "ws-user-1",
      "admin-1",
    );

    expect(result.applied).toBe(false);
    expect(result.reason).toBe("malformed_payload");
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockWriteAuditLog).not.toHaveBeenCalled();
  });

  it("提案不存在时安全返回 not_found", async () => {
    mockProposalFindFirst.mockResolvedValue(null);

    const result = await applyConnectorBindingProposalDecision(
      "missing",
      "ws-user-1",
      "admin-1",
    );

    expect(result.applied).toBe(false);
    expect(result.reason).toBe("not_found");
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("proposedChange 为 JSON 字符串（历史行）时同样可解析应用", async () => {
    const txMock = createMockTx({ bindConnectors: "[]" }, [
      { id: "conn-zoho-mail", usedByAgents: "[]" },
    ]);
    mockProposalFindFirst.mockResolvedValue({
      ...APPROVED_CONNECTOR_PROPOSAL,
      proposedChange: JSON.stringify(APPROVED_CONNECTOR_PROPOSAL.proposedChange),
    });
    mockTransaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) => fn(txMock.tx));

    const result = await applyConnectorBindingProposalDecision(
      "db-proposal-1",
      "ws-user-1",
      "admin-1",
    );

    expect(result.applied).toBe(true);
    expect(txMock.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "default:agent-006" },
      data: { bindConnectors: JSON.stringify(["conn-zoho-mail", "conn-zoho-crm"]) },
    });
  });
});

// ────────────── applyConnectorBindingsToAgent（tx 层直测） ──────────────
describe("applyConnectorBindingsToAgent — 幂等落盘 + 反向索引对称同步", () => {
  it("重复应用相同列表时不再产生 connector 增量更新（幂等）", async () => {
    const txMock = createMockTx(
      { bindConnectors: JSON.stringify(["conn-a", "conn-b"]) },
      [], // affected 为空时不触发 connector.findMany
    );

    await applyConnectorBindingsToAgent(txMock.tx as never, {
      workspaceId: "ws-user-1",
      agentId: "agent-1",
      connectorIds: ["conn-a", "conn-b"],
    });

    expect(txMock.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { bindConnectors: JSON.stringify(["conn-a", "conn-b"]) },
    });
    expect(txMock.mockConnectorFindMany).not.toHaveBeenCalled();
    expect(txMock.mockConnectorUpdate).not.toHaveBeenCalled();
  });

  it("智能体不存在时抛错（调用方负责非阻断降级）", async () => {
    const txMock = createMockTx(null, []);

    await expect(
      applyConnectorBindingsToAgent(txMock.tx as never, {
        workspaceId: "ws-user-1",
        agentId: "ghost",
        connectorIds: ["conn-a"],
      }),
    ).rejects.toThrow("智能体不存在");
  });
});

// ────────────── applyProposalChangesIfAny 的 connector_policy 分支 ──────────────
describe("applyProposalChangesIfAny — connector_policy 分支（canary 晋级 / 激活路径）", () => {
  it("targetComponent=「连接器策略」（历史值）时落盘绑定 + 同步反向索引", async () => {
    const txMock = createMockTx(
      { bindConnectors: "[]" },
      [
        { id: "conn-zoho-mail", usedByAgents: "[]" },
        { id: "conn-zoho-crm", usedByAgents: "[]" },
      ],
      {
        id: "db-proposal-1",
        workspaceId: "ws-user-1",
        proposedChange: {
          targetComponent: "连接器策略",
          agentId: "default:agent-006",
          connectorBindings: ["conn-zoho-mail", "conn-zoho-crm"],
        },
      },
    );

    await applyProposalChangesIfAny("db-proposal-1", txMock.tx as never);

    expect(txMock.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "default:agent-006" },
      data: { bindConnectors: JSON.stringify(["conn-zoho-mail", "conn-zoho-crm"]) },
    });
    expect(txMock.mockConnectorUpdate).toHaveBeenCalledWith({
      where: { id: "conn-zoho-mail" },
      data: { usedByAgents: JSON.stringify(["default:agent-006"]) },
    });
    expect(txMock.mockConnectorUpdate).toHaveBeenCalledWith({
      where: { id: "conn-zoho-crm" },
      data: { usedByAgents: JSON.stringify(["default:agent-006"]) },
    });
  });

  it("targetComponent=connector_policy（规范值）时同样落盘", async () => {
    const txMock = createMockTx(
      { bindConnectors: "[]" },
      [{ id: "conn-zoho-mail", usedByAgents: "[]" }],
      {
        id: "db-proposal-1",
        workspaceId: "ws-user-1",
        proposedChange: {
          targetComponent: "connector_policy",
          agentId: "default:agent-006",
          connectorBindings: ["conn-zoho-mail", "conn-zoho-crm"],
        },
      },
    );

    await applyProposalChangesIfAny("db-proposal-1", txMock.tx as never);

    expect(txMock.mockAgentUpdate).toHaveBeenCalledWith({
      where: { id: "default:agent-006" },
      data: { bindConnectors: JSON.stringify(["conn-zoho-mail", "conn-zoho-crm"]) },
    });
  });
});
