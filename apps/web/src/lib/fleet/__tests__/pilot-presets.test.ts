/**
 * 打样定制预设测试（lib/fleet/pilot-presets）
 *
 * 长期红线：
 * - 注册表按 industryId 精确匹配；未登记行业返回 null（通用部署，零回归）
 * - 首个打样（香港健康医疗连锁 · hk-medical-aesthetic）必须覆盖 growth_4x
 *   全部 4 主 + 20 子 —— 打样完整性由测试锁定，防止后续增删子 Agent 漏配
 */

import { describe, expect, it } from "vitest";
import {
  HK_MEDICAL_AESTHETIC_PILOT,
  getPilotPresetForIndustry,
} from "../pilot-presets";
import { getFleetPackage } from "../fleet-blueprint";

describe("pilot-presets · 打样定制注册表", () => {
  it("按 industryId 精确匹配；未登记/空值返回 null", () => {
    expect(getPilotPresetForIndustry("hk-medical-aesthetic")).toBe(HK_MEDICAL_AESTHETIC_PILOT);
    expect(getPilotPresetForIndustry("hk-fnb-group")).toBeNull();
    expect(getPilotPresetForIndustry("")).toBeNull();
    expect(getPilotPresetForIndustry(null)).toBeNull();
    expect(getPilotPresetForIndustry(undefined)).toBeNull();
  });

  it("长期红线：HK 医美打样覆盖 growth_4x 全部 4 主 + 20 子（主/子键与蓝图一一对应）", () => {
    const fleet = getFleetPackage("growth_4x");
    const mainKeys = fleet.map((m) => m.key);
    const subKeys = fleet.flatMap((m) => m.subs.map((s) => s.key));

    for (const key of mainKeys) {
      const customization = HK_MEDICAL_AESTHETIC_PILOT.mains[key];
      expect(customization, `主 Agent ${key} 缺少打样定制`).toBeDefined();
      expect(customization.sceneTag.length).toBeGreaterThan(0);
      expect(customization.canDo.length).toBeGreaterThan(0);
    }
    for (const key of subKeys) {
      const customization = HK_MEDICAL_AESTHETIC_PILOT.subs[key];
      expect(customization, `子 Agent ${key} 缺少打样定制`).toBeDefined();
      expect(customization.sceneTag.length).toBeGreaterThan(0);
      expect(customization.canDo.length).toBeGreaterThan(0);
    }
  });

  it("打样守护参数与蓝本诊断一致（HK$2,000 熔断 / 85 折底线 / HK$300 安抚额度）", () => {
    const allCustomizations = Object.values(HK_MEDICAL_AESTHETIC_PILOT.mains);
    const allText = JSON.stringify(allCustomizations);
    expect(allText).toContain("HK$2,000");
    expect(allText).toContain("85 折");
    expect(allText).toContain("HK$300");
    expect(HK_MEDICAL_AESTHETIC_PILOT.clientName).toBe("香港悦容医美集团");
    expect(HK_MEDICAL_AESTHETIC_PILOT.industryId).toBe("hk-medical-aesthetic");
  });
});
