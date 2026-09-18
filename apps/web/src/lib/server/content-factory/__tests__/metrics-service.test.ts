// @vitest-environment node
/**
 * M5 / Prompt 7 · metrics-service 单测
 *
 * 覆盖：
 * - validateMetricRecord：必填 / 类型 / 范围错误收集（一行报全，不抛错）
 * - importMetricsFromCsv：语法与表头错误 → AppException 转换；行级错误不中断整批；
 *   PUBLISHED 状态门禁；唯一键命中 → METRICS_DUPLICATE；显式 confirmOverwrite →
 *   覆盖 + 旧值入审计 metadata.previous；ctr 计算列（impressions=0 → null）
 * - deterministicMockMetricsProvider：同输入恒等（确定性种子）+ 数值不变量
 * - syncMockMetrics：source="mock" 保留字语义 + 空 PUBLISHED 集 → 404
 * - listPerformanceMetrics：campaignId 软引用（先解析任务集合再 in 过滤）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  isAttributionChainComplete,
  resolveAttributionForPublishTask,
} from "@/lib/server/content-factory/attribution-resolver"
import { AppException } from "@/lib/server/exceptions"
import { METRICS_CSV_COLUMNS, type MetricsCsvRecord } from "../metrics-csv"
import {
  deterministicMockMetricsProvider,
  getMetricsImportTemplate,
  importMetricsFromCsv,
  listPerformanceMetrics,
  syncMockMetrics,
  validateMetricRecord,
} from "../metrics-service"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    performanceMetric: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    publishTask: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/content-factory/audit", () => ({
  recordContentFactoryAudit: vi.fn().mockResolvedValue(undefined),
  computeInputHash: vi.fn().mockReturnValue("hash-stub"),
}))

vi.mock("@/lib/server/content-factory/attribution-resolver", () => ({
  resolveAttributionForPublishTask: vi.fn(),
  isAttributionChainComplete: vi.fn(),
}))

const performanceMetric = vi.mocked(prisma.performanceMetric, true)
const publishTask = vi.mocked(prisma.publishTask, true)
const audit = vi.mocked(recordContentFactoryAudit)
const resolveAttribution = vi.mocked(resolveAttributionForPublishTask)
const chainComplete = vi.mocked(isAttributionChainComplete)

const SNAPSHOT = {
  publishTaskId: "t-1",
  campaignId: "c-1",
  scriptId: "s-1",
  briefId: "b-1",
  templateId: "tpl-1",
  templateVersion: 3,
  creativeAngle: "痛点开场",
  hook: "问句",
  channel: "tiktok",
  locale: "zh-CN",
  assets: [],
  links: [],
  resolvedAt: "2026-09-15T00:00:00.000Z",
}

function csvRecord(partial: Partial<MetricsCsvRecord>): MetricsCsvRecord {
  return {
    publishTaskId: null,
    metricDate: null,
    impressions: null,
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

const HEADER = METRICS_CSV_COLUMNS.join(",")

function mockTaskMap(tasks: Record<string, { id: string; status: string } | null>) {
  publishTask.findFirst.mockImplementation(((args: { where: { id: string } }) =>
    Promise.resolve(tasks[args.where.id] ?? null)) as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveAttribution.mockResolvedValue(SNAPSHOT as never)
  chainComplete.mockReturnValue(true)
})

describe("validateMetricRecord · 逐行校验（一行报全）", () => {
  it("全字段合法行 → ok:true，values 类型转换精确", () => {
    const result = validateMetricRecord(
      csvRecord({
        publishTaskId: "t-1",
        metricDate: "2026-09-15",
        impressions: "12000",
        views: "8400",
        watch3sRate: "0.52",
        completionRate: "0.31",
        clicks: "410",
        engagements: "960",
        leads: "18",
        conversions: "6",
        revenue: "860.50",
      }),
    )
    expect(result).toEqual({
      ok: true,
      publishTaskId: "t-1",
      metricDate: "2026-09-15",
      values: {
        impressions: 12000,
        views: 8400,
        watch3sRate: 0.52,
        completionRate: 0.31,
        clicks: 410,
        engagements: 960,
        leads: 18,
        conversions: 6,
        revenue: 860.5,
      },
    })
  })

  it("三个必填列缺失 → 三条错误一次报全", () => {
    const result = validateMetricRecord(csvRecord({}))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.fieldErrors).toEqual([
        { field: "publishTaskId", message: "必填" },
        { field: "metricDate", message: "必填" },
        { field: "impressions", message: "必填" },
      ])
    }
  })

  it("可选列空值 → null（合法）", () => {
    const result = validateMetricRecord(
      csvRecord({ publishTaskId: "t-1", metricDate: "2026-09-15", impressions: "100" }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.values.views).toBeNull()
      expect(result.values.revenue).toBeNull()
    }
  })

  it("impressions 非整数 / 比率>1 / 金额三位小数 / 日期非法 → 各自报错", () => {
    const bad = validateMetricRecord(
      csvRecord({
        publishTaskId: "t-1",
        metricDate: "2026-02-30",
        impressions: "12.5",
        watch3sRate: "1.5",
        revenue: "10.555",
      }),
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      const fields = bad.fieldErrors.map((e) => e.field)
      expect(fields).toEqual(
        expect.arrayContaining(["metricDate", "impressions", "watch3sRate", "revenue"]),
      )
      expect(bad.fieldErrors.find((e) => e.field === "watch3sRate")?.message).toContain("大于 1")
    }
  })

  it("错误行一行内多个字段错误合并报告（不抛错）", () => {
    const bad = validateMetricRecord(csvRecord({ metricDate: "20260915", impressions: "abc" }))
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.fieldErrors).toHaveLength(3)
    }
  })
})

describe("importMetricsFromCsv · CSV 导入主路径", () => {
  const CSV_OK = [
    HEADER,
    "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50",
    "t-2,2026-09-16,9500,7000,0.48,0.27,260,700,9,3,402.00",
  ].join("\n")

  beforeEach(() => {
    mockTaskMap({
      "t-1": { id: "t-1", status: "PUBLISHED" },
      "t-2": { id: "t-2", status: "PUBLISHED" },
      "t-zero": { id: "t-zero", status: "PUBLISHED" },
      "t-draft": { id: "t-draft", status: "IN_REVIEW" },
    })
    performanceMetric.findUnique.mockResolvedValue(null as never)
    performanceMetric.create.mockImplementation(((args: { data: { publishTaskId: string } }) =>
      Promise.resolve({ id: `pm-${args.data.publishTaskId}` })) as never)
    performanceMetric.update.mockResolvedValue({ id: "pm-1" } as never)
  })

  it("两行有效导入 → imported=2，ctr 为计算列（410/12000=0.034167），审计 growth.metrics.import ×2", async () => {
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: CSV_OK,
      source: "csv",
      confirmOverwrite: false,
    })

    expect(result).toEqual({ totalRows: 2, imported: 2, overwritten: 0, failed: 0, errors: [] })
    expect(performanceMetric.create).toHaveBeenCalledTimes(2)

    const firstData = (performanceMetric.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data
    expect(firstData.ctr).toBe(0.034167)
    expect(firstData.metricDate).toEqual(new Date("2026-09-15T00:00:00.000Z"))
    expect(firstData.rawPayload).toMatchObject({ origin: "csv-import", source: "csv" })
    expect((firstData.rawPayload as { columns: string[] }).columns).toEqual(METRICS_CSV_COLUMNS)
    // 归因快照冻结：attribution 含导入时刻解析结果 + chainComplete 标记
    expect(firstData.attribution).toMatchObject({ publishTaskId: "t-1", chainComplete: true })

    expect(audit).toHaveBeenCalledTimes(2)
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-test-123",
        actorId: "u-test-123",
        action: "growth.metrics.import",
        entityType: "performance-metric",
        entityId: "pm-t-1",
        keyInput: { publishTaskId: "t-1", metricDate: "2026-09-15", source: "csv" },
        metadata: expect.objectContaining({ row: 1, attributionChainComplete: true, ctr: 0.034167 }),
      }),
    )
  })

  it("impressions=0 → ctr 为 null（计算列边界）", async () => {
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: `${HEADER}\nt-zero,2026-09-15,0,100,0.5,0.3,10,50,1,0,20.00`,
      source: "csv",
      confirmOverwrite: false,
    })
    expect(result.imported).toBe(1)
    const data = (performanceMetric.create.mock.calls[0]?.[0] as { data: { ctr: unknown } }).data
    expect(data.ctr).toBeNull()
  })

  it("行级错误混合：列数不符 + 字段非法 → 报告不中断，有效行照常导入", async () => {
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: [
        HEADER,
        "t-bad,2026-09-15,100,50",
        ["t-field", "20260915", "abc", "", "", "", "", "", "", "", ""].join(","),
        "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50",
      ].join("\n"),
      source: "csv",
      confirmOverwrite: false,
    })

    expect(result.totalRows).toBe(3)
    expect(result.imported).toBe(1)
    expect(result.failed).toBe(2)
    expect(result.errors.map((e) => e.code)).toEqual([
      "METRICS_CSV_COLUMN_COUNT",
      "METRICS_FIELD_INVALID",
    ])
    // METRICS_FIELD_INVALID 行：一行内多个字段错误合并为一条行级错误
    const fieldError = result.errors.find((e) => e.code === "METRICS_FIELD_INVALID")
    expect(fieldError?.message).toContain("metricDate")
    expect(fieldError?.message).toContain("impressions")
    expect(performanceMetric.create).toHaveBeenCalledTimes(1)
  })

  it("PublishTask 不存在 → METRICS_PUBLISH_TASK_NOT_FOUND 行级错误；同批其他行不受影响", async () => {
    mockTaskMap({ "t-1": { id: "t-1", status: "PUBLISHED" } })
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: [
        HEADER,
        "t-ghost,2026-09-15,1000,800,0.5,0.3,10,50,1,0,20.00",
        "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50",
      ].join("\n"),
      source: "csv",
      confirmOverwrite: false,
    })

    expect(result.imported).toBe(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({
      row: 1,
      publishTaskId: "t-ghost",
      code: "METRICS_PUBLISH_TASK_NOT_FOUND",
    })
  })

  it("非 PUBLISHED 任务 → METRICS_PUBLISH_TASK_NOT_PUBLISHED（仅 PUBLISHED 可回流）", async () => {
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: `${HEADER}\nt-draft,2026-09-15,1000,800,0.5,0.3,10,50,1,0,20.00`,
      source: "csv",
      confirmOverwrite: false,
    })
    expect(result.imported).toBe(0)
    expect(result.errors[0]).toMatchObject({
      code: "METRICS_PUBLISH_TASK_NOT_PUBLISHED",
      message: expect.stringContaining("IN_REVIEW"),
    })
    expect(performanceMetric.create).not.toHaveBeenCalled()
  })

  it("唯一键命中且未确认 → METRICS_DUPLICATE 行级错误，update 零调用", async () => {
    performanceMetric.findUnique.mockResolvedValue({ id: "pm-1", impressions: 1 } as never)
    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: `${HEADER}\nt-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50`,
      source: "csv",
      confirmOverwrite: false,
    })

    expect(result.imported).toBe(0)
    expect(result.errors[0]?.code).toBe("METRICS_DUPLICATE")
    expect(result.errors[0]?.message).toContain("confirmOverwrite=true")
    expect(performanceMetric.update).not.toHaveBeenCalled()
  })

  it("confirmOverwrite=true → 覆盖导入：update + 旧值入审计 metadata.previous（medium 风险）", async () => {
    const existing = { id: "pm-1", impressions: 100, clicks: 5 }
    performanceMetric.findUnique.mockResolvedValue(existing as never)
    performanceMetric.update.mockResolvedValue({ id: "pm-1" } as never)

    const result = await importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: `${HEADER}\nt-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50`,
      source: "csv",
      confirmOverwrite: true,
    })

    expect(result).toMatchObject({ imported: 0, overwritten: 1, failed: 0 })
    expect(performanceMetric.create).not.toHaveBeenCalled()
    expect(performanceMetric.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pm-1" },
        data: expect.objectContaining({ impressions: 12000, importedBy: "u-test-123" }),
      }),
    )
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.metrics.overwrite",
        entityId: "pm-1",
        metadata: expect.objectContaining({
          previous: existing,
          attributionChainComplete: true,
        }),
        riskLevel: "medium",
      }),
    )
  })

  it("CSV 语法错误 → AppException(METRICS_CSV_SYNTAX) 附 line/col 精确定位", async () => {
    const promise = importMetricsFromCsv("ws-test-123", "u-test-123", {
      csvText: `${HEADER}\n"unterminated`,
      source: "csv",
      confirmOverwrite: false,
    })
    await expect(promise).rejects.toBeInstanceOf(AppException)
    await expect(promise).rejects.toMatchObject({
      errorCode: "METRICS_CSV_SYNTAX",
      httpStatus: 400,
      details: { line: 2 },
    })
    expect(performanceMetric.create).not.toHaveBeenCalled()
  })

  it("表头含计算列 ctr → AppException(METRICS_CSV_UNKNOWN_COLUMN)", async () => {
    await expect(
      importMetricsFromCsv("ws-test-123", "u-test-123", {
        csvText: `${HEADER},ctr\nt-1,2026-09-15,100,0.1`,
        source: "csv",
        confirmOverwrite: false,
      }),
    ).rejects.toMatchObject({ errorCode: "METRICS_CSV_UNKNOWN_COLUMN" })
  })

  it("表头缺必填列 → AppException(METRICS_CSV_MISSING_COLUMN)", async () => {
    await expect(
      importMetricsFromCsv("ws-test-123", "u-test-123", {
        csvText: "metricDate\n2026-09-15",
        source: "csv",
        confirmOverwrite: false,
      }),
    ).rejects.toMatchObject({ errorCode: "METRICS_CSV_MISSING_COLUMN" })
  })

  it("超过 1000 行 → AppException(METRICS_IMPORT_TOO_LARGE)", async () => {
    const tooMany = [
      HEADER,
      ...Array.from({ length: 1001 }, (_, i) => `t-${i},2026-09-15,100`),
    ].join("\n")
    await expect(
      importMetricsFromCsv("ws-test-123", "u-test-123", {
        csvText: tooMany,
        source: "csv",
        confirmOverwrite: false,
      }),
    ).rejects.toMatchObject({ errorCode: "METRICS_IMPORT_TOO_LARGE" })
  })
})

describe("deterministicMockMetricsProvider · 确定性生成", () => {
  const input = { publishTaskId: "t-1", channel: "tiktok", metricDate: "2026-09-15" }

  it("同输入重放得到同值（确定性种子）", () => {
    const first = deterministicMockMetricsProvider.generate(input)
    const second = deterministicMockMetricsProvider.generate(input)
    expect(second).toEqual(first)
  })

  it("数值不变量：范围合理，conversions ≤ leads", () => {
    const values = deterministicMockMetricsProvider.generate(input)
    expect(values.impressions).toBeGreaterThanOrEqual(1500)
    expect(values.impressions).toBeLessThan(12000)
    expect(values.views).toBeLessThanOrEqual(values.impressions)
    expect(values.watch3sRate).toBeGreaterThanOrEqual(0.25)
    expect(values.watch3sRate).toBeLessThanOrEqual(0.75)
    expect(values.completionRate).toBeGreaterThanOrEqual(0.08)
    expect(values.completionRate).toBeLessThanOrEqual(0.55)
    expect(values.clicks).toBeLessThanOrEqual(values.impressions)
    expect(values.conversions).toBeLessThanOrEqual(values.leads)
  })
})

describe("syncMockMetrics · DeterministicMock 同步（E2E 主路径）", () => {
  beforeEach(() => {
    performanceMetric.findUnique.mockResolvedValue(null as never)
    performanceMetric.create.mockImplementation(((args: { data: { publishTaskId: string } }) =>
      Promise.resolve({ id: `pm-${args.data.publishTaskId}` })) as never)
  })

  it("PUBLISHED 任务同步 → source 固定 mock，审计 growth.metrics.mock.sync", async () => {
    publishTask.findMany.mockResolvedValue([
      { id: "t-1", channel: "tiktok" },
      { id: "t-2", channel: "youtube" },
    ] as never)

    const result = await syncMockMetrics("ws-test-123", "u-test-123", {
      campaignId: "c-1",
      metricDate: "2026-09-15",
      confirmOverwrite: false,
    })

    expect(result).toEqual({ totalRows: 2, imported: 2, overwritten: 0, failed: 0, errors: [] })
    expect(publishTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123", status: "PUBLISHED", campaignId: "c-1" },
      }),
    )

    const firstData = (performanceMetric.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data
    expect(firstData.source).toBe("mock")
    expect(firstData.rawPayload).toMatchObject({
      origin: "deterministic-mock",
      generator: "deterministic-mock",
      seed: "t-1:2026-09-15",
    })

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.metrics.mock.sync",
        entityId: "pm-t-1",
      }),
    )
  })

  it("无 PUBLISHED 任务 → 404 METRICS_NO_PUBLISHED_TASKS", async () => {
    publishTask.findMany.mockResolvedValue([] as never)
    await expect(
      syncMockMetrics("ws-test-123", "u-test-123", {
        publishTaskId: "t-1",
        metricDate: "2026-09-15",
        confirmOverwrite: false,
      }),
    ).rejects.toMatchObject({ errorCode: "METRICS_NO_PUBLISHED_TASKS", httpStatus: 404 })
  })

  it("唯一键命中且未确认 → 行级 METRICS_DUPLICATE（failed 计数）", async () => {
    publishTask.findMany.mockResolvedValue([{ id: "t-1", channel: "tiktok" }] as never)
    performanceMetric.findUnique.mockResolvedValue({ id: "pm-1", impressions: 1 } as never)

    const result = await syncMockMetrics("ws-test-123", "u-test-123", {
      campaignId: "c-1",
      metricDate: "2026-09-15",
      confirmOverwrite: false,
    })

    expect(result.imported).toBe(0)
    expect(result.errors[0]?.code).toBe("METRICS_DUPLICATE")
  })
})

describe("listPerformanceMetrics · 软引用查询", () => {
  it("campaignId → 先解析任务集合，再以 publishTaskId in 过滤（含日期范围）", async () => {
    publishTask.findMany.mockResolvedValue([{ id: "t-1" }, { id: "t-2" }] as never)
    performanceMetric.findMany.mockResolvedValue([] as never)

    await listPerformanceMetrics("ws-test-123", {
      campaignId: "c-1",
      source: "csv",
      metricDateFrom: "2026-09-01",
      metricDateTo: "2026-09-15",
    })

    expect(publishTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws-test-123", campaignId: "c-1" } }),
    )
    expect(performanceMetric.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: "ws-test-123",
          publishTaskId: { in: ["t-1", "t-2"] },
          source: "csv",
          metricDate: {
            gte: new Date("2026-09-01T00:00:00.000Z"),
            lte: new Date("2026-09-15T00:00:00.000Z"),
          },
        },
        orderBy: [{ metricDate: "desc" }, { id: "asc" }],
      }),
    )
  })

  it("campaignId 下无任务 → 直接返回空数组（指标查询零触达）", async () => {
    publishTask.findMany.mockResolvedValue([] as never)
    const result = await listPerformanceMetrics("ws-test-123", { campaignId: "c-empty" })
    expect(result).toEqual([])
    expect(performanceMetric.findMany).not.toHaveBeenCalled()
  })
})

describe("getMetricsImportTemplate · 列模板契约", () => {
  it("columns 与解析器契约同源，exampleCsv 可往返解析", () => {
    const template = getMetricsImportTemplate()
    expect(template.columns).toEqual(METRICS_CSV_COLUMNS)
    expect(template.computedNote).toContain("ctr")
    const lines = template.exampleCsv.split("\n")
    expect(lines[0]).toBe(METRICS_CSV_COLUMNS.join(","))
    expect(lines).toHaveLength(3)
  })
})
