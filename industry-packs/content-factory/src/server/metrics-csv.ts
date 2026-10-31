/**
 * Metrics CSV 解析器（M5 / Prompt 7 · 注入 4：列模板文档化 + 结构解析与数据校验分层）
 *
 * RFC4180 自写实现（仓库无 papaparse，不引入新依赖）：
 * - 引号字段 / 转义双引号（"" → "）/ CRLF 与 LF / 孤立 CR 行尾 / BOM 容错；
 * - 结构性错误（引号字段未闭合、字段中间出现引号、闭合引号后残留字符）fail-fast
 *   并精确定位行列——引号失衡后剩余内容不可靠，继续解析只会产生连锁误报；
 *   数据级错误（缺列/类型/范围）由 metrics-service 逐行报告不中断整批。
 * - 列模板（METRICS_CSV_COLUMNS）是导入契约的单一来源：
 *   ctr 为服务层计算列（clicks/impressions），禁止出现在 CSV 中。
 */
import { z } from "zod"

export class CsvSyntaxError extends Error {
  constructor(
    message: string,
    public readonly line: number,
    public readonly col: number,
  ) {
    super(`${message}（第 ${line} 行第 ${col} 列）`)
    this.name = "CsvSyntaxError"
  }
}

/** 指标 CSV 列模板（有序；impressions 必填，其余可空；ctr 为计算列不入模板） */
export const METRICS_CSV_COLUMNS = [
  "publishTaskId",
  "metricDate",
  "impressions",
  "views",
  "watch3sRate",
  "completionRate",
  "clicks",
  "engagements",
  "leads",
  "conversions",
  "revenue",
] as const

export type MetricsCsvColumn = (typeof METRICS_CSV_COLUMNS)[number]

/** CSV 中必填列（空值即行级错误）；其余列空值 → null */
const REQUIRED_COLUMNS: readonly MetricsCsvColumn[] = ["publishTaskId", "metricDate", "impressions"]

/** 解析后的原始行：单元格保留原始字符串（空单元格 → null），类型校验交给 metrics-service */
export type MetricsCsvRecord = Record<MetricsCsvColumn, string | null>

/** 携带数据行号（不含表头，从 1 起，空行不计）的记录——与服务层行级错误报告同一行号体系 */
export interface MetricsCsvParsedRecord {
  row: number
  record: MetricsCsvRecord
}

export interface MetricsCsvParseResult {
  records: MetricsCsvParsedRecord[]
  /** 数据行总数（不含表头与空行，含列数不符的错误行） */
  totalRows: number
  rowErrors: MetricsRowError[]
}

/** RFC4180 逐字符解析：返回单元格矩阵（保留原始字符串，不裁剪空格以外的内容） */
export function parseCsvRows(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuotes = false
  let afterClosingQuote = false
  let line = 1
  let col = 1

  const pushField = () => {
    row.push(field)
    field = ""
    afterClosingQuote = false
  }
  const pushRow = () => {
    pushField()
    rows.push(row)
    row = []
  }

  let i = 0
  while (i < input.length) {
    const ch = input[i] as string
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i += 2
          col += 2
          continue
        }
        inQuotes = false
        afterClosingQuote = true
        i += 1
        col += 1
        continue
      }
      if (ch === "\n") {
        line += 1
        col = 1
      } else {
        col += 1
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"') {
      if (afterClosingQuote) {
        throw new CsvSyntaxError('闭合引号后再次出现引号（转义请使用 ""）', line, col)
      }
      if (field.length > 0) {
        throw new CsvSyntaxError("字段中间出现引号（RFC4180 要求引号字段整体以引号开头）", line, col)
      }
      inQuotes = true
      i += 1
      col += 1
      continue
    }
    if (afterClosingQuote && ch !== "," && ch !== "\r" && ch !== "\n") {
      throw new CsvSyntaxError(`闭合引号后出现非法字符 "${ch}"`, line, col)
    }
    if (ch === ",") {
      pushField()
      i += 1
      col += 1
      continue
    }
    if (ch === "\r" || ch === "\n") {
      pushRow()
      if (ch === "\r" && input[i + 1] === "\n") i += 1
      line += 1
      col = 1
      i += 1
      continue
    }
    field += ch
    i += 1
    col += 1
  }
  if (inQuotes) {
    throw new CsvSyntaxError("引号字段未闭合", line, col)
  }
  if (field.length > 0 || row.length > 0) pushRow()
  return rows
}

