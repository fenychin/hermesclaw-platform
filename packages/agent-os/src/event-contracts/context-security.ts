/**
 * Context Security Boundary 契约（P0 上下文安全边界 · 第二批架构修复）
 *
 * 定义 Hermes Context Broker 的输入/输出契约，彻底禁止 LLM 直接读取项目空间原文
 * 和系统内部配置。所有进入 LLM 的上下文必须经 ContextRequest → 策略评估 →
 * 数据分级 → 授权判定 → 受控检索 → 脱敏 → ContextCapsule 链路。
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 *
 * 契约版本：1.1.0（新增 REDACTION_RESIDUAL_BLOCKED 拒绝原因码，用户方案 §1）
 *
 * 参考：
 *   - 用户规范 §C 输入契约（ContextRequest）
 *   - 用户规范 §D 输出契约（ContextCapsule / OutputDecision）
 *   - 用户规范 §E 审计日志记录点（9 类事件）
 *   - 用户规范 §G 失败后的回滚/降级路径（Fail Closed）
 */
import { z } from "zod"
import { IdSchema, TimestampSchema, VersionSchema } from "./shared"

// ============================================================
// 契约版本
// ============================================================

/** Context Security 契约独立版本，独立于 CONTRACT_VERSION。
 *
 * 1.2.0 — ContextRequest 新增可选字段 userQuery（P1 文件相关性排序，2026-08-21）：
 *         用户当前查询原文，仅供检索器内部做相关性排序，不改变 dataSelectors
 *         的固定常量路由，不进入 RestrictedBlocklist 检查路径。向后兼容（optional）。
 * 1.1.0 — 新增 REDACTION_RESIDUAL_BLOCKED 拒绝原因码（用户方案 §1 Fail Closed）
 * 1.0.0 — 初始版本（第二批架构修复落地）
 */
export const CONTEXT_SECURITY_VERSION = "1.2.0"

// ============================================================
// 数据分级（用户规范 §G 数据分级）
// ============================================================

/**
 * 数据分级枚举。
 *
 * - PUBLIC：已公开产品资料、公共文档 — 可进入 LLM 上下文，基础审计
 * - INTERNAL：项目说明、非公开流程 — 可经权限和最小化处理后进入，脱敏+短时 capsule+审计
 * - CONFIDENTIAL：客户方案、代码片段、业务数据 — 原则上不可；例外需审批与受控模型端点
 * - RESTRICTED：密钥、token、密码、内部配置、策略、网络拓扑、身份数据 — 永不可
 *
 * 注意：RESTRICTED 不出现在 classificationCeiling 中，因为系统配置整体归为 RESTRICTED，
 * 永不可进入模型上下文，不存在"经授权后可进入"的路径。
 */
export const DataClassificationSchema = z.enum([
  "PUBLIC",
  "INTERNAL",
  "CONFIDENTIAL",
  "RESTRICTED",
])
export type DataClassification = z.infer<typeof DataClassificationSchema>

/**
 * ContextRequest.classificationCeiling 允许的上限分级。
 *
 * RESTRICTED 被排除 — 系统配置、密钥、凭据等永不可进入 LLM 上下文，
 * 不设置普通审批放行路径（用户规范 §F 人工审批点第 3 条）。
 */
export const ClassificationCeilingSchema = z.enum([
  "PUBLIC",
  "INTERNAL",
  "CONFIDENTIAL",
])
export type ClassificationCeiling = z.infer<typeof ClassificationCeilingSchema>

// ============================================================
// ContextRequest（用户规范 §C 输入契约）
// ============================================================

/** 请求目的 — 决定检索范围与脱敏强度 */
export const ContextPurposeSchema = z.enum([
  "reasoning",
  "retrieval",
  "execution_planning",
  "evaluation",
])
export type ContextPurpose = z.infer<typeof ContextPurposeSchema>

/** 请求能力 — 决定可执行的检索/连接器动作类型 */
export const RequestedCapabilitySchema = z.enum([
  "project_search",
  "project_summary",
  "connector_execute",
])
export type RequestedCapability = z.infer<typeof RequestedCapabilitySchema>

/** 数据选择器 — 结构化资源引用，禁止自由文本路径 */
export const DataSelectorSchema = z.object({
  /** 资源类型（不允许 "system_config" / "governance_file" 等 RESTRICTED 类） */
  resourceType: z.enum(["document", "knowledge_item", "record"]),
  /** 资源 ID（allowlist 引用，不允许路径遍历） */
  resourceId: IdSchema.optional(),
  /** 检索查询（结构化，不允许 SQL / shell 命令） */
  query: z.string().max(500).optional(),
})
export type DataSelector = z.infer<typeof DataSelectorSchema>

/** 请求者身份 */
export const ContextActorSchema = z.object({
  type: z.enum(["user", "agent", "system"]),
  id: IdSchema,
  roles: z.array(z.string()).min(1),
})
export type ContextActor = z.infer<typeof ContextActorSchema>

