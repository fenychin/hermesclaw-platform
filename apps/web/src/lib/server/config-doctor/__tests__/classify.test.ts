/**
 * 底座问题分类（PR-2）
 *
 * 红线：只有平台流水线类问题才回流，用户可自行修复的问题不得进入缺陷池，
 * 否则意见反馈会被配置问题淹没（真实缺陷被稀释）。
 */
import { describe, it, expect } from "vitest";
import { classifyFinding, selectBaseSystemFindings } from "../classify";
import { ConfigFaultCode } from "../fault-codes";
import type { ConfigFinding } from "../types";

function finding(overrides: Partial<ConfigFinding>): ConfigFinding {
  return {
    findingId: "cf-1",
    domain: "knowledge",
    faultCode: ConfigFaultCode.KNOWLEDGE_INDEX_EMPTY,
    severity: "low",
    state: "degraded",
    repairable: false,
    targetKind: null,
    targetId: null,
    title: "测试",
    detail: "测试",
    configKey: null,
    currentHint: null,
    expectedHint: null,
    suggestedAction: "测试",
    observedAt: "2026-11-11T00:00:00.000Z",
    ...overrides,
  };
}

describe("[PR-2] classifyFinding", () => {
  it("索引卡死 → base-system（管理员无法自行推进流水线）", () => {
    expect(
      classifyFinding(finding({ faultCode: ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK })),
    ).toBe("base-system");
  });

  it("行业包安装失败 → base-system（清单/依赖/注册链属平台侧）", () => {
    expect(
      classifyFinding(finding({ faultCode: ConfigFaultCode.PACK_INSTALL_FAILED })),
    ).toBe("base-system");
  });

  it.each([
    ConfigFaultCode.MEMORY_POLICY_INVALID,
    ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED,
    ConfigFaultCode.SKILL_CONTENT_MISSING,
    ConfigFaultCode.SKILL_BINDING_PENDING,
    ConfigFaultCode.KNOWLEDGE_INDEX_EMPTY,
    ConfigFaultCode.PACK_INACTIVE,
    ConfigFaultCode.PLUGIN_EXTERNAL_INACTIVE,
  ])("%s → user-config（管理员可自助修复，不回流）", (code) => {
    expect(classifyFinding(finding({ faultCode: code }))).toBe("user-config");
  });
});

describe("[PR-2] selectBaseSystemFindings", () => {
  it("只保留 base-system，且同 faultCode 去重", () => {
    const selected = selectBaseSystemFindings([
      finding({ faultCode: ConfigFaultCode.PACK_INSTALL_FAILED, findingId: "a" }),
      finding({ faultCode: ConfigFaultCode.PACK_INSTALL_FAILED, findingId: "b" }),
      finding({ faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID, findingId: "c" }),
      finding({ faultCode: ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK, findingId: "d" }),
    ]);

    expect(selected.map((f) => f.faultCode)).toEqual([
      ConfigFaultCode.PACK_INSTALL_FAILED,
      ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK,
    ]);
  });

  it("全为用户配置问题 → 返回空数组（不产生反馈）", () => {
    expect(
      selectBaseSystemFindings([
        finding({ faultCode: ConfigFaultCode.MEMORY_POLICY_INVALID }),
        finding({ faultCode: ConfigFaultCode.CONNECTOR_HEARTBEAT_STALE }),
      ]),
    ).toHaveLength(0);
  });
});
