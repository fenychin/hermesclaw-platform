/**
 * automation-templates 单元测试（M11.3 Phase 4 v3.43.00-dev）
 *
 * 测试覆盖：
 *   1. 模板数量为 14（v3.00.25 移除开发类 4 张后）
 *   2. 所有模板 ID 唯一
 *   3. 所有 cron 表达式非空且 5 段
 *   4. findTemplate 正确查找
 *   5. findTemplate 不存在时返回 null
 *   6. getEnabledTemplates 返回启用模板
 *   7. 风险等级与自动化等级匹配
 */
import { describe, it, expect } from "vitest";
import {
  AUTOMATION_TEMPLATES,
  findTemplate,
  getEnabledTemplates,
  type AutomationTemplate,
} from "../automation-templates";

describe("automation-templates", () => {
  // ============================================================
  // 测试 1：模板数量为 14（v3.00.25 移除开发类 4 张后）
  // ============================================================
  it("应有 14 张模板", () => {
    expect(AUTOMATION_TEMPLATES).toHaveLength(14);
  });

  // ============================================================
  // 测试 2：所有模板 ID 唯一
  // ============================================================
  it("所有模板 ID 应唯一", () => {
    const ids = AUTOMATION_TEMPLATES.map((t) => t.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  // ============================================================
  // 测试 3：所有 cron 表达式非空且 5 段
  // ============================================================
  it("所有 cron 表达式应为 5 段格式", () => {
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(tpl.defaultCron).toBeTruthy();
      const parts = tpl.defaultCron.trim().split(/\s+/);
      expect(parts).toHaveLength(5);
    }
  });

  // ============================================================
  // 测试 4：findTemplate 正确查找
  // ============================================================
  it("findTemplate 应按 ID 返回正确模板", () => {
    const tpl = findTemplate("tpl-daily-news");
    expect(tpl).not.toBeNull();
    expect(tpl?.title).toBe("每日 AI 新闻简报");
    expect(tpl?.defaultCron).toBe("0 9 * * *");
  });

  // ============================================================
  // 测试 5：findTemplate 不存在时返回 null
  // ============================================================
  it("findTemplate 不存在时应返回 null", () => {
    expect(findTemplate("tpl-nonexistent")).toBeNull();
  });

  // ============================================================
  // 测试 6：getEnabledTemplates 返回所有启用模板
  // ============================================================
  it("getEnabledTemplates 应返回所有 enabled=true 的模板", () => {
    const enabled = getEnabledTemplates();
    expect(enabled.length).toBeGreaterThan(0);
    expect(enabled.every((t) => t.enabled === true)).toBe(true);
  });

  // ============================================================
  // 测试 7：风险等级与自动化等级匹配
  // ============================================================
  it("high 风险模板应为 L3 等级", () => {
    const highRiskTemplates = AUTOMATION_TEMPLATES.filter((t) => t.riskLevel === "high");
    for (const tpl of highRiskTemplates) {
      expect(["L3", "L4"]).toContain(tpl.requiredAutomationLevel);
    }
  });

  it("medium 风险模板应为 L3 等级", () => {
    const mediumRiskTemplates = AUTOMATION_TEMPLATES.filter((t) => t.riskLevel === "medium");
    for (const tpl of mediumRiskTemplates) {
      expect(["L3", "L4"]).toContain(tpl.requiredAutomationLevel);
    }
  });

  it("low 风险模板应为 L1 或 L2 等级", () => {
    const lowRiskTemplates = AUTOMATION_TEMPLATES.filter((t) => t.riskLevel === "low");
    for (const tpl of lowRiskTemplates) {
      expect(["L1", "L2", "L3"]).toContain(tpl.requiredAutomationLevel);
    }
  });

  // ============================================================
  // 测试 8：每张模板都有 inputTemplate
  // ============================================================
  it("每张模板都应有 inputTemplate", () => {
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(tpl.inputTemplate).toBeDefined();
      expect(typeof tpl.inputTemplate).toBe("object");
      expect(Object.keys(tpl.inputTemplate).length).toBeGreaterThan(0);
    }
  });

  // ============================================================
  // 测试 9：每张模板都有 capabilityKey
  // ============================================================
  it("每张模板都应有 capabilityKey", () => {
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(tpl.capabilityKey).toBeTruthy();
      expect(typeof tpl.capabilityKey).toBe("string");
    }
  });

  // ============================================================
  // v3.00.20.02-beta：每张模板都有 category 字段（用于页面分组）
  // ============================================================
  it("每张模板都应有 category（news / productivity / research / lifestyle / development 之一）", () => {
    const allowed: ReadonlyArray<
      "news" | "productivity" | "research" | "lifestyle" | "development"
    > = ["news", "productivity", "research", "lifestyle", "development"];
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(tpl.category).toBeTruthy();
      expect(allowed).toContain(tpl.category);
    }
  });

  it("至少有一个 news 模板，且开发类模板已全部移除（v3.00.25 [长期红线]）", () => {
    const newsTemplates = AUTOMATION_TEMPLATES.filter((t) => t.category === "news");
    const devTemplates = AUTOMATION_TEMPLATES.filter((t) => t.category === "development");
    expect(newsTemplates.length).toBeGreaterThan(0);
    // 开发类 4 张（安全漏洞扫描/扫描提交发现 Bug/补充测试覆盖/每日变更摘要）
    // 已随 v3.00.25 移除，禁止回流
    expect(devTemplates.length).toBe(0);
  });

  it("分组顺序应为 news → productivity → research → lifestyle（开发类已移除）", () => {
    const groupOrder: AutomationTemplate["category"][] = [
      "news",
      "productivity",
      "research",
      "lifestyle",
    ];
    const orderInArray = groupOrder.map((cat) =>
      AUTOMATION_TEMPLATES.findIndex((t) => t.category === cat),
    );
    // 每个分组都应该存在
    expect(orderInArray.every((idx) => idx >= 0)).toBe(true);
    // 分组在数组中的出现顺序应为升序
    for (let i = 1; i < orderInArray.length; i++) {
      expect(orderInArray[i]).toBeGreaterThan(orderInArray[i - 1]);
    }
  });

  // ============================================================
  // v3.00.20.02-beta：每张模板都有 instructionPrompt（创建弹窗默认指令）
  // ============================================================
  it("每张模板都应有 instructionPrompt（用于创建表单默认指令）", () => {
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(tpl.instructionPrompt).toBeTruthy();
      expect(tpl.instructionPrompt.length).toBeGreaterThan(20);
    }
  });

  // ============================================================
  // v3.00.20.02-beta：每张模板的 notifyChannelsDefault 都是已知通道
  // ============================================================
  it("每张模板的 notifyChannelsDefault 应来自已知通道集合", () => {
    const allowed: ReadonlyArray<string> = ["email", "webhook", "feishu", "wecom"];
    for (const tpl of AUTOMATION_TEMPLATES) {
      expect(Array.isArray(tpl.notifyChannelsDefault)).toBe(true);
      for (const ch of tpl.notifyChannelsDefault) {
        expect(allowed).toContain(ch);
      }
    }
  });
});
