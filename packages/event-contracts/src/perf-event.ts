import { z } from "zod"
import {
  IdSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"

/**
 * PerfEvent 独立契约版本。
 *
 * 版本策略：
 * - v1.0.0 起，每次新增字段只做向后兼容追加（.optional()）。
 * - 字段重命名/类型变更必须递增 MAJOR，并保留旧字段 1 个版本周期。
 * - 受 CLAUDE.md §7.2「必须版本化的对象」约束。
 */
export const PERF_EVENT_VERSION = "1.0.0"

/**
 * 性能事件来源 —— 用于区分埋点是在哪一侧发出。
 *
 * - "client"：浏览器端（Web Vitals、组件 mount、点击 INP）
 * - "server"：Node.js 端（API 路由、SSR、Hermes/OpenClaw handler）
 * - "edge"：边缘 / 中间层（CDN、反向代理、SSE 桥接器）
 *
 * 不引入 "sandbox" 是因为沙盒事件经 server 转发后再纳入统计；
 * 调用方可通过 meta.origin 做进一步细分。
 */
export const PerfSourceSchema = z.enum(["client", "server", "edge"])
export type PerfSource = z.infer<typeof PerfSourceSchema>

/**
 * 性能事件类别 —— 用于按 L0/L1/L2/L3 分层快速检索（CLAUDE.md §11.1）。
 *
 * - render：React 渲染、commit、hydrate、组件 mount/unmount
 * - nav：路由切换、首屏 LCP / TTFB
 * - api：HTTP API 耗时、错误率、并发
 * - sse：SSE 连接、心跳、消息频率、渲染限流触发次数
 * - webgl：Three.js 场景、FPS、texture/geometry/material 资源
 * - worker：Web Worker、node:worker_threads 的创建/销毁
 * - db：Prisma 查询、EXPLAIN、慢查询、连接池
 * - cache：缓存命中/失效/淘汰（详见 §16.3 缓存契约）
 * - gc：手动 / V8 GC pause、heap 采样
 * - lifecycle：mount/unmount、订阅创建/销毁、计时器对称性
 */
export const PerfCategorySchema = z.enum([
  "render",
  "nav",
  "api",
  "sse",
  "webgl",
  "worker",
  "db",
  "cache",
  "gc",
  "lifecycle",
])
export type PerfCategory = z.infer<typeof PerfCategorySchema>

/**
 * PerfEvent —— 性能埋点统一契约。
 *
 * 设计原则：
 * 1. **不破坏既有 schema**：仅追加字段，所有字段均为可选（除 4 个核心标识）。
 * 2. **可作为 ExecutionEvent 的子通道使用**：通过 traceId / taskId / workflowRunId
 *    与 ExecutionEvent 对齐，便于在同一审计链路上串联。
 * 3. **不上送敏感数据**：meta 字段约束为纯 string|number|boolean，禁止对象/数组引用。
 * 4. **必须可序列化**：所有字段可 JSON.stringify 后再 parse 复原。
 *
 * 不替代 ExecutionEvent：
 * - PerfEvent 是只读遥测，**不**触发审批 / 回执 / 提案。
 * - 需要治理动作时，必须落 ExecutionEvent + AuditLog。
 */
export const PerfEventSchema = z.object({
  /** 事件唯一 ID（cuid/uuid，由调用方生成）。 */
  id: IdSchema,
  /** 事件发生时刻（ISO-8601，必须与 sender 时钟对齐）。 */
  ts: TimestampSchema,
  /** 来源侧。 */
  source: PerfSourceSchema,
  /** 追踪 ID（与 ExecutionEvent / AuditLog 对齐，可关联业务执行链）。 */
  traceId: IdSchema,
  /** 关联任务 ID（可选，Hermes TaskEnvelope 对齐）。 */
  taskId: IdSchema.optional(),
  /** 关联工作流运行 ID（可选）。 */
  workflowRunId: IdSchema.optional(),
  /** 类别（按 L0-L3 分层检索）。 */
  category: PerfCategorySchema,
  /**
   * 事件名称 —— 命名约定 `<scope>.<entity>.<action>`：
   * - `industry-intel.page.mount`
   * - `intel.sse.flow_tick`
   * - `api.v1.stream.industry-intel.request`
   * - `cache.industry-manifest.hit`
   *
   * 禁止将 taskId 等动态 ID 嵌入 name（用 meta.taskId 携带）。
   */
  name: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, "name 必须为 kebab/snake/dot 命名"),
  /**
   * 主数值（毫秒 / 字节 / 计数 / FPS）。
   * 单位由 meta.unit 或调用方约定。
   */
  value: z.number().finite().optional(),
  /**
   * 元数据 —— 严格 string|number|boolean，禁止对象/数组。
   * 防止循环引用与不可序列化值进入埋点。
   */
  meta: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  /** 契约版本（CLAUDE.md §7.2）。 */
  version: VersionSchema,
  // ─── v3.45 批次 1 子步骤 1 新增（仅追加，不破坏兼容）───────────────
  /**
   * 业务页面名（用于聚合 per-page 性能指标）。
   * 命名约定：小写 + 连字符，如 "industry-intelligence" / "dashboard" / "foreign-trade"。
   * 与 `route` 的区别：`page` 是逻辑页面，`route` 是 URL 路径（含 query）。
   */
  page: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "page 必须为 kebab-case")
    .optional(),
  /**
   * URL 路径（含 query），如 "/industry-intelligence?industry=foreign-trade"。
   * 与 `page` 必须同时存在或同时缺省（schema 弱约束，靠调用方保证）。
   */
  route: z.string().optional(),
  /**
   * 单次测量的运行标识（批次 1+ memtest/INP 测试用）。
   * 通常为 cuid 或 `${batch}-${timestamp}`。
   */
  runId: IdSchema.optional(),
  /**
   * memtest 迭代序号（mount/unmount 第几次），用于聚合 + 异常点定位。
   */
  iteration: z.number().int().nonnegative().optional(),
})
export type PerfEvent = z.infer<typeof PerfEventSchema>

