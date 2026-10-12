/**
 * 分析服务（M5 / Prompt 7 · 正文 4 + 注入 2/5）
 *
 * - Campaign 总览：素材数量、发布数（状态分布）、核心指标、成本（GenerationJob 实际/预估）。
 * - 六维对比：模板/创意角度/Hook/渠道/语言/素材版本，全部以 PerformanceMetric.attribution
 *   冻结快照分组（readFrozenAttributionDimension 单一事实源）——legacy feedback-service
 *   （baseline 0.4 + hookType 假归因）由本模块替代，legacy 文件不动。
 * - 自动复盘：素材表现排名（最好/最差 + 可能原因取自归因的 angle/hook 线索）。
 * - 下一轮建议一键创建（注入 5）：复用 createCampaign + transitionCampaign（DRAFT→PLANNED）
 *   + generateBriefs（复盘信号经 hotSummary 注入）——草案进 P3 人工确认流，不自动生产；
 *   全程动作记 GROWTH_EXPERIMENT_NEXT_ROUND 审计。
 */
import { z } from "zod"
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
import {
  createCampaign,
  getCampaign,
  transitionCampaign,
  type CreateCampaignInput,
} from "./campaign-service"
import { generateBriefs } from "./strategy-service"

// ==============================
// 输入契约
// ==============================

export const proposeNextRoundInputSchema = z.object({
  sourceCampaignId: z.string().trim().min(1),
  /** 已结论实验：提供时以其 retrospective 提取复盘信号（非 CONCLUDED 拒绝） */
  experimentId: z.string().trim().min(1).optional(),
  /** 下一轮名称：缺省自动派生「源名 · Round N」 */
  name: z.string().trim().min(1).max(200).optional(),
  /** 传给 generateBriefs 的模板（可选，published 状态校验在 strategy-service） */
  templateId: z.string().trim().min(1).optional(),
})

export type ProposeNextRoundInput = z.infer<typeof proposeNextRoundInputSchema>

// ==============================
// Campaign 总览（正文 4：素材数量、发布数、核心指标、成本）
// ==============================

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

