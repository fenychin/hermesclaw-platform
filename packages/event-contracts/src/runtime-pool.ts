import { z } from "zod"
import { IdSchema, TimestampSchema, VersionSchema } from "./shared"

/**
 * Runtime Pool 契约统一版本。
 *
 * 与 CONTRACT_VERSION 解耦，Runtime Pool 内部 6 个 schema 的 version 字段均使用此值，
 * 便于后续整体升级契约时统一 bump。
 */
export const RUNTIME_POOL_CONTRACT_VERSION = "1.0.0"

/** RuntimeLeaseRequest 独立契约版本。 */
export const RUNTIME_LEASE_REQUEST_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** 租约模式。MVP 阶段校验层面允许三值，但业务限制由 Runtime Pool 实现层控制。 */
export const LeaseModeSchema = z.enum(["exclusive", "sticky", "ephemeral"])
export type LeaseMode = z.infer<typeof LeaseModeSchema>

/**
 * RuntimeLeaseRequest —— 向 Runtime Pool 申请运行实例租约。
 *
 * Hermes 控制内核在派发任务前，根据 capabilityKey 与策略快照请求租约，
 * Runtime Pool 负责多租户隔离、资源配额与实例调度，禁止在主 Web 进程内
 * 直接 spawn Hermes 子进程（AGENTS §3.6）。
 */
export const RuntimeLeaseRequestSchema = z.object({
  /** 租户 / 工作区 ID。 */
  workspaceId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 所需能力键（对应 CapabilityRegistration）。 */
  capabilityKey: IdSchema,
  /** 所需 Runtime provider 版本（可选）。 */
  requiredVersion: VersionSchema.optional(),
  /** 租约模式：独占 / 粘性长驻 / 短租。 */
  leaseMode: LeaseModeSchema,
  /** 资源画像。 */
  resourceProfile: z.object({
    /** CPU 核心数（可为小数，必须为正）。 */
    cpu: z.number().positive(),
    /** 内存配额（MB，必须为正整数）。 */
    memoryMb: z.number().int().positive(),
    /** 超时秒数（必须为正整数）。 */
    timeoutSec: z.number().int().positive(),
    /** 该实例最大并发会话数（必须为正整数）。 */
    maxSessions: z.number().int().positive(),
  }),
  /** 审批检查点快照 ID（可选，高危动作需审批）。 */
  approvalSnapshotId: IdSchema.optional(),
  /** 策略快照版本（治理留痕）。 */
  policySnapshotVersion: VersionSchema,
  /** 端到端追踪 ID。 */
  traceId: IdSchema,
  /** 契约版本。 */
  version: VersionSchema,
})

export type RuntimeLeaseRequest = z.infer<typeof RuntimeLeaseRequestSchema>

/** RuntimeLease 独立契约版本。 */
export const RUNTIME_LEASE_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** 租约状态。 */
export const RuntimeLeaseStatusSchema = z.enum([
  "granted",
  "queued",
  "rejected",
  "expired",
  "pending_approval",
])
export type RuntimeLeaseStatus = z.infer<typeof RuntimeLeaseStatusSchema>

/**
 * RuntimeLease —— Runtime Pool 对租约申请的响应。
 */
export const RuntimeLeaseSchema = z.object({
  /** 租约唯一 ID。 */
  leaseId: IdSchema,
  /** 分配的运行时实例 ID。 */
  runtimeId: IdSchema,
  /** 租户 / 工作区 ID。 */
  workspaceId: IdSchema,
  /** 租约模式。 */
  leaseMode: LeaseModeSchema,
  /** 授予时刻（ISO-8601）。 */
  grantedAt: TimestampSchema,
  /** 到期时刻（ISO-8601）。 */
  expiresAt: TimestampSchema,
  /** 实际提供 runtime 版本。 */
  providerVersion: VersionSchema,
  /** 租约状态。 */
  status: RuntimeLeaseStatusSchema,
  /** 拒绝 / 排队原因（可选）。 */
  reason: z.string().optional(),
  /** 契约版本。 */
  version: VersionSchema,
}).refine(
  (data) => new Date(data.expiresAt).getTime() > new Date(data.grantedAt).getTime(),
  {
    message: "expiresAt 必须晚于 grantedAt",
    path: ["expiresAt"],
  },
)