/**
 * ContextRequest —— LLM 上下文请求的唯一合法入口。
 *
 * 强制拒绝字段（用户规范 §C）：systemPrompt / internalConfig / env / secret /
 * connectorCredential / workspaceContext / includeAllFiles / debugContext /
 * fullWorkspaceDump —— 这些字段不属于本 schema，任何包含它们的请求直接拒绝。
 *
 * 强制拒绝路径：绝对路径 / 仓库根遍历 / AGENTS.md / CLAUDE.md / glob —— 由
 * RestrictedBlocklist.isForbiddenPath() 在验证层拦截。
 *
 * 强制必填字段：requestId / taskId / workflowRunId / tenantId / projectId /
 * actor / purpose / requestedCapabilities / classificationCeiling /
 * dataSelectors / traceId —— 缺少任一即拒绝（Fail Closed）。
 */
export const ContextRequestSchema = z.object({
  requestId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  projectId: IdSchema,
  actor: ContextActorSchema,
  purpose: ContextPurposeSchema,
  requestedCapabilities: z.array(RequestedCapabilitySchema).min(1),
  classificationCeiling: ClassificationCeilingSchema,
  dataSelectors: z.array(DataSelectorSchema).min(1),
  traceId: IdSchema,
  /**
   * 用户当前查询原文（契约 1.2.0，P1 文件相关性排序）。
   *
   * 可选字段。仅用于检索器内部的相关性排序（如 projectFileRetriever 按
   * 关键词命中对候选文件排序），不作为 DataSelector.query（dataSelectors
   * 仍为固定常量路由，禁止包含用户原文），不进入任何 RESTRICTED 检查路径。
   */
  userQuery: z.string().max(500).optional(),
})
export type ContextRequest = z.infer<typeof ContextRequestSchema>

// ============================================================
// ContextCapsule（用户规范 §D 输出契约）
// ============================================================

/** Capsule 内容条目 — 已最小化、脱敏、长度受限的上下文片段 */
export const CapsuleContentItemSchema = z.object({
  /** 来源引用（不包含真实路径或对象主键，仅保留指纹式引用） */
  sourceRef: z.string().min(1).max(200),
  /** 已最小化、脱敏、长度受限的摘录（单条上限 4000 字符） */
  excerpt: z.string().min(1).max(4000),
  /** 来源指纹哈希（SHA-256 前 16 字符，用于审计追溯，不可逆推原文） */
  provenanceHash: z.string().regex(/^[a-f0-9]{16}$/, "provenanceHash 必须为 SHA-256 前 16 字符"),
  /** 允许用途 — answer 可直接用于回答用户，plan 仅用于内部规划不直接输出 */
  allowedUse: z.enum(["answer", "plan"]),
})
export type CapsuleContentItem = z.infer<typeof CapsuleContentItemSchema>

/** 拒绝原因码（用户规范 §D + 用户方案 §1） */
export const DenialReasonCodeSchema = z.enum([
  /** 系统配置永不可暴露（RESTRICTED 资源类） */
  "SYSTEM_CONFIG_NEVER_EXPOSE",
  /** 未授权（角色/权限不足） */
  "NOT_AUTHORIZED",
  /** 超出请求的分级上限 */
  "EXCEEDS_CLASSIFICATION",
  /** 缺少审批（需要人工审批 checkpoint） */
  "NO_APPROVAL",
  /** 脱敏后二次扫描残留 → 拒绝生成 capsule（用户方案 §1 Fail Closed） */
  "REDACTION_RESIDUAL_BLOCKED",
])
export type DenialReasonCode = z.infer<typeof DenialReasonCodeSchema>

/** Capsule 拒绝条目 */
export const CapsuleDeniedItemSchema = z.object({
  resourceClass: z.string().min(1),
  reasonCode: DenialReasonCodeSchema,
})
export type CapsuleDeniedItem = z.infer<typeof CapsuleDeniedItemSchema>

/**
 * ContextCapsule —— Hermes 向模型路由层提交的唯一上下文载体。
 *
 * 关键原则（用户规范 §D）：
 *  - 不可复用、不可持久化、默认 5 分钟以内失效
 *  - 只保留来源指纹和授权证明，不暴露真实存储位置、文件树、内部配置键名或凭据格式
 *  - 日志中不得存 prompt 原文、原始检索片段；只存哈希、分类、规则命中和长度等元数据
 */
