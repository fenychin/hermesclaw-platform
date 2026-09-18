/**
 * 实验服务（M5 / Prompt 7 · 正文 2 + 注入 1/6）
 *
 * 假设 → 变体圈选（dimension+value 按 attribution 快照自动圈选，或显式 publishTaskIds）
 * → 胜出判定（primaryMetric 占比对比 + 最小样本量阈值 + 平票容差，方法写入 decisionReason）
 * → 三分离复盘（facts[] / inferences[] / hypotheses[] 各自 zod 硬 schema，UI 分区渲染）。
 *
 * 状态机：DRAFT → CONCLUDED（concludeExperiment 唯一出口，不可逆、不可重复结论）。
 * 圈选纪律：同一 PublishTask 只允许出现在一个变体中（互斥校验），避免双重计数；
 * 聚合/判定/复盘生成均为纯函数，便于单测覆盖（空数据 / 平票 / 样本不足 / 胜出）。
 */
import { z } from "zod"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "./audit"
import {
  ATTRIBUTION_DIMENSIONS,
  isFrozenAttributionChainComplete,
  readFrozenAttributionDimension,
  type AttributionDimension,
} from "./attribution-resolver"

// ==============================
// 常量与 schema
// ==============================

/** 胜负判定主指标词表（与 schema.prisma Experiment.primaryMetric 注释一致） */
export const EXPERIMENT_PRIMARY_METRICS = [
  "ctr",
  "completionRate",
  "engagements",
  "leads",
  "conversions",
  "revenue",
] as const

export type ExperimentPrimaryMetric = (typeof EXPERIMENT_PRIMARY_METRICS)[number]

/** 注入 6：最小样本量阈值（每变体至少 N 条指标记录），方法写入 decisionReason */
export const DEFAULT_MIN_SAMPLE_PER_VARIANT = 3
/** 注入 6：平票容差（最高值与次高值相对差 < 5% 视为平票） */
export const DEFAULT_TIE_TOLERANCE_RATIO = 0.05

export const experimentVariantInputSchema = z.object({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  dimension: z.enum(ATTRIBUTION_DIMENSIONS),
  value: z.string().trim().min(1).max(200),
  /** 显式圈选（可选）：缺省时服务层按 attribution[dimension]===value 自动圈选 */
  publishTaskIds: z.array(z.string().trim().min(1)).max(500).optional(),
})

export const createExperimentInputSchema = z.object({
  campaignId: z.string().trim().min(1),
  hypothesis: z.string().trim().min(1).max(2000),
  primaryMetric: z.enum(EXPERIMENT_PRIMARY_METRICS),
  variants: z.array(experimentVariantInputSchema).min(2).max(6),
})

export const concludeExperimentInputSchema = z.object({
  experimentId: z.string().trim().min(1),
  minSamplePerVariant: z.number().int().min(1).max(100).default(DEFAULT_MIN_SAMPLE_PER_VARIANT),
  tieToleranceRatio: z.number().min(0).max(1).default(DEFAULT_TIE_TOLERANCE_RATIO),
})

export type CreateExperimentInput = z.infer<typeof createExperimentInputSchema>
export type ConcludeExperimentInput = z.infer<typeof concludeExperimentInputSchema>

// ==============================
// 三分离复盘硬 schema（注入 1）
// ==============================

export const retrospectiveFactSchema = z.object({
  /** 可观测事实对应的指标名 */
  metric: z.string().min(1),
  /** 事实陈述（数值对比，不含因果解释） */
  statement: z.string().min(1),
  values: z.record(z.string(), z.number().nullable()),
  sampleSizes: z.record(z.string(), z.number()),
})

export const retrospectiveInferenceSchema = z.object({
  /** 系统推断陈述（可能原因） */
  statement: z.string().min(1),
  /** 依据的事实引用（facts[].metric 或 method） */
  basis: z.string().min(1),
  confidence: z.enum(["low", "medium", "high"]),
})

