/**
 * 数字员工定制蓝图测试（compass-agent-blueprint）
 *
 * 长期红线：
 * - 套餐拓扑是数字员工定制核心指导基础：active 必须携带问卷证据（答案 label + 客户补充）
 * - recommended 只能来自行业锚点或历史高频（≥30% 命中率），不得凭空推荐
 * - HR/财务仅在 6+X 进入蓝图
 */

import { describe, expect, it } from "vitest";
import { createInitialCompassDraft, toCompassSubmission } from "@/lib/compass/compass-draft";
import { deriveAgentBlueprint } from "@/lib/compass/compass-agent-blueprint";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";

describe("deriveAgentBlueprint（数字员工定制蓝图）", () => {
  it("4+X：四大前线 Agent × 4 技能，HR/财务不进入蓝图", () => {
    const draft = createInitialCompassDraft("hk");
    const blueprint = deriveAgentBlueprint(toCompassSubmission(draft));
    expect(blueprint.agents).toHaveLength(4);
    expect(blueprint.agents.map((a) => a.id)).toEqual(["marketing", "sales", "support", "ops"]);
    for (const agent of blueprint.agents) expect(agent.skills).toHaveLength(4);
  });

  it("6+X 样板：24 技能全部 active 且携带问卷证据（答案 label + 客户补充原话）", () => {
    const submission = toCompassSubmission(DEMO_PRESETS[0].draft);
    const blueprint = deriveAgentBlueprint(submission);
    expect(blueprint.agents).toHaveLength(6);
    expect(blueprint.activeSkillTotal).toBe(24);

    // 证据抽检：定金锁客官 ← sal-deposit-lock=need + 医美样板客户补充
    const sales = blueprint.agents.find((a) => a.id === "sales")!;
    const deposit = sales.skills.find((s) => s.id === "sal-deposit")!;
    expect(deposit.status).toBe("active");
    expect(deposit.evidence?.answerLabels.join()).toContain("收款");
    expect(deposit.evidence?.supplement).toContain("No-Show 最高到 35%");
  });

  it("行业推荐：选医美行业但未作答 → 行业锚点题推荐为 recommended（附理由）", () => {
    const draft = createInitialCompassDraft("hk");
    draft.profile.industryId = "hk-medical-aesthetic";
    const submission = toCompassSubmission(draft);
    const blueprint = deriveAgentBlueprint(submission);

    const sales = blueprint.agents.find((a) => a.id === "sales")!;
    const deposit = sales.skills.find((s) => s.id === "sal-deposit")!;
    // 医美 prefill 含 sal-deposit-lock，但此处未应用 prefill（未作答）→ recommended
    expect(deposit.status).toBe("recommended");
    expect(deposit.recommendationReason).toContain("行业最佳适配");

    // 已作答且未激活的题 → pending 而非 recommended（证据优先于推荐）
    const support = blueprint.agents.find((a) => a.id === "support")!;
    const review = support.skills.find((s) => s.id === "sup-review")!;
    expect(review.status).toBe("pending");
  });

  it("历史高频洞察：命中率 ≥30% 的场景升级为 recommended", () => {
    const draft = createInitialCompassDraft("hk"); // 无行业无作答
    const submission = toCompassSubmission(draft);
    const withoutInsight = deriveAgentBlueprint(submission);
    expect(withoutInsight.recommendedTotal).toBe(0);

    // 高频洞察：ops-morning-brief 出现在多数历史方案
    const withInsight = deriveAgentBlueprint(submission, {
      "ops-morning-brief": 8,
      "ops-cross-store": 5,
      "ops-three-level-urge": 5,
      "ops-top-sales-coach": 5,
      // 其他 20 题各 1 次 → 总计 8+5+5+5+20=43，morning-brief 8/43≈19%?
    });
    // 直接构造 ≥30%：只统计少数题
    const concentrated = deriveAgentBlueprint(submission, { "ops-morning-brief": 7, "ops-cross-store": 3 });
    const ops = concentrated.agents.find((a) => a.id === "ops")!;
    expect(ops.skills.find((s) => s.id === "ops-brief")!.status).toBe("recommended");
    expect(ops.skills.find((s) => s.id === "ops-brief")!.recommendationReason).toContain("历史高频");
    expect(concentrated.insightNote).toContain("历史方案");
    void withInsight;
  });

  it("每个 Agent 输出定制要点（customizationSummary）", () => {
    const submission = toCompassSubmission(DEMO_PRESETS[0].draft);
    const blueprint = deriveAgentBlueprint(submission);
    for (const agent of blueprint.agents) {
      expect(agent.customizationSummary).toContain(agent.name);
      expect(agent.customizationSummary).toContain("4 项已确认");
    }
  });
});
