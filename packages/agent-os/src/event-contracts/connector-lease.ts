import { z } from "zod"
import {
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"

/** ConnectorLease 独立契约版本。 */
export const CONNECTOR_LEASE_VERSION = "1.0.0"

/** 租约状态。 */
export const LeaseStatusSchema = z.enum(["active", "expired", "revoked"])
export type LeaseStatus = z.infer<typeof LeaseStatusSchema>

/**
 * ConnectorLease —— 连接器使用租约（Hermes 授予 Runtime 在限定窗口内使用某连接器）。
 *
 * 用于约束连接器执行的时间窗口、作用域与风险上限，配合幂等键与审批流（AGENTS §3.4 / §6）。
 *
 * M11.1 发现#3 治理字段（v0.2 契约，与 capability_session_runtime_contract.md §3.3.3 对齐）：
 *   - traceId：端到端追踪 ID（路由层生成；贯穿 ConnectorLease → connector.execute → ActionReceipt → AuditLog）
 *   - approvalSnapshotId：高风险场景关联的 ApprovalCheckpoint.checkpointId
 *   - policySnapshotVersion：策略快照版本
 */
export const ConnectorLeaseSchema = z.object({
  /** 租约唯一 ID。 */
  leaseId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 租户 / 工作区 ID（租约是 Workspace 级授权，见 AGENTS §6.1 RBAC 与租户边界；不同于 CapabilityRegistration 的 Runtime 级作用域）。 */
  workspaceId: IdSchema,
  /** 被租用的连接器 ID。 */
  connectorId: IdSchema,
  /** 持有租约的运行时 ID。 */
  runtimeId: IdSchema,
  /** 授予时刻（ISO-8601）。 */
  grantedAt: TimestampSchema,
  /** 到期时刻（ISO-8601）。 */
  expiresAt: TimestampSchema,
  /** 允许的操作作用域（如 read / send / write）。 */
  scope: z.array(IdSchema).min(1),
  /** 租约允许的最高风险等级。 */
  maxRiskLevel: RiskLevelSchema,
  /** 租约状态。 */
  status: LeaseStatusSchema,
  /** 契约版本。 */
  version: VersionSchema,
  /** M11.1 发现#3：端到端追踪 ID（路由层生成；贯穿 ConnectorLease → connector.execute → ActionReceipt → AuditLog）。 */
  traceId: z.string().optional(),
  /** M11.1 发现#3：高风险场景关联的 ApprovalCheckpoint.checkpointId。 */
  approvalSnapshotId: z.string().nullable().optional(),
  /** M11.1 发现#3：策略快照版本。 */
  policySnapshotVersion: z.string().optional(),
})

export type ConnectorLease = z.infer<typeof ConnectorLeaseSchema>

// ─── ConnectorExecuteInput —— 路由层执行入参契约（M11.2 #1）─────────────────

/** 连接器 category 枚举（与 prisma.connector.category 对齐）。 */
export const ConnectorCategorySchema = z.enum([
  "http",
  "email",
  "im",
  "data",
  "api",
  "erp",
  "crm",
  "scraper",
  "code-executor",
  "storage",
  "other",
])
export type ConnectorCategory = z.infer<typeof ConnectorCategorySchema>

/**
 * HTTP 类别连接器的执行入参（category="http"）。
 *
 * —— 对应 http-connector.ts 中 `executeHttpConnector` 的 input 形状：
 *    { url: string; body?: Record<string, unknown> }
 * —— 路由层 / 业务调用方在传入前必须通过 schema 校验。
 */
export const HttpConnectorInputSchema = z.object({
  category: z.literal("http"),
  connectorId: IdSchema,
  url: z.string().url(),
  method: z
    .enum(["GET", "POST", "PUT", "PATCH", "DELETE"])
    .default("POST")
    .optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
})
export type HttpConnectorInput = z.infer<typeof HttpConnectorInputSchema>

/**
 * IM 类别连接器的执行入参（category="im"）—— 当前为最小占位契约。
 *
 * —— 真实业务字段（channel/to/subject/body）仍由 OpenClawGatewayInput 接口独立校验；
 *    此 schema 仅用于路由层 zod 校验，防止未识别 category 字段透传到下游。
 * —— TODO(M11+)：与 openclaw-gateway-connector.ts 内部 schema 统一。
 */
export const ImConnectorInputSchema = z.object({
  category: z.literal("im"),
  connectorId: IdSchema,
  channel: z.enum([
    "email",
    "whatsapp",
    "wechat",
    "dingtalk",
    "sms",
    "webhook",
  ]),
  to: z.string().min(1),
  subject: z.string().optional(),
  body: z.string().min(1),
  templateId: z.string().optional(),
  templateParams: z.record(z.string(), z.string()).optional(),
})
export type ImConnectorInput = z.infer<typeof ImConnectorInputSchema>

/**
 * GitHub Scraper 类别连接器的执行入参（category="scraper"）—— 当前为最小占位契约。
 *
 * —— 真实业务字段由 github-connector.ts 内部 schema 校验；
 *    此 schema 仅用于路由层 zod 校验。
 * —— TODO(M11+)：与 github-connector.ts 内部 schema 统一。
 */
export const ScraperConnectorInputSchema = z.object({
  category: z.literal("scraper"),
  connectorId: IdSchema,
  url: z.string().url(),
  selector: z.string().optional(),
  maxBytes: z.number().int().positive().max(10 * 1024 * 1024).optional(),
})
export type ScraperConnectorInput = z.infer<typeof ScraperConnectorInputSchema>

/**
 * 代码执行器类别连接器的执行入参（category="code-executor"）。
 *
 * —— apps/web 侧实现（code-executor-connector.ts）已于 2026-10-30 连接器清理中下线
 *    （无执行路由 + spawnSync 最高风险面，见 docs/upstream-decisions.md #027）；
 *    契约保留作为 category 轴的兼容值，未来若引入沙箱化执行器可复用本 schema。
 * —— 风险等级默认 L0（代码执行器为高危，必须 L0 + 审批；详见 M11.2 #4）。
 */
export const CodeExecutorInputSchema = z.object({
  category: z.literal("code-executor"),
  connectorId: IdSchema,
  language: z.enum(["python", "node", "bash"]),
  code: z.string().min(1).max(50_000),
  timeoutMs: z.number().int().positive().max(60_000).optional(),
  workingDir: z.string().optional(),
})
export type CodeExecutorInput = z.infer<typeof CodeExecutorInputSchema>

/**
 * 连接器执行入参 —— discriminated union，按 category 分支。
 *
 * 设计要点（CLAUDE.md §2.2 Contract-First）：
 * - 路由层 /api/connectors/[id]/execute 在解构 body 前必须用此 schema parse。
 * - 内部 connector 实现可继续使用各自独立 schema 校验（保留渐进迁移空间）。
 * - category 字段必须存在且匹配已知分支；非法 category 一律 400 拒绝。
 *
 * 最小集（不强制 email-connector/github-connector 同步改造）：
 * - http —— executeHttpConnector
 * - im —— IM 连接器（如 email-connector，经各渠道自研实现）
 * - scraper —— fetchExternalUrl 系列
 * - code-executor —— CodeExecutorConnector
 *
 * 未覆盖的 category（email/scrape-full/github 等）维持 fallback：
 * 命中未知 category 时使用 GenericConnectorInputSchema 允许任意 Record<string, unknown>
 * 透传，以保留兼容旧路由调用方。
 */
export const ConnectorExecuteInputSchema = z.discriminatedUnion("category", [
  HttpConnectorInputSchema,
  ImConnectorInputSchema,
  ScraperConnectorInputSchema,
  CodeExecutorInputSchema,
])
export type ConnectorExecuteInput = z.infer<typeof ConnectorExecuteInputSchema>

/**
 * Generic Connector Input —— 兜底契约，用于尚未升级到 discriminatedUnion 的老 category。
 *
 * —— 允许任意额外键（保持 PayloadSchema 的宽容性）。
 * —— 路由层在未识别 category 时使用此 schema 校验后再透传到对应 connector 的内部校验。
 */
export const GenericConnectorInputSchema = z
  .object({
    category: z.string().optional(),
    connectorId: IdSchema.optional(),
  })
  .catchall(z.unknown())
export type GenericConnectorInput = z.infer<typeof GenericConnectorInputSchema>
