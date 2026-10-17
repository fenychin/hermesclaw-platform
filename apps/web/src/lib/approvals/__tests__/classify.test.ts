/**
 * 审批分级 + 深链工具测试
 *
 * 长期红线：
 * - high/critical 风险、L4、Harness 提案、高危 triggerReason 族永远 critical-gate
 *   （批量通道绝不可放行，交互只简化不降门禁）
 * - 未知/缺失 riskLevel fail-closed 归 critical-gate
 * - returnTo 白名单：协议相对、绝对外域、伪协议一律拒绝（防 open redirect）
 */

import { describe, expect, it } from "vitest";
import {
  classifyCheckpoint,
  isBatchEligible,
} from "@/lib/approvals/classify";
import {
  buildApprovalCenterPath,
  sanitizeReturnTo,
} from "@/lib/approvals/deep-link";

describe("classifyCheckpoint · 审批分级", () => {
  it("长期红线：high/critical 风险永远重要级（无论 triggerReason 如何）", () => {
    for (const triggerReason of [
      "manual.escalation",
      "memory.policy.change",
      "skill.draft.review",
      "risk.level.high",
    ]) {
      expect(classifyCheckpoint({ riskLevel: "high", automationLevel: "L2", triggerReason })).toBe("critical-gate");
      expect(classifyCheckpoint({ riskLevel: "critical", automationLevel: "L2", triggerReason })).toBe("critical-gate");
    }
  });

  it("长期红线：L4 自动化等级永远重要级", () => {
    expect(
      classifyCheckpoint({ riskLevel: "medium", automationLevel: "L4", triggerReason: "manual.escalation" }),
    ).toBe("critical-gate");
  });

  it("长期红线：Harness 演化提案（proposalId）永远重要级", () => {
    expect(
      classifyCheckpoint({ riskLevel: "low", automationLevel: "L1", triggerReason: "eval.window.adaptive", proposalId: "prop-1" }),
    ).toBe("critical-gate");
  });

  it("长期红线：高危 triggerReason 族（L4绑定/不可逆/灰度/发布/晋升/等级升降）永远重要级", () => {
    for (const triggerReason of [
      "skill.binding.l4_approval",
      "irreversible.action",
      "canary.activation",
      "publish.review",
      "capability.promotion",
      "automation.level.l3_l4",
    ]) {
      expect(classifyCheckpoint({ riskLevel: "medium", automationLevel: "L2", triggerReason })).toBe("critical-gate");
    }
  });

  it("次要级：medium/low 配置类（绑定提案/草稿评审/策略微调/创意裁决/交付计划）", () => {
    for (const triggerReason of [
      "manual.escalation",
      "skill.draft.review",
      "memory.policy.change",
      "eval.window.adaptive",
      "eval.proposal.generated",
      "brief.decision.review",
      "plan.delivery.proposed",
    ]) {
      expect(classifyCheckpoint({ riskLevel: "medium", automationLevel: "L3", triggerReason })).toBe("standard");
      expect(classifyCheckpoint({ riskLevel: "low", automationLevel: "L2", triggerReason })).toBe("standard");
    }
  });

  it("fail-closed：缺失/未知 riskLevel 归重要级", () => {
    expect(classifyCheckpoint({ riskLevel: null, automationLevel: "L2", triggerReason: "manual.escalation" })).toBe("critical-gate");
    expect(classifyCheckpoint({ riskLevel: "unknown", automationLevel: "L2", triggerReason: "manual.escalation" })).toBe("critical-gate");
    expect(classifyCheckpoint({})).toBe("critical-gate");
  });

  it("riskLevel 大小写归一", () => {
    expect(classifyCheckpoint({ riskLevel: "High", automationLevel: "L2" })).toBe("critical-gate");
    expect(classifyCheckpoint({ riskLevel: "MEDIUM", automationLevel: "L2", triggerReason: "manual.escalation" })).toBe("standard");
  });
});

describe("isBatchEligible · 批量通道资格", () => {
  it("仅 standard + pending 可入批量", () => {
    expect(isBatchEligible({ riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "pending" })).toBe(true);
    expect(isBatchEligible({ riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "approved" })).toBe(false);
    expect(isBatchEligible({ riskLevel: "high", automationLevel: "L3", decision: "pending" })).toBe(false);
  });
});

describe("sanitizeReturnTo · 回流白名单", () => {
  it("站内相对路径放行", () => {
    expect(sanitizeReturnTo("/brain/connectors")).toBe("/brain/connectors");
    expect(sanitizeReturnTo("/workspace/chat?agent=x")).toBe("/workspace/chat?agent=x");
    expect(sanitizeReturnTo("  /approvals  ")).toBe("/approvals");
  });

  it("长期红线：协议相对/绝对外域/伪协议/裸相对一律拒绝", () => {
    expect(sanitizeReturnTo("//evil.com")).toBeNull();
    expect(sanitizeReturnTo("https://evil.com")).toBeNull();
    expect(sanitizeReturnTo("javascript:alert(1)")).toBeNull();
    expect(sanitizeReturnTo("app://x")).toBeNull();
    expect(sanitizeReturnTo("brain/connectors")).toBeNull();
    expect(sanitizeReturnTo("/\\evil")).toBeNull();
    expect(sanitizeReturnTo("/ok\r\nHost: evil")).toBeNull();
    expect(sanitizeReturnTo(null)).toBeNull();
    expect(sanitizeReturnTo("")).toBeNull();
  });
});

describe("buildApprovalCenterPath · 深链构造", () => {
  it("组合 checkpoint + 合法 returnTo + taskId", () => {
    expect(buildApprovalCenterPath({ checkpoint: "acp-1", returnTo: "/brain/connectors" })).toBe(
      "/approvals?checkpoint=acp-1&returnTo=%2Fbrain%2Fconnectors",
    );
    expect(buildApprovalCenterPath({ taskId: "task-9" })).toBe("/approvals?taskId=task-9");
    expect(buildApprovalCenterPath()).toBe("/approvals");
  });

  it("非法 returnTo 被静默剥离（不影响深链其余参数）", () => {
    expect(buildApprovalCenterPath({ checkpoint: "acp-1", returnTo: "//evil.com" })).toBe(
      "/approvals?checkpoint=acp-1",
    );
  });
});