/**
 * 解析指标 CSV：表头校验（缺必填列 / 未知列 → 抛错，属契约错误非行级数据错误）
 * + 逐行映射（列数不符 → 行级错误占位 record，由调用方按 errors 报告）。
 */
export function parseMetricsCsv(text: string): MetricsCsvParseResult {
  const rows = parseCsvRows(text)
  if (rows.length === 0) {
    return { records: [], totalRows: 0, rowErrors: [] }
  }

  const header = (rows[0] as string[]).map((cell) => cell.trim())
  const missing = REQUIRED_COLUMNS.filter((name) => !header.includes(name))
  if (missing.length > 0) {
    throw new MetricsCsvHeaderError(`缺少必填列：${missing.join(", ")}`, "METRICS_CSV_MISSING_COLUMN")
  }
  const known = new Set<string>(METRICS_CSV_COLUMNS)
  const unknown = header.filter((name) => name.length > 0 && !known.has(name))
  if (unknown.length > 0) {
    throw new MetricsCsvHeaderError(
      `存在未知列：${unknown.join(", ")}（ctr 为计算列，禁止导入；允许列：${METRICS_CSV_COLUMNS.join(", ")}）`,
      "METRICS_CSV_UNKNOWN_COLUMN",
    )
  }

  const records: MetricsCsvParsedRecord[] = []
  const rowErrors: MetricsRowError[] = []
  let totalRows = 0
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r] as string[]
    if (cells.every((cell) => cell.trim() === "")) continue
    totalRows += 1
    if (cells.length !== header.length) {
      rowErrors.push({
        row: totalRows,
        publishTaskId: null,
        metricDate: null,
        code: "METRICS_CSV_COLUMN_COUNT",
        message: `列数不符：期望 ${header.length} 列，实际 ${cells.length} 列`,
      })
      continue
    }
    const record = {} as Record<MetricsCsvColumn, string | null>
    header.forEach((name, idx) => {
      if (name in record) return
      const raw = (cells[idx] ?? "").trim()
      record[name as MetricsCsvColumn] = raw === "" ? null : raw
    })
    records.push({ row: totalRows, record })
  }
  return { records, totalRows, rowErrors }
}

export class MetricsCsvHeaderError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message)
    this.name = "MetricsCsvHeaderError"
  }
}

export interface MetricsRowError {
  /** CSV 数据行号（不含表头，从 1 起） */
  row: number
  publishTaskId: string | null
  metricDate: string | null
  code: string
  message: string
}

/** 示例行（文档化列模板用；列顺序与 METRICS_CSV_COLUMNS 一致） */
const TEMPLATE_EXAMPLE_ROWS = [
  "cmexamplerun0001,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50",
  "cmexamplerun0002,2026-09-16,9500,7000,0.48,0.27,260,700,9,3,402.00",
]

/** 生成 CSV 列模板（表头 + 示例行），供 UI 下载与文档引用 */
export function buildMetricsCsvTemplate(): string {
  return [METRICS_CSV_COLUMNS.join(","), ...TEMPLATE_EXAMPLE_ROWS].join("\n")
}

/** 行单元格 zod 校验器共用基元：非负整数 / [0,1] 比率 / 非负金额 */
export const metricsCsvCellSchemas = {
  nonNegativeInt: z.string().regex(/^\d+$/, "必须为非负整数"),
  ratio: z
    .string()
    .regex(/^\d+(\.\d+)?$/, "必须为非负数字")
    .refine((v) => Number(v) <= 1, "比率不能大于 1"),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "必须为非负金额（最多两位小数）"),
  metricDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "必须为 YYYY-MM-DD")
    .refine((v) => {
      const [year, month, day] = v.split("-").map(Number)
      const utc = new Date(Date.UTC(year, month - 1, day))
      return utc.getUTCMonth() + 1 === month && utc.getUTCDate() === day
    }, "必须为有效日期"),
} as const
