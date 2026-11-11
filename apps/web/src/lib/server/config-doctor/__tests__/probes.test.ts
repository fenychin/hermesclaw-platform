/**
 * 六域只读探针（PR-1）
 *
 * 覆盖红线：
 * 1. **探针纯净性**：任何写方法（create/update/upsert/delete/deleteMany/updateMany）
 *    一旦被调用即抛错——探针必须零写库（P0-3）。
 * 2. 关键故障识别：记忆策略越界 / 知识卡死 / 技能缺正文 / 连接器降级 / 行业包失败。
 * 3. 瞬态判定：待审绑定、心跳陈旧标记 transient 且 repairable=false。
 * 4. 产出必须通过 strict schema（挡住"顺手带出敏感字段"）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock 会被提升到文件顶部，写方法 spy 必须用 vi.hoisted 提前创建
const { writeSpies } = vi.hoisted(() => {
  const forbidden = () => {
    throw new Error("探针禁止写库");
  };
  return {
    writeSpies: {
      create: vi.fn(forbidden),
      createMany: vi.fn(forbidden),
      update: vi.fn(forbidden),
      updateMany: vi.fn(forbidden),
      upsert: vi.fn(forbidden),
      delete: vi.fn(forbidden),
      deleteMany: vi.fn(forbidden),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: { findUnique: vi.fn(), ...writeSpies },
    memory: { count: vi.fn(), ...writeSpies },
    knowledgeAsset: { groupBy: vi.fn(), count: vi.fn(), ...writeSpies },
    skill: { count: vi.fn(), ...writeSpies },
    skillBinding: { count: vi.fn(), ...writeSpies },
    connector: { groupBy: vi.fn(), count: vi.fn(), ...writeSpies },
    industryPackInstallation: { groupBy: vi.fn(), findFirst: vi.fn(async () => null), ...writeSpies },
  },
}));

import { prisma } from "@/lib/prisma";
import { runAllProbes } from "../probes";
import { ConfigFindingSchema } from "../types";
import { ConfigFaultCode } from "../fault-codes";

const WS = "ws-test";

function mockHealthyBaseline() {
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ memoryPolicy: null } as never);
  vi.mocked(prisma.memory.count).mockResolvedValue(5);
  vi.mocked(prisma.knowledgeAsset.groupBy).mockResolvedValue([
    { status: "active", _count: { _all: 3 } },
  ] as never);
  vi.mocked(prisma.knowledgeAsset.count).mockResolvedValue(0);
  vi.mocked(prisma.skill.count).mockResolvedValue(0);
  vi.mocked(prisma.skillBinding.count).mockResolvedValue(0);
  vi.mocked(prisma.connector.groupBy).mockResolvedValue([
    { health: "healthy", _count: { _all: 2 } },
  ] as never);
  vi.mocked(prisma.connector.count).mockResolvedValue(0);
  vi.mocked(prisma.industryPackInstallation.groupBy).mockResolvedValue([
    { status: "installed", _count: { _all: 1 } },
  ] as never);
}

describe("[PR-1] 六域探针", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHealthyBaseline();
  });

  it("健康基线：无 degraded finding，且无探针失败", async () => {
    const outcomes = await runAllProbes(WS);
    expect(outcomes).toHaveLength(6);
    expect(outcomes.every((o) => !o.probeError)).toBe(true);

    const degraded = outcomes
      .flatMap((o) => o.findings)
      .filter((f) => f.state === "degraded");
    expect(degraded).toHaveLength(0);
  });

  it("记忆策略 topK 越界 → high / degraded，指向 memoryPolicy.topK", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      memoryPolicy: { topK: 99 },
    } as never);

    const outcomes = await runAllProbes(WS);
    const finding = outcomes
      .flatMap((o) => o.findings)
      .find((f) => f.faultCode === ConfigFaultCode.MEMORY_POLICY_INVALID);

    expect(finding).toBeTruthy();
    expect(finding!.severity).toBe("high");
    expect(finding!.state).toBe("degraded");
    expect(finding!.configKey).toBe("memoryPolicy.topK");
    expect(finding!.currentHint).toContain("99");
  });

  it("知识资产卡死 → medium / degraded", async () => {
    vi.mocked(prisma.knowledgeAsset.count).mockResolvedValue(2);

    const findings = (await runAllProbes(WS)).flatMap((o) => o.findings);
    const finding = findings.find((f) => f.faultCode === ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK);

    expect(finding).toBeTruthy();
    expect(finding!.severity).toBe("medium");
    expect(finding!.detail).toContain("2");
  });

  it("技能缺正文 → high；待审绑定 → transient 且不可修复", async () => {
    // skill.count 被调用两次：缺正文 / 停用技能
    vi.mocked(prisma.skill.count)
      .mockResolvedValueOnce(1) // 缺正文
      .mockResolvedValueOnce(0); // 停用
    vi.mocked(prisma.skillBinding.count).mockResolvedValue(2);

    const findings = (await runAllProbes(WS)).flatMap((o) => o.findings);

    const missing = findings.find((f) => f.faultCode === ConfigFaultCode.SKILL_CONTENT_MISSING);
    expect(missing?.severity).toBe("high");
    expect(missing?.state).toBe("degraded");

    const pending = findings.find((f) => f.faultCode === ConfigFaultCode.SKILL_BINDING_PENDING);
    expect(pending?.state).toBe("transient");
    expect(pending?.repairable).toBe(false);
  });

  it("连接器降级 + 心跳陈旧 → degraded / transient 两条独立 finding", async () => {
    vi.mocked(prisma.connector.groupBy).mockResolvedValue([
      { health: "healthy", _count: { _all: 1 } },
      { health: "down", _count: { _all: 1 } },
    ] as never);
    vi.mocked(prisma.connector.count).mockResolvedValue(3);

    const findings = (await runAllProbes(WS)).flatMap((o) => o.findings);

    expect(
      findings.find((f) => f.faultCode === ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED)?.state,
    ).toBe("degraded");
    expect(
      findings.find((f) => f.faultCode === ConfigFaultCode.CONNECTOR_HEARTBEAT_STALE)?.state,
    ).toBe("transient");
  });

  it("行业包安装失败 → high / degraded", async () => {
    vi.mocked(prisma.industryPackInstallation.groupBy).mockResolvedValue([
      { status: "failed", _count: { _all: 1 } },
      { status: "installed", _count: { _all: 2 } },
    ] as never);

    const findings = (await runAllProbes(WS)).flatMap((o) => o.findings);
    const finding = findings.find((f) => f.faultCode === ConfigFaultCode.PACK_INSTALL_FAILED);

    expect(finding?.severity).toBe("high");
    expect(finding?.state).toBe("degraded");
  });

  it("所有产出通过 strict schema，且探针零写库", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      memoryPolicy: { topK: 99 },
    } as never);
    vi.mocked(prisma.knowledgeAsset.count).mockResolvedValue(1);
    vi.mocked(prisma.skillBinding.count).mockResolvedValue(1);
    vi.mocked(prisma.connector.count).mockResolvedValue(1);

    const findings = (await runAllProbes(WS)).flatMap((o) => o.findings);
    expect(findings.length).toBeGreaterThan(0);

    for (const finding of findings) {
      // strict：多字段/类型不符会直接判非法
      expect(() => ConfigFindingSchema.parse(finding)).not.toThrow();
    }

    // 纯净性红线：任何写方法都不得被调用
    for (const spy of Object.values(writeSpies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