export type RuntimeLease = z.infer<typeof RuntimeLeaseSchema>

/** RuntimeInvokeRequest 独立契约版本。 */
export const RUNTIME_INVOKE_REQUEST_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** Session 动作类型。 */
export const SessionActionSchema = z.enum([
  "open",
  "resume",
  "invoke",
  "flush",
  "close",
])
export type SessionAction = z.infer<typeof SessionActionSchema>

/**
 * RuntimeInvokeRequest —— 通过已授予租约调用 Runtime 会话。
 *
 * Hermes 控制内核持有租约后，向 OpenClaw / Hermes Runtime 发送会话动作，
 * 执行层不反向主导任务定义与策略（AGENTS §3.6 冻结原则）。
 */
export const RuntimeInvokeRequestSchema = z.object({
  /** 租约 ID。 */
  leaseId: IdSchema,
  /** 会话动作类型。 */
  sessionAction: SessionActionSchema,
  /** 会话 ID（open 动作时可选，其他动作必填由业务层控制）。 */
  sessionId: IdSchema.optional(),
  /** 动作负载（任意 JSON）。 */
  payload: z.unknown(),
  /** 幂等键。 */
  idempotencyKey: IdSchema,
  /** 回调目标（可选）。 */
  callbackTarget: z.string().optional(),
  /** 调用超时毫秒数（必须为正数，且不超过 300000ms）。 */
  deadlineMs: z.number().int().positive().max(300000),
  /** 契约版本。 */
  version: VersionSchema,
})

export type RuntimeInvokeRequest = z.infer<typeof RuntimeInvokeRequestSchema>

/** RuntimeInvokeResult 独立契约版本。 */
export const RUNTIME_INVOKE_RESULT_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** 调用结果状态。 */
export const RuntimeInvokeStatusSchema = z.enum([
  "accepted",
  "streaming",
  "completed",
  "failed",
])
export type RuntimeInvokeStatus = z.infer<typeof RuntimeInvokeStatusSchema>

/**
 * RuntimeInvokeResult —— Runtime 对会话调用的响应。
 */
export const RuntimeInvokeResultSchema = z.object({
  /** 运行时实例 ID。 */
  runtimeId: IdSchema,
  /** 会话 ID。 */
  sessionId: IdSchema,
  /** 调用结果状态。 */
  status: RuntimeInvokeStatusSchema,
  /** 执行摘要引用（可选）。 */
  summaryRef: z.string().optional(),
  /** 事件流引用（可选）。 */
  eventStreamRef: z.string().optional(),
  /** 错误码（失败时）。 */
  errorCode: z.string().optional(),
  /** 错误信息（失败时）。 */
  errorMessage: z.string().optional(),
  /** 契约版本。 */
  version: VersionSchema,
})

export type RuntimeInvokeResult = z.infer<typeof RuntimeInvokeResultSchema>

/** RuntimeHeartbeatEvent 独立契约版本。 */
export const RUNTIME_HEARTBEAT_EVENT_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** Runtime 健康状态。 */
export const RuntimeHealthStatusSchema = z.enum([
  "healthy",
  "degraded",
  "blocked",
  "draining",
  "dead",
])
export type RuntimeHealthStatus = z.infer<typeof RuntimeHealthStatusSchema>

/**
 * RuntimeHeartbeatEvent —— Runtime 实例周期性心跳。
 */
export const RuntimeHeartbeatEventSchema = z.object({
  /** 运行时实例 ID。 */
  runtimeId: IdSchema,
  /** 租户 / 工作区 ID。 */
  workspaceId: IdSchema,
  /** 健康状态。 */
  status: RuntimeHealthStatusSchema,
  /** CPU 使用率（0–100）。 */
  cpuPct: z.number().min(0).max(100),
  /** 内存使用（MB）。 */
  memoryMb: z.number().int().nonnegative(),
  /** 队列深度。 */
  queueDepth: z.number().int().nonnegative(),
  /** 当前活跃会话数。 */
  activeSessionCount: z.number().int().nonnegative(),
  /** 最近一次进心跳时间（ISO-8601）。 */
  lastProgressAt: TimestampSchema,
  /** 是否存在未关闭事件。 */
  incidentOpen: z.boolean(),
  /** 契约版本。 */
  version: VersionSchema,
})

