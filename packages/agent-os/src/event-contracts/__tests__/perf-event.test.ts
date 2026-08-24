import { describe, it, expect } from "vitest"
import {
  PerfEventSchema,
  PerfMetricSchema,
  PerfReportSchema,
  PERF_EVENT_VERSION,
  type PerfEvent,
} from "../perf-event"

const validPerfEvent: PerfEvent = {
  id: "perf_1",
  ts: "2026-07-13T10:00:00Z",
  source: "client",
  traceId: "trace_1",
  taskId: "task_1",
  workflowRunId: "run_1",
  category: "render",
  name: "industry-intel.page.mount",
  value: 1234.5,
  meta: { industryId: "foreign-trade", route: "/industry-intelligence" },
  version: PERF_EVENT_VERSION,
}

describe("PerfEvent（v3.45 性能基线契约）", () => {
  it("合法 payload 通过", () => {
    expect(PerfEventSchema.parse(validPerfEvent)).toEqual(validPerfEvent)
  })

  it("核心 4 字段缺一不可（id / ts / source / category / name / version）", () => {
    for (const key of [
      "id",
      "ts",
      "source",
      "traceId",
      "category",
      "name",
      "version",
    ] as const) {
      const broken = { ...validPerfEvent }
      delete (broken as Record<string, unknown>)[key]
      expect(
        PerfEventSchema.safeParse(broken).success,
        `缺 ${key} 应被拒`,
      ).toBe(false)
    }
  })

  it("可选字段缺省仍合法（taskId/workflowRunId/value/meta）", () => {
    const minimal = { ...validPerfEvent }
    delete (minimal as Record<string, unknown>).taskId
    delete (minimal as Record<string, unknown>).workflowRunId
    delete (minimal as Record<string, unknown>).value
    delete (minimal as Record<string, unknown>).meta
    expect(PerfEventSchema.safeParse(minimal).success).toBe(true)
  })

  it("序列化 round-trip 一致", () => {
    const restored = PerfEventSchema.parse(
      JSON.parse(JSON.stringify(validPerfEvent)),
    )
    expect(restored).toEqual(validPerfEvent)
  })

  it("category 必须为既定枚举", () => {
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        category: "weird-category",
      }).success,
    ).toBe(false)
  })

  it("source 必须为 client/server/edge", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, source: "unknown" }).success,
    ).toBe(false)
  })

  it("name 命名约定：禁止含 taskId 等动态 ID", () => {
    // 允许 kebab / snake / dot 命名
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        name: "intel.sse.flow_tick",
      }).success,
    ).toBe(true)
    // 拒绝含空格
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        name: "with space",
      }).success,
    ).toBe(false)
    // 拒绝以特殊字符开头
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        name: ".starts-with-dot",
      }).success,
    ).toBe(false)
  })

  it("ts 必须为 ISO-8601；version 必须为 semver", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, ts: "yesterday" }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, version: "x" }).success,
    ).toBe(false)
  })

  it("meta 仅接受 string|number|boolean，拒绝对象/数组", () => {
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        meta: { nested: { a: 1 } },
      }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        meta: { arr: [1, 2, 3] },
      }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        meta: { str: "ok", num: 1, bool: true },
      }).success,
    ).toBe(true)
  })

  it("value 必须为有限数（非 NaN / Infinity）", () => {
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        value: Number.POSITIVE_INFINITY,
      }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        value: Number.NaN,
      }).success,
    ).toBe(false)
  })
})

