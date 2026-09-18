// @vitest-environment node
/**
 * M5 / Prompt 7 · experiment-service 单测
 *
 * 覆盖：
 * - aggregatePrimaryMetric：ctr 比率型按总量重算（不均值）/ impressions=0 → null /
 *   completionRate 过滤 null 取均值 / 计数·金额型求和 roundTo 2 / 空行 → null
 * - pickWinner 四段判定（注入 6，方法写入 decisionReason）：无有效值 → 不足以判定 /
 *   样本量低于阈值 → 不足以判定 / 相对差 ≥ 容差 → 唯一胜出 / 相对差 < 容差 → 平票；
 *   decisionReason 精确文案（方法前缀 + 结果段）
 * - generateRetrospective 三分离硬 schema（注入 1）：facts 3 条固定 /
 *   inferences 胜出 high + 次优 medium、不足 low、链不完整额外 low /
 *   hypotheses 胜出稳定性 + 维度轮转 + 原始假设边界；retrospectiveSchema 校验通过
 * - createExperiment：CAMPAIGN_NOT_FOUND / VARIANT_DUPLICATE_ID / 显式与自动圈选 /
 *   VARIANT_TASK_NOT_IN_CAMPAIGN / VARIANT_EMPTY_SELECTION / VARIANT_SELECTION_OVERLAP
 *   （圈选互斥）/ 审计 metadata.selectionSources + selectionSizes
 * - concludeExperiment：EXPERIMENT_NOT_FOUND / EXPERIMENT_ALREADY_CONCLUDED（409 终态）/
 *   聚合回填（variants sampleSize + metricsSummary）/ 胜出与不足以判定两路径 /
 *   审计 metadata.variantStats + retrospectiveSections
 * - getExperiment / listExperiments
 *
 * 注：attribution-resolver 不 mock（其被引用部分均为纯函数），
 * 自动圈选走真实 readFrozenAttributionDimension 维度解析。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import { AppException } from "@/lib/server/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import {
  aggregatePrimaryMetric,
  pickWinner,
  generateRetrospective,
  createExperiment,
  concludeExperiment,
  getExperiment,
  listExperiments,
  DEFAULT_MIN_SAMPLE_PER_VARIANT,
  DEFAULT_TIE_TOLERANCE_RATIO,
  retrospectiveSchema,
  type MetricAggregateRow,
  type RetrospectiveVariantStat,
  type WinnerPickVariantStat,
} from "../experiment-service"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: vi.fn() },
    publishTask: { findMany: vi.fn() },
    experiment: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    performanceMetric: { findMany: vi.fn() },
  },
}))

vi.mock("@/lib/server/content-factory/audit", () => ({
  recordContentFactoryAudit: vi.fn().mockResolvedValue(undefined),
}))

const campaignFindFirst = vi.mocked(prisma.campaign.findFirst, true)
const publishTaskFindMany = vi.mocked(prisma.publishTask.findMany, true)
const experimentFindFirst = vi.mocked(prisma.experiment.findFirst, true)
const experimentFindMany = vi.mocked(prisma.experiment.findMany, true)
const experimentCreate = vi.mocked(prisma.experiment.create, true)
const experimentUpdate = vi.mocked(prisma.experiment.update, true)
const metricFindMany = vi.mocked(prisma.performanceMetric.findMany, true)
const audit = vi.mocked(recordContentFactoryAudit)

// ==============================
// fixtures
// ==============================

function metricRow(partial: Partial<MetricAggregateRow> = {}): MetricAggregateRow {
  return {
    impressions: 0,
    views: null,
    watch3sRate: null,
    completionRate: null,
    clicks: null,
    engagements: null,
    leads: null,
    conversions: null,
    revenue: null,
    ...partial,
  }
}

function variantStat(partial: Partial<WinnerPickVariantStat> = {}): WinnerPickVariantStat {
  return {
    id: "vA",
    name: "变体 A",
    value: "hook-a",
    sampleSize: 3,
    primaryValue: 0.03,
    ...partial,
  }
}

function retroStat(partial: Partial<RetrospectiveVariantStat> = {}): RetrospectiveVariantStat {
  return {
    id: "vA",
    name: "变体 A",
    value: "xiaohongshu",
    dimension: "channel",
    sampleSize: 3,
    primaryValue: 0.028814,
    impressions: 29500,
    views: 18900,
    clicks: 850,
    engagements: 800,
    leads: 24,
    conversions: 14,
    revenue: 295,
    chainCompleteCount: 3,
    ...partial,
  }
}

type MetricDbRow = MetricAggregateRow & { attribution: Record<string, unknown> }

function metricDbRow(partial: Partial<MetricDbRow> = {}): MetricDbRow {
  return {
    impressions: 0,
    views: null,
    watch3sRate: null,
    completionRate: null,
    clicks: null,
    engagements: null,
    leads: null,
    conversions: null,
    revenue: null,
    attribution: { chainComplete: true },
    ...partial,
  }
}

const EXPERIMENT_VARIANTS = [
  { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu", publishTaskIds: ["t-1", "t-2", "t-3"] },
  { id: "vB", name: "变体 B", dimension: "channel", value: "shipinhao", publishTaskIds: ["t-4", "t-5", "t-6"] },
]

function draftExperiment(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-1",
    workspaceId: "ws-1",
    campaignId: "c-1",
    hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
    primaryMetric: "ctr",
    status: "DRAFT",
    winningVariantId: null,
    decisionReason: null,
    retrospective: null,
    variants: EXPERIMENT_VARIANTS,
    createdBy: "admin-1",
    createdAt: new Date("2026-09-15T00:00:00.000Z"),
    updatedAt: new Date("2026-09-15T00:00:00.000Z"),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

// ==============================
// aggregatePrimaryMetric
// ==============================

describe("aggregatePrimaryMetric · 主指标聚合（注入 6）", () => {
  it("空行 → null", () => {
    expect(aggregatePrimaryMetric([], "ctr")).toBeNull()
    expect(aggregatePrimaryMetric([], "conversions")).toBeNull()
  })

  it("ctr 按总量重算：∑clicks/∑impressions（不均值），roundTo 6", () => {
    const value = aggregatePrimaryMetric(
      [metricRow({ impressions: 12000, clicks: 410 }), metricRow({ impressions: 9500, clicks: 260 })],
      "ctr",
    )
    expect(value).toBe(0.031163) // 670 / 21500 = 0.03116279…
  })

  it("ctr：impressions 合计为 0 → null（除零防御）", () => {
    expect(aggregatePrimaryMetric([metricRow({ impressions: 0, clicks: 410 })], "ctr")).toBeNull()
  })

  it("ctr：clicks 缺失按 0 计 → 0", () => {
    expect(aggregatePrimaryMetric([metricRow({ impressions: 100 })], "ctr")).toBe(0)
  })

  it("completionRate 过滤 null 取均值（schema 约定：完播率=均值）", () => {
    const value = aggregatePrimaryMetric(
      [metricRow({ completionRate: 0.42 }), metricRow(), metricRow({ completionRate: 0.6 })],
      "completionRate",
    )
    expect(value).toBe(0.51)
  })

  it("completionRate 全 null → null", () => {
    expect(aggregatePrimaryMetric([metricRow(), metricRow()], "completionRate")).toBeNull()
  })

  it("计数型求和（null 按 0），roundTo 2", () => {
    const value = aggregatePrimaryMetric(
      [metricRow({ conversions: 3 }), metricRow(), metricRow({ conversions: 2.25 })],
      "conversions",
    )
    expect(value).toBe(5.25)
  })

  it("金额型求和 roundTo 2", () => {
    const value = aggregatePrimaryMetric(
      [metricRow({ revenue: 120.5 }), metricRow({ revenue: 860.5 })],
      "revenue",
    )
    expect(value).toBe(981)
  })
})

// ==============================
// pickWinner
// ==============================

describe("pickWinner · 胜出判定四段（注入 6）", () => {
  it("任一变体无有效值 → 不足以判定（winningVariantId=null）", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", primaryValue: null }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b" }),
      ],
      primaryMetric: "ctr",
      minSamplePerVariant: DEFAULT_MIN_SAMPLE_PER_VARIANT,
      tieToleranceRatio: DEFAULT_TIE_TOLERANCE_RATIO,
    })
    expect(result.winningVariantId).toBeNull()
    expect(result.decisionReason).toContain("无有效主指标值")
    expect(result.decisionReason).toContain("vA（变体 A）")
  })

  it("样本量低于阈值 → 不足以判定，文案含（样本 N<阈值）", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", sampleSize: 3, primaryValue: 0.04 }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b", sampleSize: 2, primaryValue: 0.02 }),
      ],
      primaryMetric: "ctr",
      minSamplePerVariant: 3,
      tieToleranceRatio: DEFAULT_TIE_TOLERANCE_RATIO,
    })
    expect(result.winningVariantId).toBeNull()
    expect(result.decisionReason).toContain("样本量低于阈值")
    expect(result.decisionReason).toContain("vB（样本 2<3）")
  })

  it("相对差 ≥ 容差 → 唯一胜出，文案含取值与 +X.X%", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", value: "hook-a", sampleSize: 3, primaryValue: 0.028814 }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b", sampleSize: 3, primaryValue: 0.026538 }),
      ],
      primaryMetric: "ctr",
      minSamplePerVariant: 3,
      tieToleranceRatio: 0.05,
    })
    expect(result.winningVariantId).toBe("vA")
    expect(result.decisionReason).toContain("变体 vA（变体 A，取值「hook-a」）胜出")
    expect(result.decisionReason).toContain("+8.6%") // (0.028814-0.026538)/0.026538 = 8.58%
    expect(result.decisionReason).toContain("vA=0.028814（样本 3） vs vB=0.026538（样本 3）")
  })

  it("相对差 < 容差 → 平票（winningVariantId=null）", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", sampleSize: 5, primaryValue: 1.1 }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b", sampleSize: 5, primaryValue: 1.0 }),
      ],
      primaryMetric: "conversions",
      minSamplePerVariant: 3,
      tieToleranceRatio: 0.2,
    })
    expect(result.winningVariantId).toBeNull()
    expect(result.decisionReason).toContain("平票")
    expect(result.decisionReason).toContain("低于容差，不判定胜出")
    expect(result.decisionReason).toContain("vA=1.1（样本 5） vs vB=1（样本 5）")
  })

  it("decisionReason 方法前缀完整：主指标算法 + 最小样本量 + 平票容差", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", primaryValue: 0.04 }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b", primaryValue: 0.02 }),
      ],
      primaryMetric: "ctr",
      minSamplePerVariant: 3,
      tieToleranceRatio: 0.05,
    })
    expect(result.decisionReason).toContain("胜出判定方法：primaryMetric=ctr")
    expect(result.decisionReason).toContain("ctr 按 ∑clicks/∑impressions，比率型按总量重算")
    expect(result.decisionReason).toContain("completionRate 取均值；计数/金额型求和")
    expect(result.decisionReason).toContain("最小样本量阈值=每变体≥3 条指标记录")
    expect(result.decisionReason).toContain("平票容差=相对差<5.0%")
  })

  it("次高值为 0 且最高值 > 0 → 视为非平票（胜出）", () => {
    const result = pickWinner({
      variantStats: [
        variantStat({ id: "vA", name: "变体 A", primaryValue: 5 }),
        variantStat({ id: "vB", name: "变体 B", value: "hook-b", primaryValue: 0 }),
      ],
      primaryMetric: "conversions",
      minSamplePerVariant: 3,
      tieToleranceRatio: 0.05,
    })
    expect(result.winningVariantId).toBe("vA")
    expect(result.decisionReason).toContain("胜出")
  })
})

// ==============================
// generateRetrospective
// ==============================

describe("generateRetrospective · 三分离复盘（注入 1）", () => {
  const winnerDecision = pickWinner({
    variantStats: [
      retroStat({}),
      retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 0.026538, chainCompleteCount: 2 }),
    ],
    primaryMetric: "ctr",
    minSamplePerVariant: 3,
    tieToleranceRatio: 0.05,
  })

  it("胜出场景：facts 3 条固定（主指标 / 曝光-点击 / 归因链完整性）", () => {
    const retro = generateRetrospective({
      hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
      primaryMetric: "ctr",
      variantStats: [
        retroStat({}),
        retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 0.026538, chainCompleteCount: 2 }),
      ],
      winningVariantId: winnerDecision.winningVariantId,
      decisionReason: winnerDecision.decisionReason,
    })
    expect(retro.facts).toHaveLength(3)
    expect(retro.facts.map((fact) => fact.metric)).toEqual([
      "primaryMetric:ctr",
      "impressions/views/clicks",
      "attributionChainComplete",
    ])
    expect(retro.facts[0]?.values).toEqual({ vA: 0.028814, vB: 0.026538 })
    expect(retro.facts[0]?.sampleSizes).toEqual({ vA: 3, vB: 3 })
    expect(retro.facts[2]?.values).toEqual({ vA: 1, vB: 0.6667 }) // chainCompleteCount/sampleSize，roundTo 4
  })

  it("胜出场景：inferences 胜出 high + 次优 medium + 链不完整额外 low", () => {
    const retro = generateRetrospective({
      hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
      primaryMetric: "ctr",
      variantStats: [
        retroStat({}),
        retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 0.026538, chainCompleteCount: 2 }),
      ],
      winningVariantId: winnerDecision.winningVariantId,
      decisionReason: winnerDecision.decisionReason,
    })
    expect(retro.inferences).toHaveLength(3)
    expect(retro.inferences[0]?.confidence).toBe("high")
    expect(retro.inferences[0]?.basis).toBe("facts:primaryMetric:ctr")
    expect(retro.inferences[1]?.confidence).toBe("medium")
    expect(retro.inferences[2]?.confidence).toBe("low")
    expect(retro.inferences[2]?.basis).toBe("facts:attributionChainComplete")
  })

  it("胜出场景：hypotheses 稳定性 + 维度轮转（channel→locale）+ 原始假设边界", () => {
    const retro = generateRetrospective({
      hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
      primaryMetric: "ctr",
      variantStats: [
        retroStat({}),
        retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 0.026538, chainCompleteCount: 2 }),
      ],
      winningVariantId: winnerDecision.winningVariantId,
      decisionReason: winnerDecision.decisionReason,
    })
    expect(retro.hypotheses).toHaveLength(3)
    expect(retro.hypotheses[0]?.variable).toBe("channel=xiaohongshu")
    expect(retro.hypotheses[0]?.suggestedMetric).toBe("ctr")
    // ATTRIBUTION_DIMENSIONS = [template, creativeAngle, hook, channel, locale, assetVersion] → channel(3) 的下一位是 locale(4)
    expect(retro.hypotheses[1]?.variable).toBe("locale")
    expect(retro.hypotheses[2]?.variable).toBe("小红书渠道的痛点开场脚本 CTR 更高")
    expect(retro.hypotheses[2]?.suggestedMetric).toBe("conversions") // ctr 实验建议下一轮看转化
  })

  it("胜出场景：method=decisionReason、generatedAt 为 ISO 字符串、通过 retrospectiveSchema 硬校验", () => {
    const retro = generateRetrospective({
      hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
      primaryMetric: "ctr",
      variantStats: [
        retroStat({}),
        retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 0.026538, chainCompleteCount: 2 }),
      ],
      winningVariantId: winnerDecision.winningVariantId,
      decisionReason: winnerDecision.decisionReason,
    })
    expect(retro.method).toBe(winnerDecision.decisionReason)
    expect(() => new Date(retro.generatedAt).toISOString()).not.toThrow()
    const parsed = retrospectiveSchema.safeParse(retro)
    expect(parsed.success).toBe(true)
  })

  it("不足以判定场景：inferences 仅 1 条 low；hypotheses 首条为样本量补充（suggestedMetric 交叉）", () => {
    const stats = [
      retroStat({ primaryValue: 5, chainCompleteCount: 3 }),
      retroStat({ id: "vB", name: "变体 B", value: "shipinhao", primaryValue: 4, chainCompleteCount: 3 }),
    ]
    const tie = pickWinner({
      variantStats: stats,
      primaryMetric: "conversions",
      minSamplePerVariant: 10,
      tieToleranceRatio: 0.05,
    })
    const retro = generateRetrospective({
      hypothesis: "痛点开场提升转化",
      primaryMetric: "conversions",
      variantStats: stats,
      winningVariantId: tie.winningVariantId, // 样本不足 → null
      decisionReason: tie.decisionReason,
    })
    expect(retro.inferences).toHaveLength(1)
    expect(retro.inferences[0]?.confidence).toBe("low")
    expect(retro.hypotheses[0]?.variable).toBe("样本量")
    expect(retro.hypotheses[1]?.suggestedMetric).toBe("ctr") // 非 ctr 实验 → 建议下一轮看 ctr
    expect(retrospectiveSchema.safeParse(retro).success).toBe(true)
  })
})

// ==============================
// createExperiment
// ==============================

const CREATE_INPUT = {
  campaignId: "c-1",
  hypothesis: "小红书渠道的痛点开场脚本 CTR 更高",
  primaryMetric: "ctr" as const,
  variants: [
    { id: "vA", name: "变体 A", dimension: "channel" as const, value: "xiaohongshu", publishTaskIds: ["t-1", "t-2"] },
    { id: "vB", name: "变体 B", dimension: "channel" as const, value: "shipinhao", publishTaskIds: ["t-3"] },
  ],
}

describe("createExperiment · 创建实验（DRAFT + 圈选互斥）", () => {
  it("Campaign 不存在 → CAMPAIGN_NOT_FOUND 404", async () => {
    campaignFindFirst.mockResolvedValue(null as never)
    await expect(createExperiment("ws-1", "admin-1", CREATE_INPUT)).rejects.toMatchObject({
      errorCode: "CAMPAIGN_NOT_FOUND",
      httpStatus: 404,
    })
  })

  it("变体 id 重复 → VARIANT_DUPLICATE_ID 400", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    await expect(
      createExperiment("ws-1", "admin-1", {
        ...CREATE_INPUT,
        variants: [
          { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu", publishTaskIds: ["t-1"] },
          { id: "vA", name: "变体 B", dimension: "channel", value: "shipinhao", publishTaskIds: ["t-2"] },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "VARIANT_DUPLICATE_ID", httpStatus: 400 })
  })

  it("显式圈选成功：DRAFT 创建 + 审计 metadata.selectionSources/selectionSizes", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    publishTaskFindMany.mockResolvedValue([{ id: "t-1" }, { id: "t-2" }, { id: "t-3" }] as never)
    experimentCreate.mockResolvedValue({ id: "exp-1" } as never)

    const created = await createExperiment("ws-1", "admin-1", CREATE_INPUT)
    expect(created).toMatchObject({ id: "exp-1" })

    const createArgs = experimentCreate.mock.calls[0]?.[0] as {
      data: { status: string; campaignId: string; primaryMetric: string; variants: unknown[] }
    }
    expect(createArgs.data.status).toBe("DRAFT")
    expect(createArgs.data.campaignId).toBe("c-1")
    expect(createArgs.data.primaryMetric).toBe("ctr")
    expect(createArgs.data.variants).toEqual([
      { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu", publishTaskIds: ["t-1", "t-2"] },
      { id: "vB", name: "变体 B", dimension: "channel", value: "shipinhao", publishTaskIds: ["t-3"] },
    ])
    expect(metricFindMany).not.toHaveBeenCalled() // 全显式圈选无需读取 attribution

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        actorId: "admin-1",
        action: AuditAction.GROWTH_EXPERIMENT_CREATE,
        entityType: "experiment",
        entityId: "exp-1",
        metadata: expect.objectContaining({
          selectionSources: { vA: "explicit", vB: "explicit" },
          selectionSizes: { vA: 2, vB: 1 },
        }),
      }),
    )
  })

  it("自动圈选成功：按冻结 attribution[dimension]===value 匹配，来源标记 auto", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    publishTaskFindMany.mockResolvedValue([{ id: "t-1" }, { id: "t-2" }, { id: "t-3" }] as never)
    metricFindMany.mockResolvedValue([
      { publishTaskId: "t-1", attribution: { channel: "xiaohongshu" } },
      { publishTaskId: "t-2", attribution: { channel: "xiaohongshu" } },
      { publishTaskId: "t-3", attribution: { channel: "shipinhao" } },
    ] as never)
    experimentCreate.mockResolvedValue({ id: "exp-1" } as never)

    await createExperiment("ws-1", "admin-1", {
      ...CREATE_INPUT,
      variants: [
        { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu" },
        { id: "vB", name: "变体 B", dimension: "channel", value: "shipinhao" },
      ],
    })

    const createArgs = experimentCreate.mock.calls[0]?.[0] as { data: { variants: Array<{ publishTaskIds: string[] }> } }
    expect(createArgs.data.variants[0]?.publishTaskIds).toEqual(["t-1", "t-2"])
    expect(createArgs.data.variants[1]?.publishTaskIds).toEqual(["t-3"])
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ selectionSources: { vA: "auto", vB: "auto" } }),
      }),
    )
  })

  it("自动圈选命中 0 个任务 → VARIANT_EMPTY_SELECTION 400", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    publishTaskFindMany.mockResolvedValue([{ id: "t-1" }] as never)
    metricFindMany.mockResolvedValue([{ publishTaskId: "t-1", attribution: { channel: "xiaohongshu" } }] as never)

    await expect(
      createExperiment("ws-1", "admin-1", {
        ...CREATE_INPUT,
        variants: [
          { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu" },
          { id: "vB", name: "变体 B", dimension: "channel", value: "douyin" },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "VARIANT_EMPTY_SELECTION", httpStatus: 400 })
  })

  it("显式圈选含不属于 Campaign 的任务 → VARIANT_TASK_NOT_IN_CAMPAIGN 400", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    publishTaskFindMany.mockResolvedValue([{ id: "t-1" }] as never)

    await expect(
      createExperiment("ws-1", "admin-1", {
        ...CREATE_INPUT,
        variants: [
          { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu", publishTaskIds: ["t-9"] },
          { id: "vB", name: "变体 B", dimension: "channel", value: "shipinhao", publishTaskIds: ["t-1"] },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "VARIANT_TASK_NOT_IN_CAMPAIGN", httpStatus: 400 })
  })

  it("同一任务被两个变体圈选 → VARIANT_SELECTION_OVERLAP 400（互斥纪律）", async () => {
    campaignFindFirst.mockResolvedValue({ id: "c-1", name: "活动" } as never)
    publishTaskFindMany.mockResolvedValue([{ id: "t-1" }, { id: "t-2" }, { id: "t-3" }] as never)

    await expect(
      createExperiment("ws-1", "admin-1", {
        ...CREATE_INPUT,
        variants: [
          { id: "vA", name: "变体 A", dimension: "channel", value: "xiaohongshu", publishTaskIds: ["t-1", "t-2"] },
          { id: "vB", name: "变体 B", dimension: "channel", value: "shipinhao", publishTaskIds: ["t-2", "t-3"] },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "VARIANT_SELECTION_OVERLAP", httpStatus: 400 })
  })
})

// ==============================
// concludeExperiment
// ==============================

describe("concludeExperiment · 实验结论（DRAFT → CONCLUDED 不可逆）", () => {
  function mockConcludePrisma() {
    experimentFindFirst.mockResolvedValue(draftExperiment() as never)
    // 逐变体查询：vA（t-1/t-2/t-3）→ vB（t-4/t-5/t-6）
    metricFindMany
      .mockResolvedValueOnce([
        metricDbRow({ impressions: 12000, views: 8000, completionRate: 0.42, clicks: 410, engagements: 300, leads: 10, conversions: 6, revenue: 120.5 }),
        metricDbRow({ impressions: 9500, views: 6100, completionRate: 0.5, clicks: 260, engagements: 280, leads: 8, conversions: 5, revenue: 98 }),
        metricDbRow({ impressions: 8000, views: 4800, clicks: 180, engagements: 220, leads: 6, conversions: 3, revenue: 76.5 }),
      ] as never)
      .mockResolvedValueOnce([
        metricDbRow({ impressions: 10000, views: 5000, clicks: 300, engagements: 150, leads: 4, conversions: 2, revenue: 40 }),
        metricDbRow({ impressions: 9000, views: 4400, completionRate: 0.38, clicks: 240, engagements: 130, leads: 3, conversions: 2, revenue: 35 }),
        metricDbRow({ impressions: 7000, views: 3300, completionRate: 0.29, clicks: 150, engagements: 90, leads: 2, conversions: 1, revenue: 20, attribution: { chainComplete: false } }),
      ] as never)
    experimentUpdate.mockResolvedValue(draftExperiment({ status: "CONCLUDED" }) as never)
  }

  it("Experiment 不存在 → EXPERIMENT_NOT_FOUND 404", async () => {
    experimentFindFirst.mockResolvedValue(null as never)
    await expect(
      concludeExperiment("ws-1", "admin-1", { experimentId: "exp-404", minSamplePerVariant: 3, tieToleranceRatio: 0.05 }),
    ).rejects.toMatchObject({ errorCode: "EXPERIMENT_NOT_FOUND", httpStatus: 404 })
  })

  it("已结论（非 DRAFT）→ EXPERIMENT_ALREADY_CONCLUDED 409（终态不可重复结论）", async () => {
    experimentFindFirst.mockResolvedValue(draftExperiment({ status: "CONCLUDED" }) as never)
    await expect(
      concludeExperiment("ws-1", "admin-1", { experimentId: "exp-1", minSamplePerVariant: 3, tieToleranceRatio: 0.05 }),
    ).rejects.toMatchObject({ errorCode: "EXPERIMENT_ALREADY_CONCLUDED", httpStatus: 409 })
  })

  it("胜出路径：聚合回填 variants（sampleSize + metricsSummary）+ CONCLUDED + 三分离复盘", async () => {
    mockConcludePrisma()

    const updated = await concludeExperiment("ws-1", "admin-1", {
      experimentId: "exp-1",
      minSamplePerVariant: 3,
      tieToleranceRatio: 0.05,
    })
    expect(updated).toMatchObject({ id: "exp-1" })

    const updateArgs = experimentUpdate.mock.calls[0]?.[0] as {
      data: {
        status: string
        winningVariantId: string | null
        decisionReason: string
        variants: Array<{
          id: string
          sampleSize?: number
          metricsSummary?: { impressions: number; clicks: number; primaryValue: number | null } | null
        }>
        retrospective: {
          facts: unknown[]
          inferences: Array<{ confidence: string; basis: string }>
          hypotheses: unknown[]
        }
      }
    }
    expect(updateArgs.data.status).toBe("CONCLUDED")
    expect(updateArgs.data.winningVariantId).toBe("vA") // ctr 0.028814 vs 0.026538，相对差 8.6% ≥ 5%
    expect(updateArgs.data.decisionReason).toContain("胜出")

    const [backA, backB] = updateArgs.data.variants
    expect(backA).toMatchObject({ id: "vA", sampleSize: 3 })
    expect(backA?.metricsSummary).toMatchObject({ impressions: 29500, clicks: 850, primaryValue: 0.028814 })
    expect(backB).toMatchObject({ id: "vB", sampleSize: 3 })
    expect(backB?.metricsSummary).toMatchObject({ impressions: 26000, clicks: 690, primaryValue: 0.026538 })

    expect(updateArgs.data.retrospective.facts).toHaveLength(3)
    expect(updateArgs.data.retrospective.inferences).toHaveLength(3) // high + medium + 链不完整 low
    expect(updateArgs.data.retrospective.hypotheses).toHaveLength(3)
    expect(updateArgs.data.retrospective.inferences.some((inf) => inf.basis === "facts:attributionChainComplete")).toBe(true)

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_EXPERIMENT_CONCLUDE,
        entityType: "experiment",
        entityId: "exp-1",
        keyInput: expect.objectContaining({ winningVariantId: "vA" }),
        metadata: expect.objectContaining({
          minSamplePerVariant: 3,
          tieToleranceRatio: 0.05,
          variantStats: [
            { id: "vA", sampleSize: 3, primaryValue: 0.028814 },
            { id: "vB", sampleSize: 3, primaryValue: 0.026538 },
          ],
          retrospectiveSections: { facts: 3, inferences: 3, hypotheses: 3 },
        }),
      }),
    )
  })

  it("不足以判定路径（样本低于阈值）：winningVariantId=null，复盘 inferences 为 low", async () => {
    mockConcludePrisma()

    await concludeExperiment("ws-1", "admin-1", {
      experimentId: "exp-1",
      minSamplePerVariant: 10,
      tieToleranceRatio: 0.05,
    })

    const updateArgs = experimentUpdate.mock.calls[0]?.[0] as {
      data: {
        status: string
        winningVariantId: string | null
        decisionReason: string
        retrospective: {
          inferences: Array<{ confidence: string; basis?: string }>; hypotheses: unknown[]
        }
      }
    }
    expect(updateArgs.data.status).toBe("CONCLUDED")
    expect(updateArgs.data.winningVariantId).toBeNull()
    expect(updateArgs.data.decisionReason).toContain("样本量低于阈值")
    expect(updateArgs.data.retrospective.inferences[0]?.confidence).toBe("low")
    // 链不完整分支：vB 含 1 条 chainComplete=false 行 → 追加第 2 条 low 推断
    expect(updateArgs.data.retrospective.inferences[1]).toMatchObject({
      confidence: "low",
      basis: "facts:attributionChainComplete",
    })
    expect(updateArgs.data.retrospective.hypotheses).toHaveLength(2) // 样本量补充 + 原始假设边界

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.GROWTH_EXPERIMENT_CONCLUDE,
        metadata: expect.objectContaining({
          variantStats: [
            { id: "vA", sampleSize: 3, primaryValue: 0.028814 },
            { id: "vB", sampleSize: 3, primaryValue: 0.026538 },
          ],
          retrospectiveSections: { facts: 3, inferences: 2, hypotheses: 2 },
        }),
      }),
    )
  })
})

// ==============================
// getExperiment / listExperiments
// ==============================

describe("getExperiment / listExperiments", () => {
  it("getExperiment：不存在 → EXPERIMENT_NOT_FOUND 404", async () => {
    experimentFindFirst.mockResolvedValue(null as never)
    await expect(getExperiment("ws-1", "exp-404")).rejects.toBeInstanceOf(AppException)
    await expect(getExperiment("ws-1", "exp-404")).rejects.toMatchObject({
      errorCode: "EXPERIMENT_NOT_FOUND",
      httpStatus: 404,
    })
  })

  it("getExperiment：存在 → 原样返回", async () => {
    const row = draftExperiment()
    experimentFindFirst.mockResolvedValue(row as never)
    await expect(getExperiment("ws-1", "exp-1")).resolves.toMatchObject({ id: "exp-1" })
  })

  it("listExperiments：workspace 过滤 + createdAt desc 排序 + campaignId 软过滤", async () => {
    experimentFindMany.mockResolvedValue([] as never)
    await listExperiments("ws-1")
    await listExperiments("ws-1", "c-1")
    expect(experimentFindMany).toHaveBeenNthCalledWith(1, {
      where: { workspaceId: "ws-1" },
      orderBy: { createdAt: "desc" },
    })
    expect(experimentFindMany).toHaveBeenNthCalledWith(2, {
      where: { workspaceId: "ws-1", campaignId: "c-1" },
      orderBy: { createdAt: "desc" },
    })
  })
})
