// @vitest-environment node
/**
 * M5 / Prompt 7 · metrics-csv 单测（纯函数，零 mock）
 *
 * 覆盖：
 * - RFC4180 逐字符解析：引号字段 / 转义双引号 / CRLF·LF·孤立 CR / BOM / 末行无换行
 * - 结构性语法错误 fail-fast + 行列精确定位（未闭合 / 字段中间引号 / 闭合后残留）
 * - 表头契约校验：缺必填列 / 未知列（含计算列 ctr）
 * - 行级映射：列数不符占位 / 空行跳过 / 空单元格 → null
 * - 列模板往返一致性（buildMetricsCsvTemplate → parseMetricsCsv）
 * - 单元格校验基元（nonNegativeInt / ratio / amount / metricDate）
 */
import { describe, it, expect } from "vitest"
import {
  CsvSyntaxError,
  MetricsCsvHeaderError,
  METRICS_CSV_COLUMNS,
  buildMetricsCsvTemplate,
  metricsCsvCellSchemas,
  parseCsvRows,
  parseMetricsCsv,
} from "../metrics-csv"

const HEADER = METRICS_CSV_COLUMNS.join(",")

describe("parseCsvRows · RFC4180 基础解析", () => {
  it("单行多列与 LF 多行", () => {
    expect(parseCsvRows("a,b,c")).toEqual([["a", "b", "c"]])
    expect(parseCsvRows("a,b\nc,d\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ])
  })

  it("CRLF 与孤立 CR 行尾等价处理", () => {
    expect(parseCsvRows("a,b\r\nc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ])
    expect(parseCsvRows("a,b\rc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ])
  })

  it("引号字段内含逗号与换行不拆分", () => {
    expect(parseCsvRows('"a,b",c')).toEqual([["a,b", "c"]])
    expect(parseCsvRows('"line1\nline2",x')).toEqual([["line1\nline2", "x"]])
  })

  it('转义双引号 "" → " ', () => {
    expect(parseCsvRows('"say ""hi""",end')).toEqual([['say "hi"', "end"]])
  })

  it("BOM 容错：表头首列不被污染", () => {
    const rows = parseCsvRows(`\uFEFF${HEADER}\nt-1,2026-09-15,100`)
    expect(rows[0]?.[0]).toBe("publishTaskId")
  })

  it("末行无换行仍产出完整行；空字符串不产生行", () => {
    expect(parseCsvRows("a,b")).toEqual([["a", "b"]])
    expect(parseCsvRows("")).toEqual([])
  })
})

describe("parseCsvRows · 结构性语法错误 fail-fast（行列定位）", () => {
  it("引号字段未闭合", () => {
    try {
      parseCsvRows(`header\n"unterminated`)
      expect.unreachable("应抛出 CsvSyntaxError")
    } catch (error) {
      expect(error).toBeInstanceOf(CsvSyntaxError)
      const err = error as CsvSyntaxError
      expect(err.message).toContain("未闭合")
      expect(err.line).toBe(2)
    }
  })

  it("字段中间出现引号（无前导引号）", () => {
    try {
      parseCsvRows('ab"c')
      expect.unreachable("应抛出 CsvSyntaxError")
    } catch (error) {
      const err = error as CsvSyntaxError
      expect(err.message).toContain("字段中间出现引号")
      expect(err.line).toBe(1)
      expect(err.col).toBe(3)
    }
  })

  it("闭合引号后残留非法字符", () => {
    try {
      parseCsvRows('"ok"x')
      expect.unreachable("应抛出 CsvSyntaxError")
    } catch (error) {
      const err = error as CsvSyntaxError
      expect(err.message).toContain("闭合引号后出现非法字符")
      expect(err.col).toBe(5)
    }
  })

  it("错误行号跨行精确定位（错误在第 3 行）", () => {
    try {
      parseCsvRows("a,b\nc,d\n\"oops")
      expect.unreachable("应抛出 CsvSyntaxError")
    } catch (error) {
      expect((error as CsvSyntaxError).line).toBe(3)
    }
  })
})

describe("parseMetricsCsv · 表头契约校验", () => {
  it("缺必填列 → MetricsCsvHeaderError(METRICS_CSV_MISSING_COLUMN)", () => {
    // 缺 publishTaskId / impressions
    try {
      parseMetricsCsv("metricDate\n2026-09-15")
      expect.unreachable("应抛出 MetricsCsvHeaderError")
    } catch (error) {
      expect(error).toBeInstanceOf(MetricsCsvHeaderError)
      const err = error as MetricsCsvHeaderError
      expect(err.code).toBe("METRICS_CSV_MISSING_COLUMN")
      expect(err.message).toContain("publishTaskId")
      expect(err.message).toContain("impressions")
    }
  })

  it("未知列（含计算列 ctr）→ METRICS_CSV_UNKNOWN_COLUMN，报文说明 ctr 禁止导入", () => {
    try {
      parseMetricsCsv(`${HEADER},ctr\nt-1,2026-09-15,100,0.1`)
      expect.unreachable("应抛出 MetricsCsvHeaderError")
    } catch (error) {
      const err = error as MetricsCsvHeaderError
      expect(err.code).toBe("METRICS_CSV_UNKNOWN_COLUMN")
      expect(err.message).toContain("ctr")
    }
  })

  it("空输入 → 空结果不抛错", () => {
    expect(parseMetricsCsv("")).toEqual({ records: [], totalRows: 0, rowErrors: [] })
  })
})

describe("parseMetricsCsv · 行级映射", () => {
  const FULL_CSV = [
    HEADER,
    "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50",
    "t-2,2026-09-16,9500,7000,0.48,0.27,260,700,9,3,402.00",
  ].join("\n")

  it("正常两行 → records 结构完整（row 从 1 计）", () => {
    const result = parseMetricsCsv(FULL_CSV)
    expect(result.totalRows).toBe(2)
    expect(result.rowErrors).toEqual([])
    expect(result.records).toHaveLength(2)
    const first = result.records[0]
    expect(first).toMatchObject({
      row: 1,
      record: {
        publishTaskId: "t-1",
        metricDate: "2026-09-15",
        impressions: "12000",
      },
    })
    // ctr 为计算列，禁止出现在导入 record 中
    expect(first?.record).not.toHaveProperty("ctr")
  })

  it("空单元格 → null（可选列）", () => {
    const result = parseMetricsCsv(
      [HEADER, ["t-1", "2026-09-15", "100", "", "", "", "", "", "", "", ""].join(",")].join("\n"),
    )
    const record = result.records[0]?.record
    expect(record?.views).toBeNull()
    expect(record?.revenue).toBeNull()
    expect(record?.impressions).toBe("100")
  })

  it("列数不符 → 行级 METRICS_CSV_COLUMN_COUNT 占位（不中断整批）", () => {
    const result = parseMetricsCsv(
      [HEADER, "t-bad,2026-09-15,100,50", "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50"].join("\n"),
    )
    expect(result.totalRows).toBe(2)
    expect(result.records).toHaveLength(1)
    expect(result.records[0]?.row).toBe(2)
    expect(result.rowErrors).toEqual([
      {
        row: 1,
        publishTaskId: null,
        metricDate: null,
        code: "METRICS_CSV_COLUMN_COUNT",
        message: expect.stringContaining("期望 11 列，实际 4 列"),
      },
    ])
  })

  it("全空行跳过（不计入 totalRows，不产生行级错误）", () => {
    const result = parseMetricsCsv(
      [HEADER, "", "   ,,,", "t-1,2026-09-15,12000,8400,0.52,0.31,410,960,18,6,860.50"].join("\n"),
    )
    expect(result.totalRows).toBe(1)
    expect(result.records[0]?.row).toBe(1)
    expect(result.rowErrors).toEqual([])
  })
})

describe("buildMetricsCsvTemplate · 列模板往返一致性", () => {
  it("表头与 METRICS_CSV_COLUMNS 一致，含 2 条示例行", () => {
    const csv = buildMetricsCsvTemplate()
    const lines = csv.split("\n")
    expect(lines[0]).toBe(HEADER)
    expect(lines).toHaveLength(3)
  })

  it("模板可被 parseMetricsCsv 无错往返解析", () => {
    const result = parseMetricsCsv(buildMetricsCsvTemplate())
    expect(result.rowErrors).toEqual([])
    expect(result.totalRows).toBe(2)
    expect(result.records[0]?.record.publishTaskId).toBe("cmexamplerun0001")
  })
})

describe("metricsCsvCellSchemas · 单元格校验基元", () => {
  it("nonNegativeInt：整数通过；负数/小数/非数字拒绝", () => {
    expect(metricsCsvCellSchemas.nonNegativeInt.safeParse("123").success).toBe(true)
    expect(metricsCsvCellSchemas.nonNegativeInt.safeParse("0").success).toBe(true)
    expect(metricsCsvCellSchemas.nonNegativeInt.safeParse("-1").success).toBe(false)
    expect(metricsCsvCellSchemas.nonNegativeInt.safeParse("1.5").success).toBe(false)
    expect(metricsCsvCellSchemas.nonNegativeInt.safeParse("abc").success).toBe(false)
  })

  it("ratio：[0,1] 通过；>1 与负数拒绝", () => {
    expect(metricsCsvCellSchemas.ratio.safeParse("0.52").success).toBe(true)
    expect(metricsCsvCellSchemas.ratio.safeParse("1").success).toBe(true)
    expect(metricsCsvCellSchemas.ratio.safeParse("1.5").success).toBe(false)
    expect(metricsCsvCellSchemas.ratio.safeParse("-0.1").success).toBe(false)
  })

  it("amount：最多两位小数；三位小数拒绝", () => {
    expect(metricsCsvCellSchemas.amount.safeParse("860.50").success).toBe(true)
    expect(metricsCsvCellSchemas.amount.safeParse("860").success).toBe(true)
    expect(metricsCsvCellSchemas.amount.safeParse("10.555").success).toBe(false)
  })

  it("metricDate：YYYY-MM-DD 且为日历有效日期；2026-02-30 拒绝（Date 解析 rollover 防御）", () => {
    expect(metricsCsvCellSchemas.metricDate.safeParse("2026-09-15").success).toBe(true)
    expect(metricsCsvCellSchemas.metricDate.safeParse("20260915").success).toBe(false)
    expect(metricsCsvCellSchemas.metricDate.safeParse("2026-02-30").success).toBe(false)
    expect(metricsCsvCellSchemas.metricDate.safeParse("2026-02-29").success).toBe(false)
    expect(metricsCsvCellSchemas.metricDate.safeParse("2024-02-29").success).toBe(true)
  })
})