export type RuntimeHeartbeatEvent = z.infer<typeof RuntimeHeartbeatEventSchema>

/** RuntimeIncident 独立契约版本。 */
export const RUNTIME_INCIDENT_VERSION = RUNTIME_POOL_CONTRACT_VERSION

/** 事件严重等级。 */
export const RuntimeIncidentSeveritySchema = z.enum([
  "low",
  "medium",
  "high",
  "critical",
])
export type RuntimeIncidentSeverity = z.infer<
  typeof RuntimeIncidentSeveritySchema
>

/** 事件分类（M9 扩展）。 */
export const RuntimeIncidentTypeSchema = z.enum([
  "heartbeat_timeout",
  "process_crash",
  "health_check_failed",
  "fallback_failed",
  "resource_boundary",
  "manual",
])
export type RuntimeIncidentType = z.infer<typeof RuntimeIncidentTypeSchema>

/** Incident 状态（M9 扩展）。 */
export const RuntimeIncidentStatusSchema = z.enum([
  "open",
  "auto_resolved",
  "escalated",
  "resolved",
  "false_positive",
])
export type RuntimeIncidentStatus = z.infer<typeof RuntimeIncidentStatusSchema>

/**
 * RuntimeIncident —— Runtime 实例异常事件。
 *
 * M9 扩展：在原始契约基础上新增 type/status/alarm/fallback/关联上下文等字段，
 * 用于支持 incident 持久化、报警触发、fallback 切换记录与解决追踪。
 */
export const RuntimeIncidentSchema = z.object({
  /** 事件唯一 ID。 */
  incidentId: IdSchema,
  /** 关联运行时实例 ID。 */
  runtimeId: IdSchema,
  /** 关联 workspaceId。 */
  workspaceId: IdSchema,
  /** 事件分类。 */
  type: RuntimeIncidentTypeSchema,
  /** 严重等级。 */
  severity: RuntimeIncidentSeveritySchema,
  /** 事件原因（业务语言）。 */
  reason: z.string().min(1),
  /** 事件状态。 */
  status: RuntimeIncidentStatusSchema.default("open"),
  /** 报警通道：email | sms | webhook | none。 */
  alarmChannel: z.string().optional(),
  /** 报警发送时间。 */
  alarmSentAt: TimestampSchema.optional(),
  /** Fallback 切换策略：same_provider_retry | switch_provider | escalate。 */
  fallbackStrategy: z.string().optional(),
  /** 切换到的 provider ID。 */
  fallbackProviderId: IdSchema.optional(),
  /** 切换结果快照。 */
  switchResult: z.record(z.string(), z.unknown()).optional(),
  /** 关联租约 ID。 */
  relatedLeaseId: IdSchema.optional(),
  /** 关联审批检查点 ID（resource_boundary 场景）。 */
  relatedCheckpointId: IdSchema.optional(),
  /** 解决人（system | user | runtime）。 */
  resolvedBy: z.string().optional(),
  /** 解决方案描述。 */
  resolution: z.string().optional(),
  /** 解决时间。 */
  resolvedAt: TimestampSchema.optional(),
  /** 开启时刻（ISO-8601）。 */
  openedAt: TimestampSchema,
  /** 契约版本。 */
  version: VersionSchema,
}).refine(
  (data) => {
    if (!data.resolvedAt) return true
    return new Date(data.resolvedAt).getTime() > new Date(data.openedAt).getTime()
  },
  {
    message: "resolvedAt 必须晚于 openedAt",
    path: ["resolvedAt"],
  },
)

export type RuntimeIncident = z.infer<typeof RuntimeIncidentSchema>
