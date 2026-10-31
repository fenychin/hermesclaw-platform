/**
 * PerformanceMetric 服务（M5 / Prompt 7 · 数据回流：CSV 导入 + DeterministicMockMetricsProvider）
 *
 * - 渠道数据回流接口（正文第 3 条）：MetricsProvider.generate 纯函数生成一行指标；
 *   CSV 导入与 Mock 同步共用 upsertMetricRow（覆盖确认 / 归因冻结 / 审计语义一致）。
 * - 注入 4：逐行校验（错误行报告不中断整批）+ 覆盖导入需显式 confirmOverwrite
 *   + 全程审计（导入 growth.metrics.import / 覆盖 growth.metrics.overwrite /
 *   Mock 同步 growth.metrics.mock.sync，R3 动作分立）。
 * - 覆盖语义：@@unique([publishTaskId, metricDate, source]) 命中且未显式确认 →
 *   行级 METRICS_DUPLICATE 错误；确认覆盖时旧值快照记入审计 metadata.previous。
 * - 注入 3：每行指标在导入时刻冻结归因快照（attribution.chainComplete 可断言，
 *   链断不阻断回流）；归因列仅由导入路径写入，analytics/experiment 只读。
 * - 注入 6：ctr 为计算列（clicks/impressions，impressions=0 或 clicks 缺失 → null），
 *   导入入参不含 ctr（CSV 未知列直接拒绝）。
 * - source 词表：导入默认 "csv"（可自定义渠道标签，"mock" 为 DeterministicMock 保留字）。
 */
import { z } from "zod"
import { Prisma } from "../../generated/prisma/client"
import { prisma } from "./host"
import { AppException } from "./shared/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "./audit"
import {
  isAttributionChainComplete,
  resolveAttributionForPublishTask,
} from "./attribution-resolver"
import {
  METRICS_CSV_COLUMNS,
  buildMetricsCsvTemplate,
  metricsCsvCellSchemas,
  parseMetricsCsv,
  CsvSyntaxError,
  MetricsCsvHeaderError,
  type MetricsCsvRecord,
  type MetricsRowError,
} from "./metrics-csv"

// ==============================
// 输入契约
// ==============================

export const importMetricsInputSchema = z.object({
  csvText: z.string().min(1, "CSV 内容为空").max(2_000_000, "单批导入上限 2MB"),
  /** 渠道来源标签（唯一键组成部分；"mock" 为 DeterministicMockMetricsProvider 保留字） */
  source: z
    .string()
    .regex(/^[\w.-]{1,40}$/, "source 仅允许字母/数字/下划线/点/连字符（≤40 字符）")
    .refine((v) => v !== "mock", 'source "mock" 为 DeterministicMockMetricsProvider 保留字，请改用 mock 同步接口')
    .default("csv"),
  /** 覆盖导入显式确认（注入 4；未确认命中唯一键 → 行级 METRICS_DUPLICATE） */
  confirmOverwrite: z.boolean().default(false),
})

export type ImportMetricsInput = z.infer<typeof importMetricsInputSchema>

export const syncMockMetricsInputSchema = z
  .object({
    campaignId: z.string().min(1).optional(),
    publishTaskId: z.string().min(1).optional(),
    metricDate: metricsCsvCellSchemas.metricDate,
    confirmOverwrite: z.boolean().default(false),
  })
  .refine((v) => Boolean(v.publishTaskId ?? v.campaignId), "必须指定 publishTaskId 或 campaignId 之一")

export type SyncMockMetricsInput = z.infer<typeof syncMockMetricsInputSchema>

export interface ImportMetricsResult {
  totalRows: number
  imported: number
  overwritten: number
  failed: number
  errors: MetricsRowError[]
}