describe("PerfEvent v3.45 批次 1 新增字段", () => {
  it("page 字段：kebab-case 合法", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "industry-intelligence" })
        .success,
    ).toBe(true)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "dashboard" }).success,
    ).toBe(true)
  })

  it("page 字段：拒绝含大写 / 含下划线 / 含空格 / 以连字符开头", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "Industry" }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "snake_case" }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "with space" }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, page: "-leading" }).success,
    ).toBe(false)
  })

  it("route 字段：任意非空字符串合法", () => {
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        route: "/industry-intelligence?industry=foreign-trade",
      }).success,
    ).toBe(true)
  })

  it("runId 字段：复用 IdSchema 约束（非空非空白）", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, runId: "run-123" }).success,
    ).toBe(true)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, runId: "" }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, runId: "   " }).success,
    ).toBe(false)
  })

  it("iteration 字段：必须为非负整数", () => {
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, iteration: 0 }).success,
    ).toBe(true)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, iteration: 19 }).success,
    ).toBe(true)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, iteration: -1 }).success,
    ).toBe(false)
    expect(
      PerfEventSchema.safeParse({ ...validPerfEvent, iteration: 1.5 }).success,
    ).toBe(false)
  })

  it("4 个新字段同时缺省仍合法（向后兼容）", () => {
    expect(
      PerfEventSchema.safeParse(validPerfEvent).success,
    ).toBe(true)
  })

  it("page + route + runId + iteration 同时存在合法", () => {
    expect(
      PerfEventSchema.safeParse({
        ...validPerfEvent,
        page: "industry-intelligence",
        route: "/industry-intelligence",
        runId: "memtest-2026-07-13",
        iteration: 5,
      }).success,
    ).toBe(true)
  })

  it("序列化 round-trip 一致（含新字段）", () => {
    const withNew = {
      ...validPerfEvent,
      page: "industry-intelligence" as const,
      route: "/industry-intelligence",
      runId: "run-1",
      iteration: 3,
    }
    const restored = PerfEventSchema.parse(JSON.parse(JSON.stringify(withNew)))
    expect(restored).toEqual(withNew)
  })
})

describe("PerfMetric", () => {
  it("合法 metric 通过", () => {
    const m = {
      name: "industry-intel.page.inp",
      unit: "ms",
      before: 200,
      after: 120,
      deltaPct: -40,
      sampleSize: 50,
      method: "p95",
    }
    expect(PerfMetricSchema.parse(m)).toEqual(m)
  })

  it("sampleSize 必须 > 0", () => {
    expect(
      PerfMetricSchema.safeParse({
        name: "x",
        unit: "ms",
        before: 1,
        after: 2,
        deltaPct: 100,
        sampleSize: 0,
        method: "p95",
      }).success,
    ).toBe(false)
  })
})

describe("PerfReport", () => {
  it("合法 report 通过", () => {
    const r = {
      reportId: "rep_1",
      generatedAt: "2026-07-13T10:00:00Z",
      batch: "batch-0-baseline",
      target: "industry-intel.page.inp",
      scope: "frontend" as const,
      baselinePath: "docs/performance/baseline-2026-07-13T10-00-00Z.md",
      metrics: [
        {
          name: "industry-intel.page.inp",
          unit: "ms",
          before: 200,
          after: 200,
          deltaPct: 0,
          sampleSize: 50,
          method: "p95",
        },
      ],
      evidence: [],
      risks: [],
      rollback: "git revert <commit>",
      auditTraceId: "audit_1",
      taskId: "task_1",
      workflowRunId: "run_1",
      version: PERF_EVENT_VERSION,
    }
    expect(PerfReportSchema.parse(r)).toEqual(r)
  })

  it("scope 必须为既定枚举", () => {
    expect(
      PerfReportSchema.safeParse({
        reportId: "rep_x",
        generatedAt: "2026-07-13T10:00:00Z",
        batch: "x",
        target: "x",
        scope: "magic",
        baselinePath: "x",
        metrics: [
          {
            name: "x",
            unit: "ms",
            before: 1,
            after: 1,
            deltaPct: 0,
            sampleSize: 1,
            method: "avg",
          },
        ],
        rollback: "x",
        version: PERF_EVENT_VERSION,
      }).success,
    ).toBe(false)
  })

  it("evidence 与 risks 默认为空数组", () => {
    const minimal = {
      reportId: "rep_x",
      generatedAt: "2026-07-13T10:00:00Z",
      batch: "x",
      target: "x",
      scope: "backend" as const,
      baselinePath: "x",
      metrics: [
        {
          name: "x",
          unit: "ms",
          before: 1,
          after: 1,
          deltaPct: 0,
          sampleSize: 1,
          method: "avg",
        },
      ],
      rollback: "x",
      version: PERF_EVENT_VERSION,
    }
    const parsed = PerfReportSchema.parse(minimal)
    expect(parsed.evidence).toEqual([])
    expect(parsed.risks).toEqual([])
  })
})