/**
 * 修复执行器门禁与安全检查（PR-3）
 *
 * 覆盖最关键的不变量（其余由 op/审批层测试覆盖）：
 * 1. 部署形态门禁关闭时一律拒绝
 * 2. MEMBER 不得发起/应用
 * 3. finding 必须属于本工作区（防注入改目标）
 * 4. 无安全 op 时拒绝
 * 5. 风险未逐项确认时拒绝
 * 6. 审批后目标变化（指纹不一致）时拒绝
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  repairFindUnique,
  repairFindMany,
  repairUpdate,
  repairUpdateMany,
  repairCount,
  sandboxFindUnique,
  findingFindUnique,
  checkpointFindUnique,
  workspaceFindUnique,
  createCheckpoint,
  decideCheckpoint,
} = vi.hoisted(() => ({
  repairFindUnique: vi.fn(),
  repairFindMany: vi.fn(async () => []),
  repairUpdate: vi.fn(async () => ({})),
  repairUpdateMany: vi.fn(async () => ({ count: 1 })),
  repairCount: vi.fn(async () => 0),
  sandboxFindUnique: vi.fn(),
  findingFindUnique: vi.fn(),
  checkpointFindUnique: vi.fn(),
  workspaceFindUnique: vi.fn(),
  createCheckpoint: vi.fn(async () => ({ checkpointId: "acp-1" })),
  decideCheckpoint: vi.fn(async () => ({ checkpointId: "acp-1", decision: "approved" })),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    configDoctorFinding: { findUnique: findingFindUnique },
    configDoctorSandbox: { findUnique: sandboxFindUnique, create: vi.fn(), update: vi.fn() },
    configDoctorRepair: {
      findUnique: repairFindUnique,
      findMany: repairFindMany,
      create: vi.fn(),
      update: repairUpdate,
      updateMany: repairUpdateMany,
      count: repairCount,
    },
    configDoctorRepairOp: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    approvalCheckpoint: { findUnique: checkpointFindUnique },
    workspace: { findUnique: workspaceFindUnique, update: vi.fn() },
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
  },
}));

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: createCheckpoint,
  decideApprovalCheckpoint: decideCheckpoint,
  PROPOSAL_APPROVAL_EXPIRY_MS: 72 * 60 * 60 * 1000,
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS: 24 * 60 * 60 * 1000,
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async () => {}),
  createAuditEntry: vi.fn(async () => ({ auditId: "audit-1", ok: true })),
  updateAuditEntry: vi.fn(async () => {}),
}));

vi.mock("@/lib/server/approval-lease", () => ({
  verifyApprovalLease: vi.fn(async () => {}),
}));

import { applyRepair, proposeRepair, runRepairPostcheck } from "../repair-executor";
import { ConfigFaultCode } from "../fault-codes";

const ENV_KEYS = ["DEPLOYMENT_PROFILE", "BUILD_EDITION", "CONFIG_DOCTOR_DISABLED"] as const;
const ORIGINAL: Record<string, string | undefined> = {};

function enableRepair() {
  process.env.DEPLOYMENT_PROFILE = "enterprise";
  process.env.BUILD_EDITION = "enterprise";
  delete process.env.CONFIG_DOCTOR_DISABLED;
}

describe("[PR-3] proposeRepair 门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of ENV_KEYS) {
      ORIGINAL[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (ORIGINAL[k] === undefined) delete process.env[k];
      else process.env[k] = ORIGINAL[k];
    }
  });

  it("部署形态未开启 → FEATURE_DISABLED（不查库）", async () => {
    const result = await proposeRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      findingId: "cf-1",
    });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("FEATURE_DISABLED");
    expect(findingFindUnique).not.toHaveBeenCalled();
  });

  it("MEMBER → RBAC_DENIED", async () => {
    enableRepair();
    const result = await proposeRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "MEMBER",
      findingId: "cf-1",
    });
    expect(result.errorCode).toBe("RBAC_DENIED");
  });

  it("finding 不属于本工作区 → FINDING_NOT_FOUND（防跨租户/注入改目标）", async () => {
    enableRepair();
    findingFindUnique.mockResolvedValue({
      findingId: "cf-1",
      workspaceId: "ws-other",
      faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID,
    });
    const result = await proposeRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      findingId: "cf-1",
    });
    expect(result.errorCode).toBe("FINDING_NOT_FOUND");
  });

  it("没有安全 op 的故障码 → NO_OP", async () => {
    enableRepair();
    findingFindUnique.mockResolvedValue({
      findingId: "cf-1",
      workspaceId: "ws-1",
      faultCode: ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED,
      domain: "connector",
      severity: "medium",
      state: "degraded",
    });
    const result = await proposeRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      findingId: "cf-1",
    });
    expect(result.errorCode).toBe("NO_OP");
  });
});

describe("[PR-3] applyRepair 安全检查", () => {
  const baseRepair = {
    repairId: "cf-fix-1",
    sandboxId: "cf-sbx-1",
    checkpointId: "acp-1",
    workspaceId: "ws-1",
    userId: "u-1",
    opType: "memory.policy.repair",
    status: "pending",
    executionMode: "transaction",
    planFingerprint: "fingerprint-from-proposal",
    ops: [
      {
        opId: "op-1",
        seq: 1,
        opType: "memory.policy.repair",
        targetKind: "workspace",
        targetId: "ws-1",
        beforeSnapshot: { memoryPolicy: { topK: 99 } },
        afterSnapshot: { memoryPolicy: { topK: 20 } },
        compensationStrategy: "restore_before_snapshot",
        status: "pending",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of ENV_KEYS) delete process.env[k];
    enableRepair();

    repairFindUnique.mockResolvedValue(baseRepair);
    sandboxFindUnique.mockResolvedValue({
      sandboxId: "cf-sbx-1",
      workspaceId: "ws-1",
      userId: "u-1",
      status: "verified",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    checkpointFindUnique.mockResolvedValue({
      checkpointId: "acp-1",
      decision: "pending",
      inputSnapshot: {
        risks: [{ code: "POLICY_REPLACED" }, { code: "TOP_K_RESET" }],
        findingId: "cf-1",
        faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID,
      },
    });
    // 当前目标与提案时一致（指纹由 buildPlan 重算，见下方断言）
    workspaceFindUnique.mockResolvedValue({ memoryPolicy: { topK: 99 } });
    repairCount.mockResolvedValue(0);
    repairUpdateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (ORIGINAL[k] === undefined) delete process.env[k];
      else process.env[k] = ORIGINAL[k];
    }
  });

  it("confirm 不为 true → CONFIRM_REQUIRED", async () => {
    const result = await applyRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      repairId: "cf-fix-1",
      confirm: false,
      acknowledgedRisks: ["POLICY_REPLACED", "TOP_K_RESET"],
    });
    expect(result.errorCode).toBe("CONFIRM_REQUIRED");
  });

  it("风险未逐项确认 → RISK_NOT_ACKNOWLEDGED，且不应用", async () => {
    const result = await applyRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      repairId: "cf-fix-1",
      confirm: true,
      acknowledgedRisks: ["POLICY_REPLACED"],
    });
    expect(result.errorCode).toBe("RISK_NOT_ACKNOWLEDGED");
    expect(result.message).toContain("TOP_K_RESET");
    expect(repairUpdateMany).not.toHaveBeenCalled();
  });

  it("审批后目标变化（指纹不一致）→ STALE_PLAN", async () => {
    // 目标已被改为 topK=20，重算指纹必然与提案时不同
    workspaceFindUnique.mockResolvedValue({ memoryPolicy: { topK: 20 } });

    const result = await applyRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      repairId: "cf-fix-1",
      confirm: true,
      acknowledgedRisks: ["POLICY_REPLACED", "TOP_K_RESET"],
    });

    expect(result.errorCode).toBe("STALE_PLAN");
    expect(repairUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
    // 未进入应用阶段
    expect(repairUpdateMany).not.toHaveBeenCalled();
  });

  it("配额超限 → QUOTA_EXCEEDED", async () => {
    repairCount.mockResolvedValue(99);
    const result = await applyRepair({
      workspaceId: "ws-1",
      userId: "u-1",
      role: "ADMIN",
      repairId: "cf-fix-1",
      confirm: true,
      acknowledgedRisks: ["POLICY_REPLACED", "TOP_K_RESET"],
    });
    expect(result.errorCode).toBe("QUOTA_EXCEEDED");
  });
});

describe("[PR-3] runRepairPostcheck", () => {
  const promotedRepair = {
    repairId: "cf-fix-2",
    sandboxId: "cf-sbx-2",
    checkpointId: "acp-2",
    workspaceId: "ws-1",
    userId: "u-1",
    opType: "memory.policy.repair",
    status: "promoted",
    executionMode: "transaction",
    planFingerprint: "fp",
    verifyUntil: new Date(Date.now() - 60_000),
    ops: [
      {
        opId: "op-2",
        seq: 1,
        opType: "memory.policy.repair",
        targetKind: "workspace",
        targetId: "ws-1",
        beforeSnapshot: { memoryPolicy: { topK: 99 } },
        afterSnapshot: { memoryPolicy: { topK: 20 } },
        compensationStrategy: "restore_before_snapshot",
        status: "applied",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of ENV_KEYS) delete process.env[k];
    enableRepair();
    repairFindMany.mockResolvedValue([promotedRepair]);
    repairFindUnique.mockResolvedValue(promotedRepair);
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (ORIGINAL[k] === undefined) delete process.env[k];
      else process.env[k] = ORIGINAL[k];
    }
  });

  it("复检通过 → 关闭修复，不回滚", async () => {
    // verify 读到的策略合法
    workspaceFindUnique.mockResolvedValue({ memoryPolicy: { topK: 20 } });

    const summary = await runRepairPostcheck();

    expect(summary).toEqual({ scanned: 1, closed: 1, rolledBack: 0 });
    expect(repairUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "closed" }) }),
    );
    // 未触发回滚（不回写 workspace）
    expect(vi.mocked((await import("@/lib/prisma")).prisma.workspace.update)).not.toHaveBeenCalled();
  });

  it("复检回归 → 自动回滚并标记 auto_rolled_back", async () => {
    // 策略仍非法 → verify=false
    workspaceFindUnique.mockResolvedValue({ memoryPolicy: { topK: 0 } });

    const summary = await runRepairPostcheck();

    expect(summary.rolledBack).toBe(1);
    expect(repairUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "auto_rolled_back" }) }),
    );
  });

  it("无到期修复 → 什么都不做", async () => {
    repairFindMany.mockResolvedValue([]);
    const summary = await runRepairPostcheck();
    expect(summary).toEqual({ scanned: 0, closed: 0, rolledBack: 0 });
    expect(repairUpdate).not.toHaveBeenCalled();
  });
});
