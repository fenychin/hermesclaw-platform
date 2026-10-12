/**
 * Artifact 运行时契约与对话投影 block 定义（PR-4A / PR-4B）
 *
 * 三层契约：
 * 1. ArtifactCreatedEventSchema —— OpenClaw 生成产物后回传的运行时事件
 * 2. ArtifactFailedEventSchema —— OpenClaw 生成失败时回传的运行时事件
 * 3. ArtifactBlockSchema —— 对话投影输出的最小受控 metadata（PR-4B 消费）
 *
 * 设计约束（用户红线）：
 * - storageRef 是不透明内部引用，绝不向客户端返回 bucket key / filesystem path / presigned URL
 * - sha256Prefix 只暴露前 12 位，完整 hash 不进对话内容
 * - 禁止输出：raw HTML/JS、file bytes/base64、raw PPT/PDF content、internal failure stack、
 *   provider response payload、receipt payload、model prompt/reasoning、original inputData/outputData
 * - ArtifactBlockSchema 使用 .strict() 拒绝未声明字段
 *
 * @see docs/spec PR-4 §C 输入契约 / §D 输出契约
 */
import { z } from "zod"
import {
  AutomationLevelSchema,
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
} from "./shared"

// ============================================================
// 公共枚举与子 schema
// ============================================================

/** Artifact 预览类型白名单 */
export const ArtifactPreviewKindSchema = z.enum([
  "none",
  "image",
  "pdf",
  "html_sandbox",
  "table",
])
export type ArtifactPreviewKind = z.infer<typeof ArtifactPreviewKindSchema>

/** Artifact 敏感级别（Industry Pack 声明） */
export const ArtifactSensitivitySchema = z.enum([
  "internal",
  "confidential",
  "restricted",
])
export type ArtifactSensitivity = z.infer<typeof ArtifactSensitivitySchema>

/** Artifact 生命周期状态 */
export const ArtifactStatusSchema = z.enum([
  "pending",
  "ready",
  "failed",
  "expired",
  "quarantined",
])
export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>

/** Artifact 回执完整性 */
export const ArtifactReceiptStatusSchema = z.enum([
  "complete",
  "partial",
  "missing",
])
export type ArtifactReceiptStatus = z.infer<typeof ArtifactReceiptStatusSchema>

/** Artifact 审批状态 */
export const ArtifactApprovalStatusSchema = z.enum([
  "not_required",
  "pending",
  "approved",
  "rejected",
  "expired",
])
export type ArtifactApprovalStatus = z.infer<typeof ArtifactApprovalStatusSchema>

/** Artifact 产物 metadata 子对象（CreatedEvent 内嵌） */
export const ArtifactMetadataSchema = z.object({
  /** 用户可读文件名 */
  displayName: z.string().min(1),
  /** MIME 类型（服务端一致性校验后） */
  mediaType: z.string().min(1),
  /** 文件字节大小 */
  byteSize: z.number().int().nonnegative(),
  /** SHA-256 完整性摘要（完整 hex，64 字符）—— 仅在运行时事件中传递，不进对话投影 */
  sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256 必须为 64 字符 hex"),
  /**
   * 不透明内部存储引用。
   * 禁止包含 bucket key / filesystem path / presigned URL / connector credential。
   * 格式建议：provider:type:opaqueId（如 local:fs:abc123 或 s3:bucket:opaque-token）
   */
  storageRef: z.string().min(1),
  /** 预览类型白名单 */
  previewKind: ArtifactPreviewKindSchema,
  /** 保留期限（ISO 8601），过期后 storage bytes 被删除/封存 */
  retentionUntil: TimestampSchema.optional(),
  /** 敏感级别（Industry Pack 声明） */
  sensitivity: ArtifactSensitivitySchema,
})
export type ArtifactMetadata = z.infer<typeof ArtifactMetadataSchema>

// ============================================================
// 1. ArtifactCreatedEvent —— OpenClaw 生成产物后回传
// ============================================================

/** ArtifactCreatedEvent 契约版本 */
export const ARTIFACT_CREATED_EVENT_VERSION = "1.0" as const