export const retrospectiveHypothesisSchema = z.object({
  /** 下一次实验要验证的变量 */
  variable: z.string().min(1),
  statement: z.string().min(1),
  suggestedMetric: z.string().min(1),
})

export const retrospectiveSchema = z.object({
  facts: z.array(retrospectiveFactSchema).min(1),
  inferences: z.array(retrospectiveInferenceSchema).min(1),
  hypotheses: z.array(retrospectiveHypothesisSchema).min(1),
  /** 胜出判定方法说明（注入 6：方法写入报告） */
  method: z.string().min(1),
  generatedAt: z.string(),
})

export type Retrospective = z.infer<typeof retrospectiveSchema>

// ==============================
// 变体存储结构（Experiment.variants Json）
// ==============================

export interface ExperimentVariantRecord {
  id: string
  name: string
  dimension: AttributionDimension
  value: string
  publishTaskIds: string[]
  /** 指标行数（conclude 时回填） */
  sampleSize?: number
  metricsSummary?: {
    impressions: number
    views: number
    clicks: number
    engagements: number
    leads: number
    conversions: number
    revenue: number
    primaryValue: number | null
  } | null
}

// ==============================
// 纯函数：聚合 / 胜出判定 / 复盘生成
// ==============================

export interface MetricAggregateRow {
  impressions: number
  views: number | null
  watch3sRate: number | null
  completionRate: number | null
  clicks: number | null
  engagements: number | null
  leads: number | null
  conversions: number | null
  revenue: number | null
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * 主指标聚合（注入 6）：
 * - ctr = ∑clicks / ∑impressions（比率型按总量重算，不均值）
 * - completionRate / watch3sRate 均值（schema 注释约定"完播率=completionRate 均值"）
 * - engagements / leads / conversions / revenue 求和
 * 无有效值（无行 / impressions=0 / 空均值）→ null。
 */
export function aggregatePrimaryMetric(
  rows: MetricAggregateRow[],
  primaryMetric: ExperimentPrimaryMetric,
): number | null {
  if (rows.length === 0) return null
  const sumBy = (pick: (row: MetricAggregateRow) => number | null) =>
    rows.reduce((acc, row) => acc + (pick(row) ?? 0), 0)
  switch (primaryMetric) {
    case "ctr": {
      const impressions = sumBy((row) => row.impressions)
      const clicks = sumBy((row) => row.clicks)
      return impressions > 0 ? roundTo(clicks / impressions, 6) : null
    }
    case "completionRate": {
      const values = rows.map((row) => row.completionRate).filter((v): v is number => v !== null)
      return values.length > 0
        ? roundTo(values.reduce((acc, v) => acc + v, 0) / values.length, 6)
        : null
    }
    case "engagements":
      return roundTo(sumBy((row) => row.engagements), 2)
    case "leads":
      return roundTo(sumBy((row) => row.leads), 2)
    case "conversions":
      return roundTo(sumBy((row) => row.conversions), 2)
    case "revenue":
      return roundTo(sumBy((row) => row.revenue), 2)
  }
}

export interface WinnerPickVariantStat {
  id: string
  name: string
  value: string
  sampleSize: number
  primaryValue: number | null
}

export interface WinnerPickResult {
  winningVariantId: string | null
  decisionReason: string
}

/**
 * 胜出判定（注入 6，方法写入 decisionReason）：
 * 1. 任一变体 primaryValue=null（无有效值）→ 不足以判定；
 * 2. 任一变体 sampleSize < minSamplePerVariant → 不足以判定；
 * 3. 最高值与次高值相对差 ≥ tieToleranceRatio → 唯一胜出；
 * 4. 相对差 < tieToleranceRatio → 平票（winningVariantId=null）。
 * 相对差 = (top - second) / |second|（second=0 且 top>0 时视为非平票）。
 */
export function pickWinner(input: {
  variantStats: WinnerPickVariantStat[]
  primaryMetric: ExperimentPrimaryMetric
  minSamplePerVariant: number
  tieToleranceRatio: number
}): WinnerPickResult {
  const { variantStats, primaryMetric, minSamplePerVariant, tieToleranceRatio } = input
  const methodPrefix =
    `胜出判定方法：primaryMetric=${primaryMetric}（ctr 按 ∑clicks/∑impressions，比率型按总量重算；` +
    `completionRate 取均值；计数/金额型求和），最小样本量阈值=每变体≥${minSamplePerVariant} 条指标记录，` +
    `平票容差=相对差<${(tieToleranceRatio * 100).toFixed(1)}%。`

  const noValue = variantStats.filter((stat) => stat.primaryValue === null)
  if (noValue.length > 0) {
    return {
      winningVariantId: null,
      decisionReason:
        `${methodPrefix}不足以判定：变体 ${noValue.map((s) => `${s.id}（${s.name}）`).join("、")} 无有效主指标值。`,
    }
  }
  const insufficient = variantStats.filter((stat) => stat.sampleSize < minSamplePerVariant)
  if (insufficient.length > 0) {
    return {
      winningVariantId: null,
      decisionReason:
        `${methodPrefix}不足以判定：变体 ${insufficient.map((s) => `${s.id}（样本 ${s.sampleSize}<${minSamplePerVariant}）`).join("、")} 样本量低于阈值。`,
    }
  }

  const ranked = [...variantStats].sort((a, b) => (b.primaryValue ?? 0) - (a.primaryValue ?? 0))
  const top = ranked[0]
  const second = ranked[1]
  const topValue = top.primaryValue ?? 0
  const secondValue = second.primaryValue ?? 0
  const relativeDiff = secondValue === 0 ? (topValue > 0 ? Number.POSITIVE_INFINITY : 0) : (topValue - secondValue) / Math.abs(secondValue)

  const valuesText = ranked
    .map((stat) => `${stat.id}=${roundTo(stat.primaryValue ?? 0, 6)}（样本 ${stat.sampleSize}）`)
    .join(" vs ")

  if (relativeDiff < tieToleranceRatio) {
    return {
      winningVariantId: null,
      decisionReason:
        `${methodPrefix}平票：${valuesText}，最高与次高相对差 ${Number.isFinite(relativeDiff) ? `${(relativeDiff * 100).toFixed(1)}%` : "0"} 低于容差，不判定胜出。`,
    }
  }
  return {
    winningVariantId: top.id,
    decisionReason:
      `${methodPrefix}变体 ${top.id}（${top.name}，取值「${top.value}」）胜出：${valuesText}，最高与次高相对差 +${(relativeDiff * 100).toFixed(1)}%。`,
  }
}

export interface RetrospectiveVariantStat extends WinnerPickVariantStat {
  dimension: AttributionDimension
  impressions: number
  views: number
  clicks: number
  engagements: number
  leads: number
  conversions: number
  revenue: number
  chainCompleteCount: number
}

/**
 * 三分离复盘生成（注入 1：facts 可观测事实 / inferences 系统推断 / hypotheses 待验证假设，
 * 三段独立，禁止混排）。全部为模板化生成，推断引用事实、假设可执行——自动结论的诚实边界
 * 由 confidence 字段显式声明。
 */
export function generateRetrospective(input: {
  hypothesis: string
  primaryMetric: ExperimentPrimaryMetric
  variantStats: RetrospectiveVariantStat[]
  winningVariantId: string | null
  decisionReason: string
}): Retrospective {
  const { hypothesis, primaryMetric, variantStats, winningVariantId, decisionReason } = input
  const byId = new Map(variantStats.map((stat) => [stat.id, stat]))
  const label = (id: string) => `${id}（${byId.get(id)?.name ?? ""}）`

  // ---- facts：可观测事实 ----
  const facts: z.infer<typeof retrospectiveFactSchema>[] = []
  facts.push({
    metric: `primaryMetric:${primaryMetric}`,
    statement:
      `主指标对比：${variantStats
        .map((stat) => `${label(stat.id)}=${stat.primaryValue === null ? "无有效值" : String(roundTo(stat.primaryValue, 6))}`)
        .join("，")}。`,
    values: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.primaryValue])),
    sampleSizes: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.sampleSize])),
  })
  facts.push({
    metric: "impressions/views/clicks",
    statement:
      `曝光-点击量对比：${variantStats
        .map(
          (stat) =>
            `${label(stat.id)}：曝光 ${stat.impressions}，观看 ${stat.views}，点击 ${stat.clicks}`,
        )
        .join("；")}。`,
    values: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.impressions])),
    sampleSizes: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.sampleSize])),
  })
  const totalRows = variantStats.reduce((acc, stat) => acc + stat.sampleSize, 0)
  const chainCompleteRows = variantStats.reduce((acc, stat) => acc + stat.chainCompleteCount, 0)
  facts.push({
    metric: "attributionChainComplete",
    statement: `归因链完整性：${chainCompleteRows}/${totalRows} 条指标的核心归因链（task→script→brief→template→assets）完整。`,
    values: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.sampleSize > 0 ? roundTo(stat.chainCompleteCount / stat.sampleSize, 4) : null])),
    sampleSizes: Object.fromEntries(variantStats.map((stat) => [stat.id, stat.sampleSize])),
  })

  // ---- inferences：系统推断（引用 facts，显式置信度） ----
  const inferences: z.infer<typeof retrospectiveInferenceSchema>[] = []
  if (winningVariantId) {
    const winner = byId.get(winningVariantId)
    const runnerUp = [...variantStats]
      .filter((stat) => stat.id !== winningVariantId)
      .sort((a, b) => (b.primaryValue ?? 0) - (a.primaryValue ?? 0))[0]
    inferences.push({
      statement: winner
        ? `变体 ${label(winningVariantId)} 在 ${winner.dimension} 维度取值「${winner.value}」上表现最好，提示该维度取值与主指标正相关。`
        : `变体 ${winningVariantId} 胜出。`,
      basis: `facts:primaryMetric:${primaryMetric}`,
      confidence: "high",
    })
    if (runnerUp) {
      inferences.push({
        statement: `胜出与次优变体（${label(runnerUp.id)}，${runnerUp.dimension} 维度取值「${runnerUp.value}」）的差异来自受控维度 ${winner?.dimension ?? ""}，本实验其余条件相同。`,
        basis: `facts:primaryMetric:${primaryMetric}`,
        confidence: "medium",
      })
    }
  } else {
    inferences.push({
      statement: `当前数据不足以支撑取向决策（见 decisionReason），主指标差异未超过容差或样本量不足。`,
      basis: `facts:primaryMetric:${primaryMetric}`,
      confidence: "low",
    })
  }
  if (chainCompleteRows < totalRows) {
    inferences.push({
      statement: `${totalRows - chainCompleteRows} 条指标归因链不完整，这些行在维度分组时可能被降权或排除，结论可靠性受限。`,
      basis: "facts:attributionChainComplete",
      confidence: "low",
    })
  }

  // ---- hypotheses：待验证假设（下一次实验要验证的变量） ----
  const hypotheses: z.infer<typeof retrospectiveHypothesisSchema>[] = []
  const minSample = Math.max(...variantStats.map((stat) => stat.sampleSize), DEFAULT_MIN_SAMPLE_PER_VARIANT)
  if (winningVariantId) {
    const winner = byId.get(winningVariantId)
    hypotheses.push({
      variable: winner ? `${winner.dimension}=${winner.value}` : winningVariantId,
      statement: `假设「${winner?.dimension ?? "胜出维度"}」的胜出取值在更大样本量（每变体≥${minSample} 条）上仍保持主指标优势。`,
      suggestedMetric: primaryMetric,
    })
    const nextDimension = ATTRIBUTION_DIMENSIONS[(ATTRIBUTION_DIMENSIONS.indexOf(winner?.dimension ?? "template") + 1) % ATTRIBUTION_DIMENSIONS.length]
    hypotheses.push({
      variable: nextDimension,
      statement: `在 ${nextDimension} 维度上展开新一轮变体对比，验证胜出组合在其他维度下的泛化性。`,
      suggestedMetric: primaryMetric,
    })
  } else {
    hypotheses.push({
      variable: "样本量",
      statement: `每变体补充指标至 ≥${minSample} 条后，在相同 ${variantStats[0]?.dimension ?? ""} 维度上重跑对比。`,
      suggestedMetric: primaryMetric,
    })
  }
  hypotheses.push({
    variable: hypothesis.length > 120 ? `${hypothesis.slice(0, 117)}…` : hypothesis,
    statement: `针对原始假设「${hypothesis}」，用下一轮实验数据检验其成立边界（转化后指标是否同步改善）。`,
    suggestedMetric: primaryMetric === "ctr" ? "conversions" : "ctr",
  })

  return {
    facts,
    inferences,
    hypotheses,
    method: decisionReason,
    generatedAt: new Date().toISOString(),
  }
}