/** 单行指标值（metricDate/source/归因由行上下文携带；ctr 由服务层计算不入此结构） */
export interface MetricCellValues {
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

/** 单批导入行数上限（防误传超大文件拖垮请求） */
export const METRICS_IMPORT_MAX_ROWS = 1000

// ==============================
// 渠道数据回流接口（正文第 3 条）
// ==============================

export interface MetricsProviderInput {
  publishTaskId: string
  channel: string
  metricDate: string
}

export interface MetricsProvider {
  id: string
  generate(input: MetricsProviderInput): MetricCellValues
}

/** FNV-1a 32 位（确定性种子：同一 task+date 永远生成同一组指标） */
function hashSeed(input: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const roundTo = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits

/**
 * DeterministicMockMetricsProvider（正文第 3 条）：
 * 真实广告平台 API 首期不接入，Mock 以 publishTaskId+metricDate 为种子确定性生成
 * 合理量级指标——同输入重放得到同值（E2E 断言稳定，回放可复现）。
 */
export const deterministicMockMetricsProvider: MetricsProvider = {
  id: "deterministic-mock",
  generate(input) {
    const rand = mulberry32(hashSeed(`${input.publishTaskId}:${input.metricDate}`))
    const impressions = 1500 + Math.floor(rand() * 10500)
    const views = Math.round(impressions * (0.55 + rand() * 0.3))
    const watch3sRate = roundTo(0.25 + rand() * 0.5, 4)
    const completionRate = roundTo(0.08 + rand() * 0.47, 4)
    const clicks = Math.round(impressions * (0.008 + rand() * 0.052))
    const engagements = Math.round(views * (0.03 + rand() * 0.12))
    const leads = Math.round(rand() * rand() * 6)
    const conversions = leads > 0 ? Math.round(rand() * leads) : 0
    const revenue = roundTo(conversions * (40 + rand() * 360), 2)
    return { impressions, views, watch3sRate, completionRate, clicks, engagements, leads, conversions, revenue }
  },
}

// ==============================
// 逐行校验（注入 4：错误行报告不中断整批；一行内全部字段错误一次报全）
// ==============================

interface FieldError {
  field: string
  message: string
}

function parseOptionalCell(
  raw: string | null,
  field: string,
  schema: z.ZodType<string>,
  errors: FieldError[],
  transform: (v: string) => number,
): number | null {
  if (raw === null) return null
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    errors.push({ field, message: parsed.error?.issues[0]?.message ?? "格式非法" })
    return null
  }
  return transform(raw)
}

/**
 * 校验并转换单行单元格；任一字段非法即收集错误（不抛错），
 * 由调用方产出行级错误报告。
 */
export function validateMetricRecord(
  record: MetricsCsvRecord,
): { ok: true; publishTaskId: string; metricDate: string; values: MetricCellValues } | { ok: false; fieldErrors: FieldError[] } {
  const errors: FieldError[] = []
  const publishTaskId = record.publishTaskId
  if (!publishTaskId) errors.push({ field: "publishTaskId", message: "必填" })
  const metricDate = record.metricDate
  if (metricDate === null) {
    errors.push({ field: "metricDate", message: "必填" })
  } else if (!metricsCsvCellSchemas.metricDate.safeParse(metricDate).success) {
    errors.push({ field: "metricDate", message: "必须为 YYYY-MM-DD 有效日期" })
  }
  const impressionsRaw = record.impressions
  let impressions = -1
  if (impressionsRaw === null) {
    errors.push({ field: "impressions", message: "必填" })
  } else {
    const parsed = metricsCsvCellSchemas.nonNegativeInt.safeParse(impressionsRaw)
    if (!parsed.success) {
      errors.push({ field: "impressions", message: "必须为非负整数" })
    } else {
      impressions = Number(impressionsRaw)
    }
  }
  const views = parseOptionalCell(record.views, "views", metricsCsvCellSchemas.nonNegativeInt, errors, Number)
  const watch3sRate = parseOptionalCell(record.watch3sRate, "watch3sRate", metricsCsvCellSchemas.ratio, errors, Number)
  const completionRate = parseOptionalCell(
    record.completionRate,
    "completionRate",
    metricsCsvCellSchemas.ratio,
    errors,
    Number,
  )
  const clicks = parseOptionalCell(record.clicks, "clicks", metricsCsvCellSchemas.nonNegativeInt, errors, Number)
  const engagements = parseOptionalCell(
    record.engagements,
    "engagements",
    metricsCsvCellSchemas.nonNegativeInt,
    errors,
    Number,
  )
  const leads = parseOptionalCell(record.leads, "leads", metricsCsvCellSchemas.nonNegativeInt, errors, Number)
  const conversions = parseOptionalCell(
    record.conversions,
    "conversions",
    metricsCsvCellSchemas.nonNegativeInt,
    errors,
    Number,
  )
  const revenue = parseOptionalCell(record.revenue, "revenue", metricsCsvCellSchemas.amount, errors, Number)
  if (errors.length > 0 || impressions < 0 || metricDate === null || !publishTaskId) {
    return { ok: false, fieldErrors: errors }
  }
  return {
    ok: true,
    publishTaskId,
    metricDate,
    values: { impressions, views, watch3sRate, completionRate, clicks, engagements, leads, conversions, revenue },
  }
}

// ==============================
// 落库（覆盖确认 + 归因冻结 + 审计的唯一写入点）
// ==============================

interface UpsertMetricRowInput {
  workspaceId: string
  actorId: string
  publishTaskId: string
  metricDate: Date
  source: string
  confirmOverwrite: boolean
  values: MetricCellValues
  rawPayload: Record<string, unknown>
  /** 行号（错误报告与审计 metadata 用） */
  row?: number
}

type UpsertMetricRowResult =
  | { ok: true; action: "imported" | "overwritten"; metricId: string; chainComplete: boolean }
  | { ok: false; code: "METRICS_DUPLICATE"; message: string }

const metricDateIso = (date: Date): string => date.toISOString().slice(0, 10)

/**
 * 指标行唯一写入点：归因快照冻结（导入时刻）→ ctr 计算 → 唯一键查重 →
 * create（导入审计）/ update（覆盖审计，旧值入 metadata.previous）。
 * 覆盖是"新一次导入事件"：归因快照随覆盖重新冻结；analytics/experiment 无写入路径。
 */
async function upsertMetricRow(input: UpsertMetricRowInput): Promise<UpsertMetricRowResult> {
  const attribution = await resolveAttributionForPublishTask(input.workspaceId, input.publishTaskId)
  const chainComplete = isAttributionChainComplete(attribution)
  const attributionJson = { ...attribution, chainComplete }
  const ctr =
    input.values.clicks !== null && input.values.impressions > 0
      ? roundTo(input.values.clicks / input.values.impressions, 6)
      : null
  const dataValues = {
    impressions: input.values.impressions,
    views: input.values.views,
    watch3sRate: input.values.watch3sRate,
    completionRate: input.values.completionRate,
    clicks: input.values.clicks,
    ctr,
    engagements: input.values.engagements,
    leads: input.values.leads,
    conversions: input.values.conversions,
    revenue: input.values.revenue,
  }
  const rawPayloadJson = input.rawPayload as Prisma.InputJsonValue
  const attributionJsonValue = attributionJson as unknown as Prisma.InputJsonValue

  const existing = await prisma.performanceMetric.findUnique({
    where: {
      publishTaskId_metricDate_source: {
        publishTaskId: input.publishTaskId,
        metricDate: input.metricDate,
        source: input.source,
      },
    },
    select: {
      id: true,
      impressions: true,
      views: true,
      watch3sRate: true,
      completionRate: true,
      clicks: true,
      ctr: true,
      engagements: true,
      leads: true,
      conversions: true,
      revenue: true,
    },
  })

  if (existing) {
    if (!input.confirmOverwrite) {
      return {
        ok: false,
        code: "METRICS_DUPLICATE",
        message: `同任务同日同来源已存在指标（publishTaskId=${input.publishTaskId} metricDate=${metricDateIso(input.metricDate)} source=${input.source}）；覆盖导入需显式 confirmOverwrite=true`,
      }
    }
    const updated = await prisma.performanceMetric.update({
      where: { id: existing.id },
      data: {
        ...dataValues,
        rawPayload: rawPayloadJson,
        attribution: attributionJsonValue,
        syncedAt: new Date(),
        importedBy: input.actorId,
      },
    })
    await recordContentFactoryAudit({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: AuditAction.GROWTH_METRICS_OVERWRITE,
      entityType: "performance-metric",
      entityId: updated.id,
      keyInput: {
        publishTaskId: input.publishTaskId,
        metricDate: metricDateIso(input.metricDate),
        source: input.source,
      },
      metadata: {
        previous: existing,
        row: input.row,
        attributionChainComplete: chainComplete,
      },
      detail: `指标覆盖导入（confirmOverwrite=true，source=${input.source}），旧值记入 metadata.previous`,
      riskLevel: "medium",
    })
    return { ok: true, action: "overwritten", metricId: updated.id, chainComplete }
  }

  const created = await prisma.performanceMetric.create({
    data: {
      workspaceId: input.workspaceId,
      publishTaskId: input.publishTaskId,
      metricDate: input.metricDate,
      source: input.source,
      ...dataValues,
      rawPayload: rawPayloadJson,
      attribution: attributionJsonValue,
      importedBy: input.actorId,
    },
  })
  await recordContentFactoryAudit({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action:
      input.source === "mock" ? AuditAction.GROWTH_METRICS_MOCK_SYNC : AuditAction.GROWTH_METRICS_IMPORT,
    entityType: "performance-metric",
    entityId: created.id,
    keyInput: {
      publishTaskId: input.publishTaskId,
      metricDate: metricDateIso(input.metricDate),
      source: input.source,
    },
    metadata: {
      row: input.row,
      attributionChainComplete: chainComplete,
      ctr,
    },
    detail: `指标导入（source=${input.source}，attributionChainComplete=${chainComplete}）`,
  })
  return { ok: true, action: "imported", metricId: created.id, chainComplete }
}

// ==============================
// CSV 导入（正文第 3 条）
// ==============================

export async function importMetricsFromCsv(
  workspaceId: string,
  actorId: string,
  input: ImportMetricsInput,
): Promise<ImportMetricsResult> {
  let parsed
  try {
    parsed = parseMetricsCsv(input.csvText)
  } catch (error) {
    if (error instanceof CsvSyntaxError) {
      throw new AppException("METRICS_CSV_SYNTAX", error.message, 400, { line: error.line, col: error.col })
    }
    if (error instanceof MetricsCsvHeaderError) {
      throw new AppException(error.code, error.message, 400)
    }
    throw error
  }
  if (parsed.totalRows > METRICS_IMPORT_MAX_ROWS) {
    throw new AppException(
      "METRICS_IMPORT_TOO_LARGE",
      `单批导入行数超限：${parsed.totalRows} > ${METRICS_IMPORT_MAX_ROWS}`,
      400,
    )
  }

  const errors: MetricsRowError[] = [...parsed.rowErrors]
  let imported = 0
  let overwritten = 0
  for (const { row, record } of parsed.records) {
    const publishTaskIdHint = record.publishTaskId
    const metricDateHint = record.metricDate
    const validated = validateMetricRecord(record)
    if (!validated.ok) {
      errors.push({
        row,
        publishTaskId: publishTaskIdHint,
        metricDate: metricDateHint,
        code: "METRICS_FIELD_INVALID",
        message:
          (validated as { fieldErrors?: Array<{ field: string; message: string }> }).fieldErrors
            ?.map((f) => `${f.field}: ${f.message}`)
            .join("；") ?? "",
      })
      continue
    }
    const task = await prisma.publishTask.findFirst({
      where: { id: validated.publishTaskId, workspaceId },
      select: { id: true, status: true },
    })
    if (!task) {
      errors.push({
        row,
        publishTaskId: publishTaskIdHint,
        metricDate: metricDateHint,
        code: "METRICS_PUBLISH_TASK_NOT_FOUND",
        message: `PublishTask 不存在或无权访问：${publishTaskIdHint}`,
      })
      continue
    }
    if (task.status !== "PUBLISHED") {
      errors.push({
        row,
        publishTaskId: task.id,
        metricDate: metricDateHint,
        code: "METRICS_PUBLISH_TASK_NOT_PUBLISHED",
        message: `仅 PUBLISHED 任务可回流指标（当前状态：${task.status}）`,
      })
      continue
    }
    const outcome = await upsertMetricRow({
      workspaceId,
      actorId,
      publishTaskId: task.id,
      metricDate: new Date(`${validated.metricDate}T00:00:00.000Z`),
      source: input.source,
      confirmOverwrite: input.confirmOverwrite,
      values: validated.values,
      rawPayload: {
        origin: "csv-import",
        source: input.source,
        columns: METRICS_CSV_COLUMNS,
        record,
      },
      row,
    })
    if (outcome.ok) {
      if (outcome.action === "imported") imported += 1
      else overwritten += 1
    } else {
      errors.push({
        row,
        publishTaskId: task.id,
        metricDate: metricDateHint,
        code: (outcome as { code?: string }).code ?? "METRICS_ROW_INVALID",
        message: (outcome as { message?: string }).message ?? "",
      })
    }
  }
  return { totalRows: parsed.totalRows, imported, overwritten, failed: errors.length, errors }
}

// ==============================
// DeterministicMock 同步（正文第 3 条；E2E 主路径）
// ==============================

export async function syncMockMetrics(
  workspaceId: string,
  actorId: string,
  input: SyncMockMetricsInput,
): Promise<ImportMetricsResult> {
  const where: Record<string, unknown> = { workspaceId, status: "PUBLISHED" }
  if (input.publishTaskId) where.id = input.publishTaskId
  else where.campaignId = input.campaignId
  const tasks = await prisma.publishTask.findMany({
    where,
    select: { id: true, channel: true },
    orderBy: { createdAt: "asc" },
  })
  if (tasks.length === 0) {
    throw new AppException("METRICS_NO_PUBLISHED_TASKS", "未找到可回流的 PUBLISHED 发布任务", 404)
  }
  const errors: MetricsRowError[] = []
  let imported = 0
  let overwritten = 0
  let row = 0
  for (const task of tasks) {
    row += 1
    const values = deterministicMockMetricsProvider.generate({
      publishTaskId: task.id,
      channel: task.channel,
      metricDate: input.metricDate,
    })
    const outcome = await upsertMetricRow({
      workspaceId,
      actorId,
      publishTaskId: task.id,
      metricDate: new Date(`${input.metricDate}T00:00:00.000Z`),
      source: "mock",
      confirmOverwrite: input.confirmOverwrite,
      values,
      rawPayload: {
        origin: "deterministic-mock",
        generator: deterministicMockMetricsProvider.id,
        seed: `${task.id}:${input.metricDate}`,
        channel: task.channel,
        metricDate: input.metricDate,
      },
      row,
    })
    if (outcome.ok) {
      if (outcome.action === "imported") imported += 1
      else overwritten += 1
    } else {
      errors.push({
        row,
        publishTaskId: task.id,
        metricDate: input.metricDate,
        code: (outcome as { code?: string }).code ?? "METRICS_ROW_INVALID",
        message: (outcome as { message?: string }).message ?? "",
      })
    }
  }
  return { totalRows: tasks.length, imported, overwritten, failed: errors.length, errors }
}

// ==============================
// 查询与模板
// ==============================

export async function listPerformanceMetrics(
  workspaceId: string,
  options: { campaignId?: string; publishTaskId?: string; source?: string; metricDateFrom?: string; metricDateTo?: string } = {},
) {
  // PerformanceMetric 与 PublishTask 为软引用（无 FK relation）：
  // campaignId 维度先解析任务集合，再以 publishTaskId in 过滤
  let publishTaskIdFilter: string | { in: string[] } | undefined = options.publishTaskId
  if (options.campaignId) {
    const taskRows = await prisma.publishTask.findMany({
      where: { workspaceId, campaignId: options.campaignId },
      select: { id: true },
    })
    if (taskRows.length === 0) return []
    publishTaskIdFilter = { in: taskRows.map((row) => row.id) }
  }
  const where: Record<string, unknown> = { workspaceId }
  if (publishTaskIdFilter) where.publishTaskId = publishTaskIdFilter
  if (options.source) where.source = options.source
  if (options.metricDateFrom || options.metricDateTo) {
    where.metricDate = {
      ...(options.metricDateFrom ? { gte: new Date(`${options.metricDateFrom}T00:00:00.000Z`) } : {}),
      ...(options.metricDateTo ? { lte: new Date(`${options.metricDateTo}T00:00:00.000Z`) } : {}),
    }
  }
  return prisma.performanceMetric.findMany({
    where,
    orderBy: [{ metricDate: "desc" }, { id: "asc" }],
  })
}

/** 列模板（注入 4：文档化契约）——UI 下载与 M5 报告引用 */
export function getMetricsImportTemplate() {
  return {
    columns: METRICS_CSV_COLUMNS,
    computedNote: "ctr 为计算列（clicks/impressions，impressions=0 或 clicks 缺失 → null），禁止出现在 CSV 中",
    exampleCsv: buildMetricsCsvTemplate(),
  }
}