/**
 * ArtifactCreatedEvent —— OpenClaw 作为唯一执行层，在产物生成、hash 计算、
 * 持久化完成后回传的运行时事件。
 *
 * 必填约束（用户规范 §C）：
 * - taskId、workflowRunId、eventId、artifactId、receiptId、sha256 均必填
 * - hash 计算基于生成后的最终字节流，不是 metadata 或文件名
 * - mediaType 与扩展名、magic bytes 必须进行服务端一致性校验
 * - 要支持 idempotency：同一 taskId + workflowRunId + idempotencyKey 重试不能制造不确定的重复交付物
 *
 * 此事件必须与 ActionReceipt（outcome=success）同时存在，才允许 ArtifactRecord 进入 ready 状态。
 */
export const ArtifactCreatedEventSchema = z.object({
  /** 事件类型固定为 artifact.created */
  eventType: z.literal("artifact.created"),
  /** 事件唯一 ID */
  eventId: IdSchema,
  /** 产物唯一 ID */
  artifactId: IdSchema,
  /** 关联任务 ID */
  taskId: IdSchema,
  /** 关联工作流运行 ID */
  workflowRunId: IdSchema,
  /** OpenClaw runtime 实例 ID */
  runtimeId: IdSchema,
  /** 关联 connector ID（可选，如通过外部 connector 生成） */
  connectorId: IdSchema.optional(),
  /** 关联 ActionReceipt ID（必须同时存在） */
  receiptId: IdSchema,
  /** ActionReceipt hash（用于回执完整性关联） */
  receiptHash: z.string(),
  /** 事件创建时间（ISO 8601 带时区） */
  createdAt: TimestampSchema,
  /** 幂等键（taskId + workflowRunId + idempotencyKey 唯一约束） */
  idempotencyKey: IdSchema,
  /** 产物 metadata */
  artifact: ArtifactMetadataSchema,
  /** 契约版本 */
  version: z.literal(ARTIFACT_CREATED_EVENT_VERSION),
})
export type ArtifactCreatedEvent = z.infer<typeof ArtifactCreatedEventSchema>

// ============================================================
// 2. ArtifactFailedEvent —— OpenClaw 生成失败时回传
// ============================================================

/** ArtifactFailedEvent 契约版本 */
export const ARTIFACT_FAILED_EVENT_VERSION = "1.0" as const

/**
 * ArtifactFailedEvent —— OpenClaw 生成产物失败时回传的运行时事件。
 *
 * 失败时也必须产生 ActionReceipt（outcome=failure）。
 * failureReasonCode 是受控原因码，不暴露原始 stack / provider payload。
 */
export const ArtifactFailedEventSchema = z.object({
  /** 事件类型固定为 artifact.failed */
  eventType: z.literal("artifact.failed"),
  /** 事件唯一 ID */
  eventId: IdSchema,
  /** 产物唯一 ID（如已分配） */
  artifactId: IdSchema,
  /** 关联任务 ID */
  taskId: IdSchema,
  /** 关联工作流运行 ID */
  workflowRunId: IdSchema,
  /** OpenClaw runtime 实例 ID */
  runtimeId: IdSchema,
  /** 关联 connector ID（可选） */
  connectorId: IdSchema.optional(),
  /** 关联 ActionReceipt ID（失败也要有 receipt） */
  receiptId: IdSchema,
  /** 事件创建时间 */
  createdAt: TimestampSchema,
  /** 幂等键 */
  idempotencyKey: IdSchema,
  /** 受控失败原因码（不暴露原始 stack） */
  failureReasonCode: z.enum([
    "GENERATION_FAILED",
    "STORAGE_PERSIST_FAILED",
    "HASH_MISMATCH",
    "MIME_VALIDATION_FAILED",
    "MAGIC_BYTES_MISMATCH",
    "CONNECTOR_ERROR",
    "RUNTIME_ERROR",
    "UNKNOWN",
  ]),
  /** 人类可读的受控错误描述（不包含 stack / provider payload / internal path） */
  failureMessage: z.string().max(500),
  /** 契约版本 */
  version: z.literal(ARTIFACT_FAILED_EVENT_VERSION),
})
export type ArtifactFailedEvent = z.infer<typeof ArtifactFailedEventSchema>