export interface CampaignOverview {
  campaign: {
    id: string
    name: string
    status: string
    businessGoal: string
    locale: string | null
    channels: string[]
  }
  assets: { referencedCount: number }
  tasks: { total: number; byStatus: Record<string, number> }
  metrics: {
    rows: number
    totals: {
      impressions: number
      views: number
      clicks: number
      engagements: number
      leads: number
      conversions: number
      revenue: number
    }
    overallCtr: number | null
    meanCompletionRate: number | null
    meanWatch3sRate: number | null
    attributionChainComplete: { complete: number; total: number }
  }
  cost: { jobCount: number; estimate: number; actual: number }
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export async function getCampaignOverview(
  workspaceId: string,
  campaignId: string,
): Promise<CampaignOverview> {
  const campaign = await getCampaign(workspaceId, campaignId)

  const tasks = await prisma.publishTask.findMany({
    where: { workspaceId, campaignId },
    select: { id: true, status: true, coverAssetId: true, contentAssetIds: true },
  })
  const taskIds = tasks.map((task) => task.id)

  const assetIds = new Set<string>()
  for (const task of tasks) {
    if (task.coverAssetId) assetIds.add(task.coverAssetId)
    for (const assetId of readStringArray(task.contentAssetIds)) assetIds.add(assetId)
  }

  const metrics = taskIds.length
    ? await prisma.performanceMetric.findMany({
        where: { workspaceId, publishTaskId: { in: taskIds } },
      })
    : []

  const totals = {
    impressions: metrics.reduce((acc, row) => acc + row.impressions, 0),
    views: metrics.reduce((acc, row) => acc + (row.views ?? 0), 0),
    clicks: metrics.reduce((acc, row) => acc + (row.clicks ?? 0), 0),
    engagements: metrics.reduce((acc, row) => acc + (row.engagements ?? 0), 0),
    leads: metrics.reduce((acc, row) => acc + (row.leads ?? 0), 0),
    conversions: metrics.reduce((acc, row) => acc + (row.conversions ?? 0), 0),
    revenue: metrics.reduce((acc, row) => acc + (row.revenue ?? 0), 0),
  }
  const completionRows = metrics.map((row) => row.completionRate).filter((v): v is number => v !== null)
  const watch3sRows = metrics.map((row) => row.watch3sRate).filter((v): v is number => v !== null)
  const chainComplete = metrics.filter((row) => isFrozenAttributionChainComplete(row.attribution)).length

  const byStatus: Record<string, number> = {}
  for (const task of tasks) byStatus[task.status] = (byStatus[task.status] ?? 0) + 1

  const jobs = await prisma.generationJob.findMany({
    where: { workspaceId, campaignId },
    select: { costEstimate: true, actualCost: true },
  })

  return {
    campaign: {
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      businessGoal: campaign.businessGoal,
      locale: campaign.locale,
      channels: readStringArray(campaign.channels),
    },
    assets: { referencedCount: assetIds.size },
    tasks: { total: tasks.length, byStatus },
    metrics: {
      rows: metrics.length,
      totals,
      overallCtr: totals.impressions > 0 ? roundTo(totals.clicks / totals.impressions, 6) : null,
      meanCompletionRate:
        completionRows.length > 0
          ? roundTo(completionRows.reduce((acc, v) => acc + v, 0) / completionRows.length, 6)
          : null,
      meanWatch3sRate:
        watch3sRows.length > 0
          ? roundTo(watch3sRows.reduce((acc, v) => acc + v, 0) / watch3sRows.length, 6)
          : null,
      attributionChainComplete: { complete: chainComplete, total: metrics.length },
    },
    cost: {
      jobCount: jobs.length,
      estimate: roundTo(jobs.reduce((acc, job) => acc + (job.costEstimate ?? 0), 0), 4),
      actual: roundTo(jobs.reduce((acc, job) => acc + (job.actualCost ?? 0), 0), 4),
    },
  }
}

// ==============================
// 六维对比（正文 4 对比维度：模板/创意角度/Hook/渠道/语言/素材版本）
// ==============================

export interface DimensionGroupStat {
  value: string
  /** 指标行数（样本量） */
  rows: number
  taskCount: number
  impressions: number
  clicks: number
  ctr: number | null
  meanCompletionRate: number | null
  conversions: number
  revenue: number
}

export interface DimensionComparison {
  dimension: AttributionDimension
  groups: DimensionGroupStat[]
}

interface MetricRowWithAttribution {
  publishTaskId: string
  impressions: number
  completionRate: number | null
  clicks: number | null
  conversions: number | null
  revenue: number | null
  attribution: unknown
}

function groupStats(
  rows: MetricRowWithAttribution[],
  dimension: AttributionDimension,
): DimensionGroupStat[] {
  const buckets = new Map<string, MetricRowWithAttribution[]>()
  for (const row of rows) {
    const value = readFrozenAttributionDimension(row.attribution, dimension)
    if (value === null) continue
    const bucket = buckets.get(value)
    if (bucket) bucket.push(row)
    else buckets.set(value, [row])
  }
  const stats = [...buckets.entries()].map(([value, bucketRows]) => {
    const impressions = bucketRows.reduce((acc, row) => acc + row.impressions, 0)
    const clicks = bucketRows.reduce((acc, row) => acc + (row.clicks ?? 0), 0)
    const completionRows = bucketRows
      .map((row) => row.completionRate)
      .filter((v): v is number => v !== null)
    const taskIds = new Set(bucketRows.map((row) => row.publishTaskId))
    return {
      value,
      rows: bucketRows.length,
      taskCount: taskIds.size,
      impressions,
      clicks,
      ctr: impressions > 0 ? roundTo(clicks / impressions, 6) : null,
      meanCompletionRate:
        completionRows.length > 0
          ? roundTo(completionRows.reduce((acc, v) => acc + v, 0) / completionRows.length, 6)
          : null,
      conversions: bucketRows.reduce((acc, row) => acc + (row.conversions ?? 0), 0),
      revenue: roundTo(bucketRows.reduce((acc, row) => acc + (row.revenue ?? 0), 0), 4),
    }
  })
  // 排序：ctr 降序（null 沉底），次按 impressions 降序——"表现最好"一眼可见
  return stats.sort((a, b) => {
    if (a.ctr === null && b.ctr === null) return b.impressions - a.impressions
    if (a.ctr === null) return 1
    if (b.ctr === null) return -1
    return b.ctr - a.ctr || b.impressions - a.impressions
  })
}

export async function compareDimensions(
  workspaceId: string,
  campaignId: string,
): Promise<DimensionComparison[]> {
  await getCampaign(workspaceId, campaignId)

  const tasks = await prisma.publishTask.findMany({
    where: { workspaceId, campaignId },
    select: { id: true },
  })
  const taskIds = tasks.map((task) => task.id)
  const metricRows: MetricRowWithAttribution[] = taskIds.length
    ? await prisma.performanceMetric.findMany({
        where: { workspaceId, publishTaskId: { in: taskIds } },
        select: {
          publishTaskId: true,
          impressions: true,
          completionRate: true,
          clicks: true,
          conversions: true,
          revenue: true,
          attribution: true,
        },
      })
    : []

  return ATTRIBUTION_DIMENSIONS.map((dimension) => ({
    dimension,
    groups: groupStats(metricRows, dimension),
  }))
}

// ==============================
// 素材表现（自动复盘：最好/最差素材 + 可能原因）
// ==============================

export interface AssetPerformanceRow {
  assetId: string
  roles: ("cover" | "content")[]
  taskCount: number
  metricRows: number
  impressions: number
  clicks: number
  ctr: number | null
  conversions: number
  revenue: number
  /** 可能原因线索：素材出现任务的归因 angle/hook 去重（最多 3 条） */
  possibleCauses: { creativeAngles: string[]; hooks: string[] }
}

export interface AssetPerformanceResult {
  ranked: AssetPerformanceRow[]
  best: AssetPerformanceRow | null
  worst: AssetPerformanceRow | null
  /** 样本量提示（素材指标行数普遍偏低时如实说明） */
  note: string
}

export async function getAssetPerformance(
  workspaceId: string,
  campaignId: string,
): Promise<AssetPerformanceResult> {
  await getCampaign(workspaceId, campaignId)

  const tasks = await prisma.publishTask.findMany({
    where: { workspaceId, campaignId },
    select: { id: true, coverAssetId: true, contentAssetIds: true },
  })
  const taskIds = tasks.map((task) => task.id)
  const metrics = taskIds.length
    ? await prisma.performanceMetric.findMany({
        where: { workspaceId, publishTaskId: { in: taskIds } },
      })
    : []
  const metricsByTask = new Map<string, typeof metrics>()
  for (const row of metrics) {
    const bucket = metricsByTask.get(row.publishTaskId)
    if (bucket) bucket.push(row)
    else metricsByTask.set(row.publishTaskId, [row])
  }

  const roleByAsset = new Map<string, Set<"cover" | "content">>()
  const causeByAsset = new Map<string, { angles: Set<string>; hooks: Set<string> }>()
  for (const task of tasks) {
    const taskMetrics = metricsByTask.get(task.id) ?? []
    const entries: Array<[string, "cover" | "content"]> = []
    if (task.coverAssetId) entries.push([task.coverAssetId, "cover"])
    for (const assetId of readStringArray(task.contentAssetIds)) entries.push([assetId, "content"])
    for (const [assetId, role] of entries) {
      let roles = roleByAsset.get(assetId)
      if (!roles) {
        roles = new Set()
        roleByAsset.set(assetId, roles)
      }
      roles.add(role)
      let causes = causeByAsset.get(assetId)
      if (!causes) {
        causes = { angles: new Set(), hooks: new Set() }
        causeByAsset.set(assetId, causes)
      }
      for (const row of taskMetrics) {
        const angle = readFrozenAttributionDimension(row.attribution, "creativeAngle")
        const hook = readFrozenAttributionDimension(row.attribution, "hook")
        if (angle) causes.angles.add(angle)
        if (hook) causes.hooks.add(hook)
      }
    }
  }

  const ranked: AssetPerformanceRow[] = [...roleByAsset.entries()].map(([assetId, roles]) => {
    const assetTaskIds = tasks
      .filter((task) => task.coverAssetId === assetId || readStringArray(task.contentAssetIds).includes(assetId))
      .map((task) => task.id)
    const rows = assetTaskIds.flatMap((taskId) => metricsByTask.get(taskId) ?? [])
    const impressions = rows.reduce((acc, row) => acc + row.impressions, 0)
    const clicks = rows.reduce((acc, row) => acc + (row.clicks ?? 0), 0)
    const causes = causeByAsset.get(assetId)
    return {
      assetId,
      roles: [...roles],
      taskCount: assetTaskIds.length,
      metricRows: rows.length,
      impressions,
      clicks,
      ctr: impressions > 0 ? roundTo(clicks / impressions, 6) : null,
      conversions: rows.reduce((acc, row) => acc + (row.conversions ?? 0), 0),
      revenue: roundTo(rows.reduce((acc, row) => acc + (row.revenue ?? 0), 0), 4),
      possibleCauses: {
        creativeAngles: causes ? [...causes.angles].slice(0, 3) : [],
        hooks: causes ? [...causes.hooks].slice(0, 3) : [],
      },
    }
  })

  // 排序：ctr 降序（null 沉底），次按 impressions 降序
  ranked.sort((a, b) => {
    if (a.ctr === null && b.ctr === null) return b.impressions - a.impressions
    if (a.ctr === null) return 1
    if (b.ctr === null) return -1
    return b.ctr - a.ctr || b.impressions - a.impressions
  })

  const usable = ranked.filter((row) => row.ctr !== null)
  const thinSample = ranked.filter((row) => row.metricRows < 2).length
  const note =
    ranked.length === 0
      ? "该 Campaign 暂无关联素材或指标数据。"
      : `共 ${ranked.length} 个素材；${thinSample > 0 ? `${thinSample} 个素材指标行数 < 2，排名参考性有限；` : ""}${usable.length === 0 ? "无素材有有效 CTR（曝光为 0 或未导入点击）。" : `有效 CTR 样本 ${usable.length} 个。`}`

  return {
    ranked,
    best: usable[0] ?? null,
    worst: usable.length > 1 ? usable[usable.length - 1] : null,
    note,
  }
}

// ==============================
// 下一轮建议一键创建（注入 5：进 P3 人工确认流，不自动生产）
// ==============================

const HOT_SUMMARY_MAX = 2000

interface RetrospectiveSignal {
  text: string
  source: "experiment" | "overview"
  experimentId: string | null
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

async function buildRetrospectiveSignal(
  workspaceId: string,
  sourceCampaignId: string,
  input: ProposeNextRoundInput,
): Promise<RetrospectiveSignal> {
  if (input.experimentId) {
    const experiment = await prisma.experiment.findFirst({
      where: { id: input.experimentId, workspaceId },
    })
    if (!experiment) {
      throw new AppException(
        "EXPERIMENT_NOT_FOUND",
        `Experiment 不存在或无权访问：${input.experimentId}`,
        404,
      )
    }
    if (experiment.status !== "CONCLUDED") {
      throw new AppException(
        "EXPERIMENT_NOT_CONCLUDED",
        `实验尚未结论（status=${experiment.status}），无可提取的复盘信号；请先调用结论接口`,
        400,
      )
    }
    const variants = (experiment.variants as unknown as Array<{ id: string; dimension: string; value: string }>) ?? []
    const winner = variants.find((variant) => variant.id === experiment.winningVariantId)
    const retrospective = (experiment.retrospective as unknown as {
      hypotheses?: Array<{ statement: string }>
    }) ?? { hypotheses: [] }
    const hypothesisLines = (retrospective.hypotheses ?? [])
      .slice(0, 2)
      .map((hyp, idx) => `${idx + 1}. ${hyp.statement}`)
      .join(" ")
    const text = [
      `[M5 复盘信号 · 源战役 ${sourceCampaignId}]`,
      `实验假设「${experiment.hypothesis}」结论：`,
      winner
        ? `胜出变体 ${winner.id}（${winner.dimension} 维度取值「${winner.value}」，primaryMetric=${experiment.primaryMetric}）。`
        : "未能判定胜出变体（详见 decisionReason）。",
      experiment.decisionReason ? `判定：${experiment.decisionReason}` : "",
      hypothesisLines ? `下一轮待验证假设：${hypothesisLines}` : "",
    ]
      .filter(Boolean)
      .join("\n")
    return { text: truncate(text, HOT_SUMMARY_MAX), source: "experiment", experimentId: experiment.id }
  }

  const overview = await getCampaignOverview(workspaceId, sourceCampaignId)
  const dimensions = await compareDimensions(workspaceId, sourceCampaignId)
  const hookComparison = dimensions.find((item) => item.dimension === "hook")
  const angleComparison = dimensions.find((item) => item.dimension === "creativeAngle")
  const bestHook = hookComparison?.groups.find((group) => group.ctr !== null)
  const bestAngle = angleComparison?.groups.find((group) => group.ctr !== null)
  const text = [
    `[M5 复盘信号 · 源战役 ${sourceCampaignId}]`,
    `总体表现：曝光 ${overview.metrics.totals.impressions}，点击 ${overview.metrics.totals.clicks}` +
      `（CTR=${overview.metrics.overallCtr ?? "无"}），完播率均值=${overview.metrics.meanCompletionRate ?? "无"}，` +
      `转化 ${overview.metrics.totals.conversions}。`,
    bestHook ? `Hook 维度最优取值「${bestHook.value}」（CTR=${bestHook.ctr}）。` : "",
    bestAngle ? `创意角度维度最优取值「${bestAngle.value}」（CTR=${bestAngle.ctr}）。` : "",
    "下一轮建议围绕上述最优取值扩展变体，并提高每变体样本量后再下结论。",
  ]
    .filter(Boolean)
    .join("\n")
  return { text: truncate(text, HOT_SUMMARY_MAX), source: "overview", experimentId: null }
}

async function deriveNextRoundName(workspaceId: string, sourceName: string): Promise<string> {
  const roundMatch = sourceName.match(/^(.*) · Round (\d+)$/)
  const baseName = roundMatch ? roundMatch[1] : sourceName
  let next = roundMatch ? Number(roundMatch[2]) + 1 : 2
  // 冲突消解：同名战役已存在则递增 Round 序号
  for (;;) {
    const candidate = `${baseName} · Round ${next}`
    const clash = await prisma.campaign.findFirst({
      where: { workspaceId, name: candidate },
      select: { id: true },
    })
    if (!clash) return candidate
    next += 1
  }
}

export interface ProposeNextRoundResult {
  nextCampaign: Awaited<ReturnType<typeof createCampaign>>
  briefs: Awaited<ReturnType<typeof generateBriefs>>["briefs"]
  briefsStatus: Awaited<ReturnType<typeof generateBriefs>>["status"]
  signal: RetrospectiveSignal
}

export async function proposeNextRound(
  workspaceId: string,
  actorId: string,
  input: ProposeNextRoundInput,
): Promise<ProposeNextRoundResult> {
  const sourceCampaign = await getCampaign(workspaceId, input.sourceCampaignId)

  const signal = await buildRetrospectiveSignal(workspaceId, input.sourceCampaignId, input)
  const nextName = input.name ?? (await deriveNextRoundName(workspaceId, sourceCampaign.name))

  // 注入 5：复用既有创建/流转/派发链路——新 Campaign 为人工确认流的载体
  const nextCampaign = await createCampaign(workspaceId, {
    brandKitId: sourceCampaign.brandKitId,
    industryPackId: sourceCampaign.industryPackId,
    name: nextName,
    businessGoal: sourceCampaign.businessGoal as CreateCampaignInput["businessGoal"],
    productIds: readStringArray(sourceCampaign.productIds),
    description: sourceCampaign.description ?? undefined,
    targetAudience: sourceCampaign.targetAudience ?? undefined,
    channels: readStringArray(sourceCampaign.channels),
    locale: sourceCampaign.locale ?? undefined,
    budgetRange: sourceCampaign.budgetRange ?? undefined,
    deadline: sourceCampaign.deadline ?? undefined,
  })
  await transitionCampaign(workspaceId, nextCampaign.id, "PLANNED", actorId)
  // 重读流转后的最新状态：createCampaign 返回的是 DRAFT 快照，直接返回会与库不一致
  const nextCampaignPlanned = await getCampaign(workspaceId, nextCampaign.id)

  const briefsResult = await generateBriefs(workspaceId, nextCampaign.id, actorId, {
    ...(input.templateId ? { templateId: input.templateId } : {}),
    hotSummary: signal.text,
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_EXPERIMENT_NEXT_ROUND,
    entityType: "campaign",
    entityId: nextCampaign.id,
    keyInput: {
      sourceCampaignId: sourceCampaign.id,
      experimentId: signal.experimentId,
      nextCampaignId: nextCampaign.id,
    },
    metadata: {
      signalSource: signal.source,
      nextCampaignName: nextName,
      briefsStatus: briefsResult.status,
      briefsCount: briefsResult.briefs.length,
      signalText: signal.text,
    },
    detail: `一键创建下一轮 Campaign（${sourceCampaign.name} → ${nextName}，DRAFT→PLANNED）+ generateBriefs 注入复盘信号（${briefsResult.briefs.length} 草案，进 P3 人工确认流）`,
  })

  return {
    nextCampaign: nextCampaignPlanned,
    briefs: briefsResult.briefs,
    briefsStatus: briefsResult.status,
    signal,
  }
}