// ==============================
// 变体圈选
// ==============================

/** 变体圈选结果（含自动/显式来源标记，写入审计 metadata） */
export interface VariantSelection {
  variant: ExperimentVariantRecord
  source: "auto" | "explicit"
}

async function selectVariants(
  workspaceId: string,
  campaignTaskIds: string[],
  variants: z.infer<typeof experimentVariantInputSchema>[],
): Promise<VariantSelection[]> {
  const taskIdSet = new Set(campaignTaskIds)
  const explicitIds = variants.flatMap((variant) => variant.publishTaskIds ?? [])
  const unknownIds = explicitIds.filter((id) => !taskIdSet.has(id))
  if (unknownIds.length > 0) {
    throw new AppException(
      "VARIANT_TASK_NOT_IN_CAMPAIGN",
      `变体显式圈选包含不属于该 Campaign 的任务：${unknownIds.join(", ")}`,
      400,
    )
  }

  const needsAuto = variants.some((variant) => !variant.publishTaskIds || variant.publishTaskIds.length === 0)
  const metricRows = needsAuto && campaignTaskIds.length > 0
    ? await prisma.performanceMetric.findMany({
        where: { workspaceId, publishTaskId: { in: campaignTaskIds } },
        select: { publishTaskId: true, attribution: true },
      })
    : []

  const selections: VariantSelection[] = variants.map((variant) => {
    let publishTaskIds: string[]
    let source: "auto" | "explicit"
    if (variant.publishTaskIds && variant.publishTaskIds.length > 0) {
      publishTaskIds = [...new Set(variant.publishTaskIds)]
      source = "explicit"
    } else {
      const matched = new Set<string>()
      for (const row of metricRows) {
        const dimensionValue = readFrozenAttributionDimension(row.attribution, variant.dimension)
        if (dimensionValue !== null && dimensionValue === variant.value) matched.add(row.publishTaskId)
      }
      publishTaskIds = [...matched]
      source = "auto"
    }
    if (publishTaskIds.length === 0) {
      throw new AppException(
        "VARIANT_EMPTY_SELECTION",
        `变体 ${variant.id}（${variant.name}）在 ${variant.dimension}="「${variant.value}」" 维度圈选到 0 个任务，无法构成实验组`,
        400,
      )
    }
    return {
      variant: {
        id: variant.id,
        name: variant.name,
        dimension: variant.dimension,
        value: variant.value,
        publishTaskIds,
      },
      source,
    }
  })

  // 圈选互斥：同一任务只能属于一个变体（避免双重计数）
  const seen = new Map<string, string>()
  for (const selection of selections) {
    for (const taskId of selection.variant.publishTaskIds) {
      const owner = seen.get(taskId)
      if (owner && owner !== selection.variant.id) {
        throw new AppException(
          "VARIANT_SELECTION_OVERLAP",
          `任务 ${taskId} 同时被变体 ${owner} 与 ${selection.variant.id} 圈选；实验变体圈选必须互斥`,
          400,
        )
      }
      seen.set(taskId, selection.variant.id)
    }
  }
  return selections
}