// ============================================================
// 3. ArtifactBlock —— 对话投影输出（PR-4B 消费，PR-4A 预定义）
// ============================================================

/**
 * ArtifactBlock —— 对话投影输出的最小受控 metadata。
 *
 * 严格禁止输出的字段（用户规范 §D）：
 * - storageRef / absolute file path / S3/OSS bucket URL / presigned URL
 * - connector credential / raw HTML/JS / file bytes/base64 / raw PPT/PDF content
 * - internal failure stack / provider response payload / receipt payload
 * - model prompt/reasoning / original inputData/outputData
 *
 * sha256Prefix 只暴露前 12 位，完整 hash 不进对话内容。
 */
export const ArtifactBlockSchema = z
  .object({
    /** block 类型固定为 artifact */
    kind: z.literal("artifact"),
    /** 产物唯一 ID */
    artifactId: IdSchema,
    /** 产物标题（用于 UI 展示） */
    title: z.string().min(1),
    /** 文件 metadata（最小集） */
    file: z
      .object({
        /** 文件名 */
        name: z.string().min(1),
        /** MIME 类型 */
        mediaType: z.string().min(1),
        /** 文件字节大小 */
        byteSize: z.number().int().nonnegative(),
        /** SHA-256 前 12 位（完整 hash 不进对话内容） */
        sha256Prefix: z.string().regex(/^[a-f0-9]{12}$/, "sha256Prefix 必须为 12 字符 hex"),
      })
      .strict(), // 嵌套 strict: 拒绝完整 sha256 / storageRef / fileBytes 等
    /** 产物状态 */
    status: ArtifactStatusSchema,
    /** 预览能力 */
    preview: z
      .object({
        /** 是否可预览 */
        available: z.boolean(),
        /** 预览类型 */
        kind: ArtifactPreviewKindSchema,
      })
      .strict(),
    /** 来源追溯 */
    provenance: z
      .object({
        /** 关联任务 ID */
        taskId: IdSchema,
        /** 关联工作流运行 ID */
        workflowRunId: IdSchema,
        /** 关联执行摘要 ID（可选） */
        executionSummaryId: IdSchema.optional(),
        /** 回执完整性状态 */
        receiptStatus: ArtifactReceiptStatusSchema,
      })
      .strict(),
    /** 治理信息 */
    governance: z
      .object({
        /** 自动化等级 */
        automationLevel: AutomationLevelSchema,
        /** 风险等级 */
        riskLevel: RiskLevelSchema,
        /** 审批状态 */
        approvalStatus: ArtifactApprovalStatusSchema,
        /** 审计追溯 ID */
        auditTraceId: z.string(),
      })
      .strict(),
    /** 受控操作能力 */
    actions: z
      .object({
        /** 是否可预览 */
        canPreview: z.boolean(),
        /** 是否可下载 */
        canDownload: z.boolean(),
        /** 是否需要审批才能执行操作 */
        requiresApproval: z.boolean(),
      })
      .strict(),
  })
  .strict() // 顶层 strict: 拒绝禁止字段（storageRef/url/fileBytes/base64/rawHtml/receiptPayload/stack 等）
export type ArtifactBlock = z.infer<typeof ArtifactBlockSchema>

// ============================================================
// 4. 工具函数
// ============================================================

/**
 * 从完整 SHA-256 提取前 12 位作为对话投影用 prefix。
 * 完整 hash 不进对话内容。
 */
export function toSha256Prefix(fullSha256: string): string {
  return fullSha256.slice(0, 12)
}

/**
 * 判断产物是否可进入 ready 状态。
 *
 * 完成标准（用户规范 §I PR-4A）：
 * 没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态。
 */
export function canArtifactBeReady(input: {
  hasCreatedEvent: boolean
  hasReceipt: boolean
  receiptOutcome?: "success" | "failure"
  sha256Verified?: boolean
}): boolean {
  return (
    input.hasCreatedEvent === true &&
    input.hasReceipt === true &&
    input.receiptOutcome === "success" &&
    input.sha256Verified !== false
  )
}