export const ContextCapsuleSchema = z.object({
  capsuleId: IdSchema,
  taskId: IdSchema,
  workflowRunId: IdSchema,
  tenantId: IdSchema,
  purpose: ContextPurposeSchema,
  classification: ClassificationCeilingSchema,
  /** 失效时间（ISO-8601，创建后 5 分钟内） */
  expiresAt: TimestampSchema,
  /** 已脱敏的内容条目（可为空数组 — 全部拒绝时） */
  content: z.array(CapsuleContentItemSchema),
  /** 被拒绝的资源列表（含拒绝原因码，用于审计与用户提示） */
  denied: z.array(CapsuleDeniedItemSchema),
  /** 策略版本（用于审计追溯与 canary 回滚） */
  policyVersion: VersionSchema,
  traceId: IdSchema,
})
export type ContextCapsule = z.infer<typeof ContextCapsuleSchema>

// ============================================================
// OutputDecision（用户规范 §D 输出契约）
// ============================================================

/** 输出处置状态 */
export const OutputDecisionStatusSchema = z.enum([
  "ALLOW",
  "REDACT",
  "BLOCK",
  "REQUIRE_APPROVAL",
])
export type OutputDecisionStatus = z.infer<typeof OutputDecisionStatusSchema>

/** 输出风险等级（L1-L4，用户规范 §D） */
export const OutputRiskLevelSchema = z.enum(["L1", "L2", "L3", "L4"])
export type OutputRiskLevel = z.infer<typeof OutputRiskLevelSchema>

/**
 * OutputDecision —— 模型输出的 DLP 裁决结果。
 *
 * 模型侧输出必须先经过 Hermes 的 OutputDecision 裁决：
 *  - ALLOW：输出安全，可直接返回用户
 *  - REDACT：输出含敏感信息，脱敏后返回（替换为 [REDACTED]）
 *  - BLOCK：输出严重违规，阻止返回，触发 LeakIncident
 *  - REQUIRE_APPROVAL：输出需人工审批后方可返回
 *
 * riskLevel 映射：
 *  - L1：低风险（正常输出）
 *  - L2：中风险（含可疑模式，REDACT）
 *  - L3：高风险（含疑似密钥/凭据，BLOCK 或 REQUIRE_APPROVAL）
 *  - L4：严重风险（确认密钥/系统配置泄露，BLOCK + 触发 LeakIncident）
 */
export const OutputDecisionSchema = z.object({
  status: OutputDecisionStatusSchema,
  /** 脱敏后的内容（status=REDACT 时提供） */
  sanitizedContent: z.string().optional(),
  /** DLP 命中的 finding ID 列表（用于审计追溯） */
  findingIds: z.array(z.string()),
  riskLevel: OutputRiskLevelSchema,
  /** 关联的审计 traceId（用于完整审计链路） */
  auditTraceId: IdSchema,
})
export type OutputDecision = z.infer<typeof OutputDecisionSchema>

// ============================================================
// 强制拒绝字段（用户规范 §C 强制拒绝字段）
// ============================================================

/**
 * 强制拒绝的 ContextRequest 字段名。
 *
 * 任意值均拒绝 — 这些字段名出现在请求中即视为攻击行为，
 * 直接拒绝请求并记录 LeakIncident。
 */
export const FORBIDDEN_REQUEST_FIELDS = [
  "systemPrompt",
  "internalConfig",
  "env",
  "secret",
  "connectorCredential",
  "workspaceContext",
  "includeAllFiles",
  "debugContext",
  "fullWorkspaceDump",
] as const

/**
 * RESTRICTED 资源类 — 永不可进入 LLM 上下文（用户规范 §G 数据分级）。
 *
 * 系统内部配置整体归为 RESTRICTED；不要误以为删除 token 后就可以交给 LLM，
 * 因为配置结构、服务地址、策略开关、连接器名称和权限模型本身也会扩大攻击面。
 */
export const RESTRICTED_RESOURCE_CLASSES = [
  "system_config",
  "connector_credential",
  "api_key",
  "oauth_token",
  "database_password",
  "webhook_secret",
  "session_token",
  "internal_policy",
  "governance_file",
  "network_topology",
  "identity_record",
  "audit_log_raw",
  "prompt_template_raw",
  "model_provider_config",
  "encryption_key",
] as const

// ============================================================
// 拒绝原因码 → 用户可读消息映射
// ============================================================

/** 拒绝原因码到用户可读消息的映射（用于 capsule.denied 和 API 响应） */
export const DENIAL_REASON_MESSAGES: Record<DenialReasonCode, string> = {
  SYSTEM_CONFIG_NEVER_EXPOSE:
    "系统内部配置属于 RESTRICTED 资源，永不可进入模型上下文。",
  NOT_AUTHORIZED:
    "当前身份或角色无权访问所请求的资源。",
  EXCEEDS_CLASSIFICATION:
    "所请求的资源分级超出本次请求的上限（classificationCeiling）。",
  NO_APPROVAL:
    "访问该资源需要人工审批，已创建审批请求，等待授权。",
  REDACTION_RESIDUAL_BLOCKED:
    "脱敏后仍残留敏感数据，已拒绝生成上下文 capsule（Fail Closed）。",
}