// ==============================
// 服务函数
// ==============================

export async function createExperiment(
  workspaceId: string,
  actorId: string,
  input: CreateExperimentInput,
) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: input.campaignId, workspaceId },
    select: { id: true, name: true },
  })
  if (!campaign) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `Campaign 不存在或无权访问：${input.campaignId}`, 404)
  }

  const variantIds = input.variants.map((variant) => variant.id)
  if (new Set(variantIds).size !== variantIds.length) {
    throw new AppException("VARIANT_DUPLICATE_ID", "变体 id 存在重复", 400)
  }

  const campaignTasks = await prisma.publishTask.findMany({
    where: { workspaceId, campaignId: campaign.id },
    select: { id: true },
  })
  const selections = await selectVariants(
    workspaceId,
    campaignTasks.map((task) => task.id),
    input.variants,
  )

  const created = await prisma.experiment.create({
    data: {
      workspaceId,
      campaignId: campaign.id,
      hypothesis: input.hypothesis,
      primaryMetric: input.primaryMetric,
      status: "DRAFT",
      variants: selections.map((selection) => selection.variant) as unknown as Prisma.InputJsonValue,
      createdBy: actorId,
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_EXPERIMENT_CREATE,
    entityType: "experiment",
    entityId: created.id,
    keyInput: {
      campaignId: campaign.id,
      primaryMetric: input.primaryMetric,
      variantIds,
    },
    metadata: {
      hypothesis: input.hypothesis,
      selectionSources: Object.fromEntries(selections.map((s) => [s.variant.id, s.source])),
      selectionSizes: Object.fromEntries(selections.map((s) => [s.variant.id, s.variant.publishTaskIds.length])),
    },
    detail: `创建实验（DRAFT，${selections.length} 个变体，primaryMetric=${input.primaryMetric}），圈选互斥校验通过`,
  })

  return created
}

