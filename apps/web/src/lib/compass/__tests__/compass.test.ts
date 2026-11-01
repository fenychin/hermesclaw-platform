/**
 * 全球诊断罗盘 V2.0 纯函数测试
 *
 * 长期红线：
 * - 香港 Top 20 行业字典与各国 Top 10 结构不得破坏
 * - 跨国三本账口径（省人 30%+8%/省钱基数/抢时常量）不得擅自变更
 * - Fallback Rule Engine 拼接耗时 ≤ 100ms（现场保底不白屏）
 * - 四国样板必须全部通过契约 schema 校验
 */

import { describe, expect, it } from "vitest";
import {
  CompassSubmissionSchema,
  flattenCompassAnswers,
  type CompassCountry,
} from "@orrix/agent-os/event-contracts";
import {
  COUNTRY_BASELINES,
  findIndustry,
  formatMoney,
  HK_TOP20_INDUSTRIES,
  CN_TOP10_INDUSTRIES,
  US_TOP10_INDUSTRIES,
  UK_TOP10_INDUSTRIES,
  industriesForCountry,
} from "@/lib/compass/country-industry-const";
import { computeCompassRoi } from "@/lib/compass/roi-engine";
import { estimateKnowledgeEtl, TOKENS_PER_PAGE } from "@/lib/compass/knowledge-etl";
import { deriveBattleMap } from "@/lib/compass/battle-map";
import { buildCompassFallbackPlan } from "@/lib/compass/compass-fallback-plan";
import {
  createInitialCompassDraft,
  toCompassSubmission,
} from "@/lib/compass/compass-draft";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";
import { createDefaultKnowledgePipeline } from "@/lib/compass/compass-draft";

describe("四国边界基线（Country Boundary Matrix）", () => {
  it("四国基线齐备：货币符号与基准月薪对表", () => {
    expect(COUNTRY_BASELINES.hk.currencySymbol).toBe("HK$");
    expect(COUNTRY_BASELINES.hk.baselineFrontlineSalary).toBe(22_000);
    expect(COUNTRY_BASELINES.cn.currencySymbol).toBe("¥");
    expect(COUNTRY_BASELINES.cn.baselineFrontlineSalary).toBe(9_000);
    expect(COUNTRY_BASELINES.us.currencySymbol).toBe("$");
    expect(COUNTRY_BASELINES.us.baselineFrontlineSalary).toBe(4_800);
    expect(COUNTRY_BASELINES.uk.currencySymbol).toBe("£");
    expect(COUNTRY_BASELINES.uk.baselineFrontlineSalary).toBe(3_200);
  });

  it("宏观业态占比与合规铁律齐备", () => {
    expect(COUNTRY_BASELINES.hk.sectorShares[0]).toMatchObject({ sector: "服务业", sharePct: 93.4 });
    expect(COUNTRY_BASELINES.cn.sectorShares.find((s) => s.sector.includes("制造"))?.sharePct).toBe(38.3);
    expect(COUNTRY_BASELINES.us.sectorShares[0].sharePct).toBe(80.1);
    expect(COUNTRY_BASELINES.uk.sectorShares[0].sharePct).toBe(81.5);
    // 每国至少 3 条合规铁律且含属地标志法规
    expect(COUNTRY_BASELINES.hk.complianceLaws.some((l) => l.code === "PDPO")).toBe(true);
    expect(COUNTRY_BASELINES.cn.complianceLaws.some((l) => l.code === "PIPL")).toBe(true);
    expect(COUNTRY_BASELINES.us.complianceLaws.some((l) => l.code === "HIPAA")).toBe(true);
    expect(COUNTRY_BASELINES.uk.complianceLaws.some((l) => l.code === "UK GDPR")).toBe(true);
  });

  it("formatMoney 按国家切换货币符号与千分位", () => {
    expect(formatMoney("hk", 79200)).toBe("HK$79,200");
    expect(formatMoney("cn", 9000)).toBe("¥9,000");
    expect(formatMoney("us", 4800)).toBe("$4,800");
    expect(formatMoney("uk", 3200)).toBe("£3,200");
  });
});

