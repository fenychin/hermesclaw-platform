/**
 * 标准编队蓝图测试（lib/fleet/fleet-blueprint）
 *
 * 长期红线：
 * - 「4」是所有行业的标准配置：4+X 必须恰好包含 营销/销售/客服/运营 四名主 Agent
 * - 每个主 Agent 标配 4 个以上子 Agent（核心 4 主 × 5，HR/财务 × 4，知识库流水线 × 5）
 * - 24 个蓝图子的 questionId 映射必须与诊断罗盘 COMPASS_SKILL_SPECS 一一对应
 *   （问卷三态校准的唯一依据，断链即校准失效）
 * - HR/财务仅属于 6+X；知识基建编队仅属于 knowledge_infra
 */

import { describe, expect, it } from "vitest";
import {
  FLEET_PACKAGE_MODES,
  FLEET_SUB_DEFS,
  getFleetPackage,
  getFleetSubsForMain,
  isFleetPackageMode,
} from "@/lib/fleet/fleet-blueprint";
import { COMPASS_SKILL_SPECS } from "@/lib/compass/compass-agent-blueprint";

const CORE_MAINS = ["marketing", "sales", "support", "ops"] as const;

describe("getFleetPackage · 套餐编队结构", () => {
  it("growth_4x：恰好 4 名主 Agent（营销/销售/客服/运营），HR/财务不得进入", () => {
    const mains = getFleetPackage("growth_4x");
    expect(mains.map((m) => m.key)).toEqual([...CORE_MAINS]);
    expect(mains.some((m) => m.key === "hr" || m.key === "finance")).toBe(false);
    expect(mains.some((m) => m.key === "kb-chief")).toBe(false);
  });

  it("enterprise_6x：6 名主 Agent = 核心 4 主 + HR + 财务", () => {
    const mains = getFleetPackage("enterprise_6x");
    expect(mains.map((m) => m.key)).toEqual([...CORE_MAINS, "hr", "finance"]);
  });

  it("knowledge_infra：知识基建总监 1 主 + 5 流水线子", () => {
    const mains = getFleetPackage("knowledge_infra");
    expect(mains).toHaveLength(1);
    expect(mains[0].key).toBe("kb-chief");
    expect(mains[0].subs.map((s) => s.key)).toEqual([
      "kb-source",
      "kb-clean",
      "kb-chunk",
      "kb-embed",
      "kb-load",
    ]);
  });

  it("长期红线：每个主 Agent 标配 4 个以上子 Agent（核心 4 主 × 5）", () => {
    for (const mode of ["growth_4x", "enterprise_6x"] as const) {
      for (const main of getFleetPackage(mode)) {
        expect(main.subs.length).toBeGreaterThanOrEqual(4);
      }
    }
    // 核心四主（含外贸增强位）恰好 5 子
    for (const key of CORE_MAINS) {
      expect(getFleetSubsForMain(key)).toHaveLength(5);
    }
    // HR / 财务 4 子
    expect(getFleetSubsForMain("hr")).toHaveLength(4);
    expect(getFleetSubsForMain("finance")).toHaveLength(4);
  });

  it("主/子定义完整性：templateId 全局唯一、subs 的 mainKey 均可解析", () => {
    const allMains = [
      ...getFleetPackage("enterprise_6x"),
      ...getFleetPackage("knowledge_infra"),
    ];
    const mainKeys = new Set(allMains.map((m) => m.key));
    const mainTemplateIds = new Set(allMains.map((m) => m.templateId));

    const subTemplateIds = new Set<string>();
    for (const sub of FLEET_SUB_DEFS) {
      expect(mainKeys.has(sub.mainKey), `子 ${sub.key} 的 mainKey=${sub.mainKey} 不存在`).toBe(
        true,
      );
      expect(subTemplateIds.has(sub.templateId), `子 templateId 重复：${sub.templateId}`).toBe(
        false,
      );
      subTemplateIds.add(sub.templateId);
    }
    // 主/子 templateId 也不得互相重叠（部署 ID 派生依据）
    for (const id of subTemplateIds) {
      expect(mainTemplateIds.has(id)).toBe(false);
    }
  });

  it("长期红线：24 个蓝图子与 COMPASS_SKILL_SPECS 一一对应（问卷映射不断链）", () => {
    const blueprintSubs = FLEET_SUB_DEFS.filter((s) => s.questionId);
    expect(blueprintSubs).toHaveLength(24);
    expect(blueprintSubs.map((s) => s.key).sort()).toEqual(
      COMPASS_SKILL_SPECS.map((s) => s.id).sort(),
    );
    // questionId 与蓝图 spec 一致（跨表漂移即校准失效）
    for (const sub of blueprintSubs) {
      const spec = COMPASS_SKILL_SPECS.find((s) => s.id === sub.key)!;
      expect(sub.questionId).toBe(spec.questionId);
      expect(sub.mainKey).toBe(spec.agentId);
    }
  });

  it("套餐标记：编队 category 注入 fleet-<package> 与 fleet-main 标签", () => {
    const mains = getFleetPackage("growth_4x");
    for (const main of mains) {
      expect(main.category).toContain("fleet-main");
      expect(main.category).toContain("fleet-growth_4x");
      expect(main.category).toContain(main.stage);
    }
  });

  it("长期红线：七维配置完整 —— 每个编队 Agent（主/子）均声明插件外挂与自动化等级", () => {
    const allMains = [
      ...getFleetPackage("enterprise_6x"),
      ...getFleetPackage("knowledge_infra"),
    ];
    for (const main of allMains) {
      expect(main.pluginHooks.length, `主 ${main.key} 缺插件外挂声明`).toBeGreaterThanOrEqual(1);
      expect(main.automationLevel, `主 ${main.key} 应为 L3`).toBe("L3");
      expect(Array.isArray(main.connectorSlugs)).toBe(true);
    }
    for (const sub of FLEET_SUB_DEFS) {
      expect(sub.pluginHooks.length, `子 ${sub.key} 缺插件外挂声明`).toBeGreaterThanOrEqual(1);
      expect(sub.automationLevel, `子 ${sub.key} 应为 L2`).toBe("L2");
      expect(Array.isArray(sub.connectorSlugs)).toBe(true);
    }
  });

  it("长期红线：连接器 slug 必须引用行业包 manifest connector 目录（防拼写断链）", () => {
    const PACK_CONNECTORS = new Set([
      "conn-crm", "conn-email", "conn-customs-data", "conn-contract-parser",
      "conn-logistics-tracker", "conn-erp-factory", "conn-crm-customer",
      "conn-alibaba-rfq", "conn-customs-analytics", "conn-whatsapp",
      "conn-email-blast", "conn-price-calculator",
    ]);
    const allMains = [...getFleetPackage("enterprise_6x"), ...getFleetPackage("knowledge_infra")];
    for (const main of allMains) {
      for (const slug of main.connectorSlugs) {
        expect(PACK_CONNECTORS.has(slug), `主 ${main.key} 连接器 ${slug} 不在包目录`).toBe(true);
      }
    }
    for (const sub of FLEET_SUB_DEFS) {
      for (const slug of sub.connectorSlugs) {
        expect(PACK_CONNECTORS.has(slug), `子 ${sub.key} 连接器 ${slug} 不在包目录`).toBe(true);
      }
    }
  });

  it("插件外挂声明与 ExternalPluginHook 契约一致（pluginType/autonomyLevel 枚举）", () => {
    const PLUGIN_TYPES = new Set(["email", "crm", "data", "textmessage", "customs", "erp", "search", "other"]);
    const AUTONOMY = new Set(["auto", "suggest", "approve"]);
    const all = [
      ...getFleetPackage("enterprise_6x").flatMap((m) => [m, ...m.subs]),
      ...getFleetPackage("knowledge_infra").flatMap((m) => [m, ...m.subs]),
    ];
    for (const def of all) {
      for (const hook of def.pluginHooks) {
        expect(PLUGIN_TYPES.has(hook.pluginType), `${def.key} 外挂 ${hook.id} pluginType 非法`).toBe(true);
        expect(AUTONOMY.has(hook.autonomyLevel), `${def.key} 外挂 ${hook.id} autonomyLevel 非法`).toBe(true);
        expect(hook.id).toMatch(/^fleet-/);
        expect(hook.name.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("isFleetPackageMode · 套餐标识校验", () => {
  it("合法值放行、非法值拒绝", () => {
    for (const mode of FLEET_PACKAGE_MODES) {
      expect(isFleetPackageMode(mode)).toBe(true);
    }
    expect(isFleetPackageMode("9x")).toBe(false);
    expect(isFleetPackageMode("")).toBe(false);
  });
});