/**
 * PerfMetric —— 单个性能指标的一条样本。
 *
 * 用于 PerformanceReport 中聚合后的指标条目，含 before/after/delta 三元组。
 *
 * 注意：此 schema 是"测量后"的对象，不是埋点 schema。
 * 实时埋点请使用 PerfEvent。
 */
export const PerfMetricSchema = z.object({
  /** 指标名（与 PerfEvent.name 命名约定一致）。 */
  name: z.string().min(1),
  /** 单位字符串（"ms" | "bytes" | "count" | "fps" | "ratio"）。 */
  unit: z.string().min(1),
  /** 优化前数值。 */
  before: z.number().finite(),
  /** 优化后数值。 */
  after: z.number().finite(),
  /** 变化百分比（after-before）/before * 100；保留 2 位精度。 */
  deltaPct: z.number().finite(),
  /** 样本量（必须 >= 1，否则拒绝）。 */
  sampleSize: z.number().int().positive(),
  /** 采样方法说明（p50/p95/p99/avg/median）。 */
  method: z.string().min(1),
})
export type PerfMetric = z.infer<typeof PerfMetricSchema>

/**
 * PerfReport —— 一次优化批次产出的性能报告。
 *
 * 由批次 1-6 完成后输出，写入 `docs/performance/perf-report-<ts>.md` 与
 * 等价 JSON 文件。**不可变**（append-only），修改只能通过新版本号。
 *
 * 与 ExecutionSummary 的区别：
 * - ExecutionSummary 描述"业务执行结果"（成功/失败/部分成功）。
 * - PerfReport 描述"性能优化结果"（指标变化、证据、风险、回滚）。
 */
export const PerfReportSchema = z.object({
  /** 报告 ID（cuid/uuid）。 */
  reportId: IdSchema,
  /** 报告生成时刻。 */
  generatedAt: TimestampSchema,
  /** 批次标识（如 "batch-0-baseline" / "batch-1-rerender"）。 */
  batch: z.string().min(1),
  /** 目标（如 "industry-intel.page.inp" / "api.v1.stream.p95"）。 */
  target: z.string().min(1),
  /** 范围（前端 / 后端 / 数据库 / 内存 / Bundle / 跨层）。 */
  scope: z.enum([
    "frontend",
    "backend",
    "database",
    "memory",
    "bundle",
    "cross-cutting",
  ]),
  /** 基线文件路径（相对于仓库根）。 */
  baselinePath: z.string().min(1),
  /** 指标对比列表（每项必含样本量与方法说明）。 */
  metrics: z.array(PerfMetricSchema).min(1),
  /** 证据列表（文件路径 + 行号 + 描述）。 */
  evidence: z
    .array(
      z.object({
        file: z.string().min(1),
        line: z.number().int().positive(),
        description: z.string().min(1),
      }),
    )
    .default([]),
  /** 残留风险列表（人类可读）。 */
  risks: z.array(z.string()).default([]),
  /** 回滚步骤（人类可读，命令级）。 */
  rollback: z.string().min(1),
  /** 关联审计追踪 ID（写入 AuditLog 的 audit_trace_id）。 */
  auditTraceId: IdSchema.optional(),
  /** 关联 TaskEnvelope ID（可选，与 Hermes 对齐）。 */
  taskId: IdSchema.optional(),
  /** 关联 WorkflowRun ID（可选）。 */
  workflowRunId: IdSchema.optional(),
  /** 契约版本。 */
  version: VersionSchema,
})
export type PerfReport = z.infer<typeof PerfReportSchema>