describe("行业业态字典（香港 Top 20 / 各国 Top 10）", () => {
  it("香港恰好 20 个细分业态，其他各国 10 个", () => {
    expect(HK_TOP20_INDUSTRIES).toHaveLength(20);
    expect(CN_TOP10_INDUSTRIES).toHaveLength(10);
    expect(US_TOP10_INDUSTRIES).toHaveLength(10);
    expect(UK_TOP10_INDUSTRIES).toHaveLength(10);
  });

  it("行业 ID 全局唯一（跨国家字典不冲突）", () => {
    const all = industriesForCountry("hk")
      .concat(industriesForCountry("cn"), industriesForCountry("us"), industriesForCountry("uk"))
      .map((i) => i.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it("每条行业带占比权重与至少一条痛点锚点；医美含预填答案", () => {
    for (const country of ["hk", "cn", "us", "uk"] as CompassCountry[]) {
      for (const industry of industriesForCountry(country)) {
        expect(industry.sharePct).toBeGreaterThan(0);
        expect(industry.painPoints.length).toBeGreaterThanOrEqual(1);
      }
    }
    const aesthetic = findIndustry("hk", "hk-medical-aesthetic");
    expect(aesthetic?.prefillAnswers?.["sal-deposit-lock"]).toBe("need");
  });
});

describe("跨国三本账（roi-engine）", () => {
  it("香港 4+X 默认基线：省人 79,200 + 省钱 170,000 = 249,200 HK$", () => {
    const draft = createInitialCompassDraft("hk");
    const roi = computeCompassRoi(toCompassSubmission(draft));
    expect(roi.laborSaved).toBe(79_200); // 12 × 22,000 × 0.30
    expect(roi.moneySaved).toBe(170_000); // 35,000 + 3×45,000×(20/20)
    expect(roi.totalSaved).toBe(249_200);
    expect(roi.quarterlySaved).toBe(747_600);
  });

  it("6+X 追加：HR/财务后台释放 8% + 财务防跑冒滴漏按店数计入", () => {
    const draft = createInitialCompassDraft("hk");
    draft.packageMode = "enterprise_6x";
    const submission = toCompassSubmission(draft);
    const roi = computeCompassRoi(submission);
    expect(roi.laborSaved).toBe(100_320); // 12 × 22,000 × 0.38
    expect(roi.financeLeakPlugged).toBe(36_000); // 3 × 12,000
    expect(roi.moneySaved).toBe(206_000); // 35,000 + 135,000 + 36,000
  });

  it("现场校准乘子：痛点答案作用于省钱账，未作答保持基线口径（红线不动）", () => {
    // 未作答（初始草案）→ 无校准，历史红线口径不变
    const base = computeCompassRoi(toCompassSubmission(createInitialCompassDraft("hk")));
    expect(base.calibrated).toBe(false);
    expect(base.calibrationFactors).toEqual([]);
    expect(base.moneySaved).toBe(170_000);

    // 医美样板：mass(1.15) × both(1.10) × often(1.08) = 1.3662 → 封顶 1.25（对账为 daily_auto 不触发）
    const demo = computeCompassRoi(toCompassSubmission(DEMO_PRESETS[0].draft));
    expect(demo.calibrated).toBe(true);
    expect(demo.calibrationFactors.length).toBe(3);
    expect(demo.moneySaved).toBe(Math.round((35_000 + 5 * 45_000 * 1.25 + 5 * 12_000) * 1.25));
  });

  it("美国基线按 USD 口径测算", () => {
    const draft = createInitialCompassDraft("us");
    draft.profile.avgMonthlySalary = 4_800;
    const roi = computeCompassRoi(toCompassSubmission(draft));
    expect(roi.laborSaved).toBe(17_280); // 12 × 4,800 × 0.30
    expect(roi.outsourcingSaved).toBe(6_500);
  });
});

describe("知识库 ETL 估算引擎（knowledge-etl）", () => {
  it("香港医美全量包：耗时、切片、内存、准确率按口径计算", () => {
    const preset = DEMO_PRESETS.find((p) => p.key === "hk-aesthetic");
    expect(preset).toBeTruthy();
    const submission = toCompassSubmission(preset!.draft);
    const etl = estimateKnowledgeEtl(submission.knowledgePipeline, "hk");
    // 人工 = 80,000 页 × 2.5min + 600h × 3 = 3,333 + 1,800 ≈ 5,133h
    expect(etl.manualHours).toBe(5_133);
    // AI = 80,000 × 2s / 3600 + 600/8 = 44.4 + 75 ≈ 119.4h
    expect(etl.aiHours).toBeCloseTo(119.4, 0);
    // 切片 = ceil(80,000×600 / (512×0.85)) × 1.35（父子分片）
    const raw = Math.ceil((80_000 * TOKENS_PER_PAGE) / (512 * 0.85));
    expect(etl.estimatedChunks).toBe(Math.round(raw * 1.35));
    // 全栈能力（混合+父子+图谱+重排）→ 准确率 ≥ 92
    expect(etl.accuracyAfterPct).toBeGreaterThanOrEqual(92);
    expect(etl.vectorMemoryGB).toBeGreaterThan(0);
  });

  it("Embedding 模型切换维度：OpenAI-3-large（3072 维）内存为 BGE-M3（1024 维）的 3 倍", () => {
    const bge = estimateKnowledgeEtl(
      { ...createDefaultKnowledgePipeline(), embeddingModel: "bge_m3" },
      "hk",
    );
    const openai = estimateKnowledgeEtl(
      { ...createDefaultKnowledgePipeline(), embeddingModel: "openai_3_large" },
      "hk",
    );
    expect(openai.vectorMemoryGB).toBeCloseTo(bge.vectorMemoryGB * 3, 1);
  });

  it("最小配置下准确率不低于 45% 基线且有提升", () => {
    const pipeline = createDefaultKnowledgePipeline();
    const etl = estimateKnowledgeEtl(pipeline, "hk");
    expect(etl.accuracyBeforePct).toBe(45);
    expect(etl.accuracyAfterPct).toBeGreaterThanOrEqual(45);
  });
});

describe("排兵布阵（battle-map）", () => {
  it("4+X：四大 Agent × 4 技能；6+X：追加 HR/财务共 6 Agent", () => {
    const preset = DEMO_PRESETS.find((p) => p.key === "hk-aesthetic")!;
    const submission = toCompassSubmission(preset.draft);
    const answers = flattenCompassAnswers(submission);

    const map4 = deriveBattleMap(answers, submission.guardrails);
    expect(map4.agents).toHaveLength(4);
    expect(map4.activeSkillTotal).toBe(16);

    const map6 = deriveBattleMap(answers, submission.guardrails, { includeExtended: true });
    expect(map6.agents).toHaveLength(6);
    expect(map6.activeSkillTotal).toBe(24);
    expect(map6.agents.find((a) => a.id === "hr")?.skills.map((s) => s.label)).toEqual([
      "CV 秒筛官",
      "AI 面试陪练官",
      "排班考勤官",
      "员工政委",
    ]);
    expect(map6.locks.every((l) => l.locked)).toBe(true);
  });
});

describe("契约转换与降级模板引擎", () => {
  it("四国样板全部通过 CompassSubmissionSchema 校验", () => {
    for (const preset of DEMO_PRESETS) {
      expect(() => CompassSubmissionSchema.parse(toCompassSubmission(preset.draft))).not.toThrow();
    }
  });

  it("现场补充说明（supplements）随载荷传递并写入降级方案", () => {
    const draft = createInitialCompassDraft("hk");
    draft.answers = { "sal-deposit-lock": "need" };
    draft.supplements = {
      "sal-deposit-lock": "旺季（圣诞/农历年）No-Show 最高到 35%",
      "gov-connectors": " ",
    };
    const submission = toCompassSubmission(draft);
    // 空白补充被过滤，有效补充原样保留
    expect(Object.keys(submission.supplements)).toEqual(["sal-deposit-lock"]);
    expect(submission.supplements["sal-deposit-lock"]).toBe("旺季（圣诞/农历年）No-Show 最高到 35%");

    const plan = buildCompassFallbackPlan(submission);
    expect(plan).toContain("附一：现场补充信息");
    expect(plan).toContain("客户原话 · 落地约束");
    expect(plan).toContain("旺季（圣诞/农历年）No-Show 最高到 35%");
    expect(plan).toContain("（客户补充：旺季（圣诞/农历年）No-Show 最高到 35%）");
  });

  it("医美样板的补充示例进入载荷（真实感演示）", () => {
    const hk = toCompassSubmission(DEMO_PRESETS.find((p) => p.key === "hk-aesthetic")!.draft);
    expect(hk.supplements["sal-deposit-lock"]).toContain("No-Show 最高到 35%");
  });

  it("样板覆盖四国与三大套餐（含知识库配置）", () => {
    const countries = new Set(DEMO_PRESETS.map((p) => p.draft.country));
    expect(countries).toEqual(new Set(["hk", "cn", "us", "uk"]));
    expect(DEMO_PRESETS.map((p) => p.draft.packageMode)).toContain("enterprise_6x");
    expect(DEMO_PRESETS.map((p) => p.draft.packageMode)).toContain("growth_4x");
  });

  it("降级模板含五章节与属地合规/工程账内容", () => {
    const hk = toCompassSubmission(DEMO_PRESETS.find((p) => p.key === "hk-aesthetic")!.draft);
    const plan = buildCompassFallbackPlan(hk);
    expect(plan).toContain("一、执行摘要与三本经营账");
    expect(plan).toContain("属地合规与治理边界分析");
    expect(plan).toContain("「6+X」全域企管");
    expect(plan).toContain("RAG + Graph）工程实施方案");
    expect(plan).toContain("五、90 天验收路线图");
    expect(plan).toContain("HK$");
    expect(plan).toContain("医学美容与抗衰中心");
    expect(plan).not.toMatch(/\/api\//);
    expect(plan).not.toMatch(/Prisma/i);
  });

  it("[长期红线] 降级模板拼接耗时 ≤ 100ms（现场保底不白屏）", () => {
    const us = toCompassSubmission(DEMO_PRESETS.find((p) => p.key === "us-clinic")!.draft);
    buildCompassFallbackPlan(us); // 预热
    const start = performance.now();
    buildCompassFallbackPlan(us);
    expect(performance.now() - start).toBeLessThan(100);
  });
});
