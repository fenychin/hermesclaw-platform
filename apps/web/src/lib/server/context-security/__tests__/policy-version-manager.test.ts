/**
 * Policy Version Manager 单元测试（P0 上下文安全边界 · 第三批持续治理 · p0-3-3）
 *
 * 覆盖：
 *   - Store 注册与重置
 *   - Semver 校验（isValidSemver / comparePolicySemver）
 *   - registerPolicyVersion（创建 draft）
 *   - promoteToCanary（draft → canary）
 *   - promoteToActive（canary/draft → active，旧 active → rolled_back）
 *   - rollbackPolicyVersion（active → rolled_back，previous → active）
 *   - archivePolicyVersion（rolled_back → archived）
 *   - 查询函数（getActive / getCanary / listVersions / resolveVersionForWorkspace）
 *   - 状态机校验（非法转换被拒）
 *   - 完整生命周期场景（4 种工件类型）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import {
  registerPolicyVersion,
  promoteToCanary,
  promoteToActive,
  rollbackPolicyVersion,
  archivePolicyVersion,
  getActivePolicyVersion,
  getCanaryPolicyVersion,
  listPolicyVersions,
  resolveVersionForWorkspace,
  registerPolicyVersionStore,
  resetPolicyVersionStore,
  isValidSemver,
  comparePolicySemver,
  type PolicyArtifactKind,
  type PolicyVersionStore,
  type PolicyVersionRecord,
} from "../policy-version-manager";

// ============================================================
// 辅助工厂
// ============================================================

function makeSchemaSnapshot(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: "1.0.0",
    rules: [],
    ...overrides,
  };
}

// ============================================================
// 测试初始化
// ============================================================

beforeEach(() => {
  vi.clearAllMocks();
  resetPolicyVersionStore();
});

afterEach(() => {
  vi.clearAllMocks();
  resetPolicyVersionStore();
});

// ============================================================
// 测试用例
// ============================================================

describe("PolicyVersionManager Store 注册与重置", () => {
  it("未注册 store 时使用默认内存 store", async () => {
    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "初始版本",
    });
    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("draft");
  });

  it("注册自定义 store 后使用自定义 store", async () => {
    const customStore: PolicyVersionStore = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByKind: vi.fn().mockResolvedValue([]),
      findActiveByKind: vi.fn().mockResolvedValue(null),
      findCanaryByKind: vi.fn().mockResolvedValue(null),
      updateStatus: vi.fn().mockResolvedValue(undefined),
    };
    registerPolicyVersionStore(customStore);

    const result = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-002",
      changeNotes: "DLP 规则升级",
    });

    expect(result.success).toBe(true);
    expect(customStore.save).toHaveBeenCalledOnce();
  });

  it("reset 后回到默认内存 store", async () => {
    const customStore: PolicyVersionStore = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByKind: vi.fn().mockResolvedValue([]),
      findActiveByKind: vi.fn().mockResolvedValue(null),
      findCanaryByKind: vi.fn().mockResolvedValue(null),
      updateStatus: vi.fn().mockResolvedValue(undefined),
    };
    registerPolicyVersionStore(customStore);
    resetPolicyVersionStore();

    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "测试 reset",
    });

    expect(result.success).toBe(true);
    expect(customStore.save).not.toHaveBeenCalled();
  });
});

describe("Semver 校验", () => {
  it("isValidSemver 接受合法 semver", () => {
    expect(isValidSemver("1.0.0")).toBe(true);
    expect(isValidSemver("0.0.1")).toBe(true);
    expect(isValidSemver("10.20.30")).toBe(true);
  });

  it("isValidSemver 拒绝非法格式", () => {
    expect(isValidSemver("1.0")).toBe(false);
    expect(isValidSemver("1.0.0.0")).toBe(false);
    expect(isValidSemver("v1.0.0")).toBe(false);
    expect(isValidSemver("1.0.0-beta")).toBe(false);
    expect(isValidSemver("")).toBe(false);
    expect(isValidSemver("abc")).toBe(false);
  });

  it("comparePolicySemver 正确比较版本号", () => {
    expect(comparePolicySemver("1.0.0", "1.0.0")).toBe(0);
    expect(comparePolicySemver("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(comparePolicySemver("1.0.0", "1.0.1")).toBeLessThan(0);
    expect(comparePolicySemver("2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(comparePolicySemver("1.9.9", "2.0.0")).toBeLessThan(0);
    expect(comparePolicySemver("1.10.0", "1.9.0")).toBeGreaterThan(0);
  });
});

describe("registerPolicyVersion（创建 draft）", () => {
  it("成功创建 draft 版本", async () => {
    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["rule-1", "rule-2"] }),
      createdBy: "admin-001",
      changeNotes: "初始策略版本",
    });

    expect(result.success).toBe(true);
    expect(result.record).toBeDefined();
    expect(result.record?.status).toBe("draft");
    expect(result.record?.version).toBe("1.0.0");
    expect(result.record?.kind).toBe("policy");
    expect(result.record?.canaryWorkspaces).toEqual([]);
    expect(result.record?.canaryPercentage).toBe(0);
    expect(result.record?.previousVersionId).toBeUndefined();
    expect(result.record?.createdAt).toBeTruthy();
  });

  it("版本号非 semver 时返回 INVALID_SEMVER", async () => {
    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "非法版本号",
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("INVALID_SEMVER");
  });

  it("版本号已存在时返回 VERSION_ALREADY_EXISTS", async () => {
    await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "第一次",
    });

    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "重复版本号",
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("VERSION_ALREADY_EXISTS");
  });

  it("同版本号不同 kind 允许共存", async () => {
    const r1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "policy 1.0.0",
    });
    const r2 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "dlp_rules 1.0.0",
    });

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r1.record?.versionId).not.toBe(r2.record?.versionId);
  });

  it("已有 active 版本时自动填充 previousVersionId", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });

    expect(v2.record?.previousVersionId).toBe(v1.record?.versionId);
  });
});

describe("promoteToCanary（draft → canary）", () => {
  it("成功将 draft 提升为 canary", async () => {
    const draft = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "DLP v2",
    });

    const result = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001", "ws-002"],
      canaryPercentage: 10,
    });

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("canary");
    expect(result.record?.canaryWorkspaces).toEqual(["ws-001", "ws-002"]);
    expect(result.record?.canaryPercentage).toBe(10);
  });

  it("canaryWorkspaces 去重", async () => {
    const draft = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "测试去重",
    });

    const result = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001", "ws-002", "ws-001", "ws-002", "ws-003"],
      canaryPercentage: 50,
    });

    expect(result.record?.canaryWorkspaces).toEqual(["ws-001", "ws-002", "ws-003"]);
  });

  it("canaryPercentage 超出范围时返回 INVALID_CANARY_PERCENTAGE", async () => {
    const draft = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "测试",
    });

    const r1 = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 150,
    });
    expect(r1.errorCode).toBe("INVALID_CANARY_PERCENTAGE");

    const r2 = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: -1,
    });
    expect(r2.errorCode).toBe("INVALID_CANARY_PERCENTAGE");
  });

  it("canaryPercentage > 0 但无 canaryWorkspaces 时返回 CANARY_WORKSPACES_REQUIRED", async () => {
    const draft = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "测试",
    });

    const result = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: [],
      canaryPercentage: 10,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("CANARY_WORKSPACES_REQUIRED");
  });

  it("版本不存在时返回 VERSION_NOT_FOUND", async () => {
    const result = await promoteToCanary({
      versionId: "non-existent",
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 10,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("VERSION_NOT_FOUND");
  });

  it("非 draft 状态提升为 canary 时返回 INVALID_STATUS_TRANSITION", async () => {
    const draft = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "测试",
    });
    await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 10,
    });

    // 再次提升（已是 canary）
    const result = await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 20,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("INVALID_STATUS_TRANSITION");
  });

  it("同 kind 已有 canary 版本时返回 CANARY_ALREADY_EXISTS", async () => {
    const d1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToCanary({
      versionId: d1.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 10,
    });

    const d2 = await registerPolicyVersion({
      kind: "policy",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    const result = await promoteToCanary({
      versionId: d2.record!.versionId,
      canaryWorkspaces: ["ws-002"],
      canaryPercentage: 20,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("CANARY_ALREADY_EXISTS");
  });
});

describe("promoteToActive（canary/draft → active）", () => {
  it("成功将 draft 直接提升为 active（无前置 active）", async () => {
    const draft = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "首个版本",
    });

    const result = await promoteToActive(draft.record!.versionId);

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("active");
    expect(result.record?.activatedAt).toBeTruthy();
    expect(result.affectedRecords).toEqual([]);
  });

  it("成功将 canary 提升为 active", async () => {
    const draft = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToCanary({
      versionId: draft.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 10,
    });

    const result = await promoteToActive(draft.record!.versionId);

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("active");
  });

  it("提升为 active 时旧 active 变为 rolled_back", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    const result = await promoteToActive(v2.record!.versionId);

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("active");
    expect(result.affectedRecords).toHaveLength(1);
    expect(result.affectedRecords?.[0].status).toBe("rolled_back");
    expect(result.affectedRecords?.[0].versionId).toBe(v1.record?.versionId);
    expect(result.affectedRecords?.[0].rolledBackAt).toBeTruthy();
  });

  it("版本不存在时返回 VERSION_NOT_FOUND", async () => {
    const result = await promoteToActive("non-existent");
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("VERSION_NOT_FOUND");
  });

  it("非 draft/canary 状态提升时返回 INVALID_STATUS_TRANSITION", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    // 已是 active，再次提升
    const result = await promoteToActive(v1.record!.versionId);

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("INVALID_STATUS_TRANSITION");
  });
});

describe("rollbackPolicyVersion", () => {
  it("成功回滚到 previousVersionId", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["old"] }),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["new"] }),
      createdBy: "admin-001",
      changeNotes: "v2 引入问题",
    });
    await promoteToActive(v2.record!.versionId);

    // 回滚
    const result = await rollbackPolicyVersion({ kind: "policy" });

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("active");
    expect(result.record?.versionId).toBe(v1.record?.versionId);
    expect(result.record?.version).toBe("1.0.0");
    expect(result.affectedRecords).toHaveLength(2);
    // v2 变为 rolled_back
    const v2Affected = result.affectedRecords?.find(
      (r) => r.versionId === v2.record?.versionId,
    );
    expect(v2Affected?.status).toBe("rolled_back");
  });

  it("成功回滚到指定 toVersionId", async () => {
    const v1 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    await promoteToActive(v2.record!.versionId);

    const v3 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "3.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v3",
    });
    await promoteToActive(v3.record!.versionId);

    // 从 v3 回滚到 v1（跳过 v2）
    const result = await rollbackPolicyVersion({
      kind: "dlp_rules",
      toVersionId: v1.record!.versionId,
    });

    expect(result.success).toBe(true);
    expect(result.record?.versionId).toBe(v1.record?.versionId);
    expect(result.record?.status).toBe("active");
  });

  it("无 active 版本时返回 NO_ACTIVE_VERSION", async () => {
    const result = await rollbackPolicyVersion({ kind: "policy" });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("NO_ACTIVE_VERSION");
  });

  it("无 previousVersionId 且未指定 toVersionId 时返回 NO_PREVIOUS_VERSION", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "首个版本，无前置",
    });
    await promoteToActive(v1.record!.versionId);

    const result = await rollbackPolicyVersion({ kind: "policy" });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("NO_PREVIOUS_VERSION");
  });

  it("目标版本不存在时返回 TARGET_VERSION_NOT_FOUND", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const result = await rollbackPolicyVersion({
      kind: "policy",
      toVersionId: "non-existent",
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("TARGET_VERSION_NOT_FOUND");
  });

  it("目标版本是当前 active 时返回 TARGET_IS_CURRENT_ACTIVE", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const result = await rollbackPolicyVersion({
      kind: "policy",
      toVersionId: v1.record!.versionId,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("TARGET_IS_CURRENT_ACTIVE");
  });

  it("目标版本状态非 rolled_back/archived 时返回 INVALID_TARGET_STATUS", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2 仍为 draft",
    });
    // v2 保持 draft 状态

    const result = await rollbackPolicyVersion({
      kind: "policy",
      toVersionId: v2.record!.versionId,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("INVALID_TARGET_STATUS");
  });

  it("回滚 archived 版本成功", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    await promoteToActive(v2.record!.versionId);
    // v1 现在是 rolled_back
    await archivePolicyVersion(v1.record!.versionId);
    // v1 现在是 archived

    const result = await rollbackPolicyVersion({
      kind: "policy",
      toVersionId: v1.record!.versionId,
    });

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("active");
    expect(result.record?.versionId).toBe(v1.record?.versionId);
  });
});

describe("archivePolicyVersion", () => {
  it("成功归档 rolled_back 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    await promoteToActive(v2.record!.versionId);
    // v1 现在是 rolled_back

    const result = await archivePolicyVersion(v1.record!.versionId);

    expect(result.success).toBe(true);
    expect(result.record?.status).toBe("archived");
  });

  it("归档非 rolled_back 版本时返回 INVALID_STATUS_TRANSITION", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1 draft",
    });
    // v1 是 draft

    const result = await archivePolicyVersion(v1.record!.versionId);

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("INVALID_STATUS_TRANSITION");
  });

  it("归档不存在版本时返回 VERSION_NOT_FOUND", async () => {
    const result = await archivePolicyVersion("non-existent");
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("VERSION_NOT_FOUND");
  });
});

describe("查询函数", () => {
  it("getActivePolicyVersion 返回当前 active 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const active = await getActivePolicyVersion("policy");

    expect(active).not.toBeNull();
    expect(active?.versionId).toBe(v1.record?.versionId);
    expect(active?.status).toBe("active");
  });

  it("getActivePolicyVersion 无 active 时返回 null", async () => {
    const active = await getActivePolicyVersion("policy");
    expect(active).toBeNull();
  });

  it("getCanaryPolicyVersion 返回当前 canary 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToCanary({
      versionId: v1.record!.versionId,
      canaryWorkspaces: ["ws-001"],
      canaryPercentage: 10,
    });

    const canary = await getCanaryPolicyVersion("dlp_rules");

    expect(canary).not.toBeNull();
    expect(canary?.status).toBe("canary");
    expect(canary?.canaryWorkspaces).toEqual(["ws-001"]);
  });

  it("getCanaryPolicyVersion 无 canary 时返回 null", async () => {
    const canary = await getCanaryPolicyVersion("policy");
    expect(canary).toBeNull();
  });

  it("listPolicyVersions 按创建时间升序返回所有版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    // 确保时间戳不同
    await new Promise((r) => setTimeout(r, 10));
    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "2.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2",
    });
    await new Promise((r) => setTimeout(r, 10));
    const v3 = await registerPolicyVersion({
      kind: "policy",
      version: "3.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v3",
    });

    const versions = await listPolicyVersions("policy");

    expect(versions).toHaveLength(3);
    expect(versions[0].version).toBe("1.0.0");
    expect(versions[1].version).toBe("2.0.0");
    expect(versions[2].version).toBe("3.0.0");
  });

  it("listPolicyVersions 不同 kind 独立", async () => {
    await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "policy v1",
    });
    await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "dlp v1",
    });
    await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "dlp v2",
    });

    const policyVersions = await listPolicyVersions("policy");
    const dlpVersions = await listPolicyVersions("dlp_rules");

    expect(policyVersions).toHaveLength(1);
    expect(dlpVersions).toHaveLength(2);
  });
});

describe("resolveVersionForWorkspace（Canary 路由）", () => {
  it("工作区在 canaryWorkspaces 中时返回 canary 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["old"] }),
      createdBy: "admin-001",
      changeNotes: "v1 active",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["new"] }),
      createdBy: "admin-001",
      changeNotes: "v2 canary",
    });
    await promoteToCanary({
      versionId: v2.record!.versionId,
      canaryWorkspaces: ["ws-canary-001"],
      canaryPercentage: 10,
    });

    const resolved = await resolveVersionForWorkspace("policy", "ws-canary-001");

    expect(resolved?.versionId).toBe(v2.record?.versionId);
    expect(resolved?.status).toBe("canary");
  });

  it("工作区不在 canaryWorkspaces 中时返回 active 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1 active",
    });
    await promoteToActive(v1.record!.versionId);

    const v2 = await registerPolicyVersion({
      kind: "policy",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v2 canary",
    });
    await promoteToCanary({
      versionId: v2.record!.versionId,
      canaryWorkspaces: ["ws-canary-001"],
      canaryPercentage: 10,
    });

    const resolved = await resolveVersionForWorkspace("policy", "ws-normal-002");

    expect(resolved?.versionId).toBe(v1.record?.versionId);
    expect(resolved?.status).toBe("active");
  });

  it("无 canary 版本时返回 active 版本", async () => {
    const v1 = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "v1",
    });
    await promoteToActive(v1.record!.versionId);

    const resolved = await resolveVersionForWorkspace("policy", "ws-001");

    expect(resolved?.versionId).toBe(v1.record?.versionId);
    expect(resolved?.status).toBe("active");
  });

  it("无任何版本时返回 null", async () => {
    const resolved = await resolveVersionForWorkspace("policy", "ws-001");
    expect(resolved).toBeNull();
  });
});

describe("完整生命周期场景", () => {
  it("4 种工件类型独立版本链", async () => {
    const kinds: PolicyArtifactKind[] = [
      "policy",
      "dlp_rules",
      "connector_permissions",
      "industry_pack_schema",
    ];

    for (const kind of kinds) {
      const v1 = await registerPolicyVersion({
        kind,
        version: "1.0.0",
        schemaSnapshot: makeSchemaSnapshot({ kind }),
        createdBy: "admin-001",
        changeNotes: `${kind} v1`,
      });
      const activeResult = await promoteToActive(v1.record!.versionId);
      expect(activeResult.success).toBe(true);

      const active = await getActivePolicyVersion(kind);
      expect(active?.version).toBe("1.0.0");
    }

    // 验证 4 种 kind 各有 1 个 active
    for (const kind of kinds) {
      const active = await getActivePolicyVersion(kind);
      expect(active).not.toBeNull();
      expect(active?.kind).toBe(kind);
    }
  });

  it("canary → active → rollback → re-promote 完整流程", async () => {
    // 1. 创建 v1 并激活
    const v1 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["basic"] }),
      createdBy: "admin-001",
      changeNotes: "初始 DLP 规则",
    });
    await promoteToActive(v1.record!.versionId);

    // 2. 创建 v2 并 canary
    const v2 = await registerPolicyVersion({
      kind: "dlp_rules",
      version: "1.1.0",
      schemaSnapshot: makeSchemaSnapshot({ rules: ["basic", "extended"] }),
      createdBy: "admin-001",
      changeNotes: "扩展 DLP 规则",
    });
    await promoteToCanary({
      versionId: v2.record!.versionId,
      canaryWorkspaces: ["ws-test-001"],
      canaryPercentage: 5,
    });

    // 3. canary 工作区看到 v2，其他工作区看到 v1
    const canaryResolved = await resolveVersionForWorkspace("dlp_rules", "ws-test-001");
    const normalResolved = await resolveVersionForWorkspace("dlp_rules", "ws-other-002");
    expect(canaryResolved?.version).toBe("1.1.0");
    expect(normalResolved?.version).toBe("1.0.0");

    // 4. canary 通过，提升 v2 为 active
    const promoteResult = await promoteToActive(v2.record!.versionId);
    expect(promoteResult.success).toBe(true);
    expect(promoteResult.affectedRecords).toHaveLength(1);
    expect(promoteResult.affectedRecords?.[0].version).toBe("1.0.0");

    // 5. 发现 v2 有问题，回滚到 v1
    const rollbackResult = await rollbackPolicyVersion({ kind: "dlp_rules" });
    expect(rollbackResult.success).toBe(true);
    expect(rollbackResult.record?.version).toBe("1.0.0");
    expect(rollbackResult.record?.status).toBe("active");

    // 6. 验证当前 active 是 v1
    const active = await getActivePolicyVersion("dlp_rules");
    expect(active?.version).toBe("1.0.0");

    // 7. 验证 v2 是 rolled_back
    const versions = await listPolicyVersions("dlp_rules");
    const v2Record = versions.find((r) => r.version === "1.1.0");
    expect(v2Record?.status).toBe("rolled_back");
  });

  it("PolicyVersionRecord 类型完整性验证", async () => {
    const result = await registerPolicyVersion({
      kind: "policy",
      version: "1.0.0",
      schemaSnapshot: makeSchemaSnapshot(),
      createdBy: "admin-001",
      changeNotes: "类型验证",
    });
    await promoteToActive(result.record!.versionId);

    const record: PolicyVersionRecord | null = await getActivePolicyVersion("policy");

    expect(record).not.toBeNull();
    expect(record).toHaveProperty("versionId");
    expect(record).toHaveProperty("kind");
    expect(record).toHaveProperty("version");
    expect(record).toHaveProperty("status");
    expect(record).toHaveProperty("createdAt");
    expect(record).toHaveProperty("activatedAt");
    expect(record).toHaveProperty("canaryWorkspaces");
    expect(record).toHaveProperty("canaryPercentage");
    expect(record).toHaveProperty("schemaSnapshot");
    expect(record).toHaveProperty("createdBy");
    expect(record).toHaveProperty("changeNotes");
  });
});