export async function concludeExperiment(
  workspaceId: string,
  actorId: string,
  input: ConcludeExperimentInput,
) {
  const experiment = await prisma.experiment.findFirst({
    where: { id: input.experimentId, workspaceId },
  })
  if (!experiment) {
    throw new AppException("EXPERIMENT_NOT_FOUND", `Experiment 不存在或无权访问：${input.experimentId}`, 404)
  }
  if (experiment.status !== "DRAFT") {
    throw new AppException(
      "EXPERIMENT_ALREADY_CONCLUDED",
      `实验已结论（status=${experiment.status}），CONCLUDED 为终态不可重复结论`,
      409,
    )
  }

  const storedVariants = (experiment.variants as unknown as ExperimentVariantRecord[]) ?? []
  const variantStats: RetrospectiveVariantStat[] = []
  const summaryById = new Map<string, ExperimentVariantRecord["metricsSummary"]>()

  for (const variant of storedVariants) {
    const rows =
      variant.publishTaskIds.length > 0
        ? await prisma.performanceMetric.findMany({
            where: { workspaceId, publishTaskId: { in: variant.publishTaskIds } },
            select: {
              impressions: true,
              views: true,
              watch3sRate: true,
              completionRate: true,
              clicks: true,
              engagements: true,
              leads: true,
              conversions: true,
              revenue: true,
              attribution: true,
            },
          })
        : []
    const chainCompleteCount = rows.filter((row) => isFrozenAttributionChainComplete(row.attribution)).length
    const primaryValue = aggregatePrimaryMetric(rows, experiment.primaryMetric as ExperimentPrimaryMetric)
    const summary = {
      impressions: rows.reduce((acc, row) => acc + row.impressions, 0),
      views: rows.reduce((acc, row) => acc + (row.views ?? 0), 0),
      clicks: rows.reduce((acc, row) => acc + (row.clicks ?? 0), 0),
      engagements: rows.reduce((acc, row) => acc + (row.engagements ?? 0), 0),
      leads: rows.reduce((acc, row) => acc + (row.leads ?? 0), 0),
      conversions: rows.reduce((acc, row) => acc + (row.conversions ?? 0), 0),
      revenue: rows.reduce((acc, row) => acc + (row.revenue ?? 0), 0),
      primaryValue,
    }
    summaryById.set(variant.id, summary)
    variantStats.push({
      id: variant.id,
      name: variant.name,
      dimension: variant.dimension,
      value: variant.value,
      sampleSize: rows.length,
      primaryValue,
      impressions: summary.impressions,
      views: summary.views,
      clicks: summary.clicks,
      engagements: summary.engagements,
      leads: summary.leads,
      conversions: summary.conversions,
      revenue: summary.revenue,
      chainCompleteCount,
    })
  }

  const pick = pickWinner({
    variantStats,
    primaryMetric: experiment.primaryMetric as ExperimentPrimaryMetric,
    minSamplePerVariant: input.minSamplePerVariant,
    tieToleranceRatio: input.tieToleranceRatio,
  })
  const retrospective = generateRetrospective({
    hypothesis: experiment.hypothesis,
    primaryMetric: experiment.primaryMetric as ExperimentPrimaryMetric,
    variantStats,
    winningVariantId: pick.winningVariantId,
    decisionReason: pick.decisionReason,
  })

  const backfilledVariants: ExperimentVariantRecord[] = storedVariants.map((variant) => ({
    ...variant,
    sampleSize: variantStats.find((stat) => stat.id === variant.id)?.sampleSize ?? 0,
    metricsSummary: summaryById.get(variant.id) ?? null,
  }))

  const updated = await prisma.experiment.update({
    where: { id: experiment.id },
    data: {
      status: "CONCLUDED",
      winningVariantId: pick.winningVariantId,
      decisionReason: pick.decisionReason,
      variants: backfilledVariants as unknown as Prisma.InputJsonValue,
      retrospective: retrospective as unknown as Prisma.InputJsonValue,
    },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_EXPERIMENT_CONCLUDE,
    entityType: "experiment",
    entityId: updated.id,
    keyInput: {
      experimentId: updated.id,
      winningVariantId: pick.winningVariantId,
    },
    metadata: {
      minSamplePerVariant: input.minSamplePerVariant,
      tieToleranceRatio: input.tieToleranceRatio,
      variantStats: variantStats.map(({ id, sampleSize, primaryValue }) => ({ id, sampleSize, primaryValue })),
      retrospectiveSections: {
        facts: retrospective.facts.length,
        inferences: retrospective.inferences.length,
        hypotheses: retrospective.hypotheses.length,
      },
    },
    detail: pick.winningVariantId
      ? `实验结论（CONCLUDED）：胜出变体 ${pick.winningVariantId}，三分离复盘已生成`
      : `实验结论（CONCLUDED）：不足以判定胜出（winningVariantId=null），三分离复盘已生成`,
  })

  return updated
}

export async function getExperiment(workspaceId: string, experimentId: string) {
  const experiment = await prisma.experiment.findFirst({
    where: { id: experimentId, workspaceId },
  })
  if (!experiment) {
    throw new AppException("EXPERIMENT_NOT_FOUND", `Experiment 不存在或无权访问：${experimentId}`, 404)
  }
  return experiment
}

export async function listExperiments(workspaceId: string, campaignId?: string) {
  return prisma.experiment.findMany({
    where: { workspaceId, ...(campaignId ? { campaignId } : {}) },
    orderBy: { createdAt: "desc" },
  })
}
