/**
 * 修复 op 白名单（PR-3）
 *
 * 红线：
 * 1. 目标态由服务端决定（DEFAULT_MEMORY_POLICY），不受任何外部 payload 影响
 * 2. 指纹稳定：同一配置多次计算结果一致；配置变化则指纹变化
 * 3. 校验能拦住越界候选
 * 4. 只有白名单 op 存在；凭据类 op 不存在
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: { findUnique: vi.fn(), update: vi.fn() },
    industryPackInstallation: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import { DEFAULT_MEMORY_POLICY } from "@/lib/server/memory-policy-service";
import { ConfigFaultCode } from "../fault-codes";
import {
  REPAIR_OPS,
  computePlanFingerprint,
  findOpForFaultCode,
  getRepairOp,
  hasRepairOp,
} from "../repair-ops";

const ctx = {
  workspaceId: "ws-1",
  userId: "user-1",
  finding: {
    findingId: "cf-1",
    faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID,
    domain: "memory",
    severity: "high",
    state: "degraded",
  },
};

describe("[PR-3] repair-ops 注册表", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      memoryPolicy: { topK: 99, shortTermTtl: 1, midTermTtl: 1 },
    } as never);
  });

  it("v1 只注册两个 op，且不含凭据类 op", () => {
    expect(Object.keys(REPAIR_OPS).sort()).toEqual([
      "memory.policy.repair",
      "pack.retry_install",
    ]);
    // 凭据/密钥类 op 必须不存在
    for (const key of Object.keys(REPAIR_OPS)) {
      expect(key).not.toMatch(/credential|secret|token|password|key/i);
    }
  });

  it("按故障码能反查到 op；未知故障码返回 undefined", () => {
    expect(findOpForFaultCode(ConfigFaultCode.MEMORY_POLICY_INVALID)?.opType).toBe(
      "memory.policy.repair",
    );
    expect(findOpForFaultCode(ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED)).toBeUndefined();
    expect(hasRepairOp(ConfigFaultCode.MEMORY_POLICY_INVALID)).toBe(true);
  });

  it("buildPlan：目标态 = DEFAULT_MEMORY_POLICY，与当前值无关", async () => {
    const op = getRepairOp("memory.policy.repair")!;
    const plan = await op.buildPlan(ctx);

    const after = plan.afterSnapshot.memoryPolicy as typeof DEFAULT_MEMORY_POLICY;
    expect(after.topK).toBe(DEFAULT_MEMORY_POLICY.topK);
    expect(after.retrievalStrategy).toBe(DEFAULT_MEMORY_POLICY.retrievalStrategy);

    const before = plan.beforeSnapshot.memoryPolicy as { topK: number };
    expect(before.topK).toBe(99);

    expect(plan.executionMode).toBe("transaction");
    expect(plan.targetId).toBe("ws-1");
    expect(plan.riskLevel).toBe("medium");
    // 必须声明风险项供用户逐项确认
    expect(plan.risks.map((r) => r.code)).toEqual(["POLICY_REPLACED", "TOP_K_RESET"]);
  });

  it("validate：候选越界/缺字段被拦住", async () => {
    const op = getRepairOp("memory.policy.repair")!;
    const plan = await op.buildPlan(ctx);

    expect(op.validate(plan)).toEqual([]);

    const broken = {
      ...plan,
      afterSnapshot: { memoryPolicy: { ...DEFAULT_MEMORY_POLICY, topK: 0 } },
    };
    expect(op.validate(broken).length).toBeGreaterThan(0);

    const missing = { ...plan, afterSnapshot: {} };
    expect(op.validate(missing).length).toBeGreaterThan(0);
  });

  it("指纹稳定且对配置变化敏感", () => {
    const base = { workspaceId: "ws-1", opType: "memory.policy.repair", targetId: "ws-1" };
    const a = computePlanFingerprint({ ...base, beforeSnapshot: { memoryPolicy: { topK: 99, a: 1 } } });
    const b = computePlanFingerprint({ ...base, beforeSnapshot: { memoryPolicy: { a: 1, topK: 99 } } });
    const c = computePlanFingerprint({ ...base, beforeSnapshot: { memoryPolicy: { topK: 20, a: 1 } } });

    // 键序不同但内容相同 → 同指纹
    expect(a).toBe(b);
    // 内容变化 → 指纹变化
    expect(a).not.toBe(c);
  });
});

describe("[PR-3] pack.retry_install", () => {
  const packCtx = {
    workspaceId: "ws-1",
    userId: "user-1",
    finding: {
      findingId: "cf-2",
      faultCode: ConfigFaultCode.PACK_INSTALL_FAILED,
      domain: "industry_pack",
      severity: "high",
      state: "degraded",
      targetId: "inst-1",
    },
  };

  const failedRecord = {
    id: "inst-1",
    workspaceId: "ws-1",
    packId: "foreign-trade",
    packVersion: "3.2.1",
    status: "failed",
    errorMessage: "dependency missing",
    manifest: { packId: "foreign-trade", version: "3.2.1", name: "外贸包" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.industryPackInstallation.findUnique).mockResolvedValue(failedRecord as never);
  });

  it("按 finding.targetId 定位失败记录；目标态冻结 manifest 快照", async () => {
    const op = getRepairOp("pack.retry_install")!;
    const plan = await op.buildPlan(packCtx);

    expect(prisma.industryPackInstallation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "inst-1" } }),
    );
    expect(plan.executionMode).toBe("saga");
    expect(plan.riskLevel).toBe("high");
    expect(plan.targetId).toBe("inst-1");
    expect((plan.beforeSnapshot as { status: string }).status).toBe("failed");
    expect((plan.afterSnapshot as { packId: string }).packId).toBe("foreign-trade");
    expect(plan.risks.map((r) => r.code)).toEqual(["PACK_REINSTALL", "CAPABILITY_REGISTERED"]);
  });

  it("缺少 targetId → 构建计划失败（不猜测目标）", async () => {
    const op = getRepairOp("pack.retry_install")!;
    await expect(
      op.buildPlan({ ...packCtx, finding: { ...packCtx.finding, targetId: null } }),
    ).rejects.toThrow(/缺少失败的安装记录/);
  });

  it("非 failed 状态 → 拒绝重试", async () => {
    vi.mocked(prisma.industryPackInstallation.findUnique).mockResolvedValue({
      ...failedRecord,
      status: "installed",
    } as never);
    const op = getRepairOp("pack.retry_install")!;
    await expect(op.buildPlan(packCtx)).rejects.toThrow(/仅 failed 可重试/);
  });

  it("跨工作区记录 → 拒绝", async () => {
    vi.mocked(prisma.industryPackInstallation.findUnique).mockResolvedValue({
      ...failedRecord,
      workspaceId: "ws-other",
    } as never);
    const op = getRepairOp("pack.retry_install")!;
    await expect(op.buildPlan(packCtx)).rejects.toThrow(/不属于当前工作区/);
  });

  it("validate 拦住 manifest 与 packId 不一致的候选", async () => {
    const op = getRepairOp("pack.retry_install")!;
    const plan = await op.buildPlan(packCtx);
    expect(op.validate(plan)).toEqual([]);

    const mismatched = {
      ...plan,
      afterSnapshot: {
        ...(plan.afterSnapshot as Record<string, unknown>),
        manifest: { packId: "another-pack" },
      },
    };
    expect(op.validate(mismatched).length).toBeGreaterThan(0);
  });
});
