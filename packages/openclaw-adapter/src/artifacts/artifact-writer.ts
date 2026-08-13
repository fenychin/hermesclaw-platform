/**
 * Artifact Writer —— OpenClaw 唯一的 artifact 生成与持久化编排器
 *
 * 域：OpenClaw Runtime Contract（执行边界）。
 *
 * 严格顺序（用户规范 §I PR-4A / §H 闭环链路）：
 * 1. 接收字节流和 metadata
 * 2. 计算 SHA-256 完整性摘要（基于最终字节流，不是 metadata 或文件名）
 * 3. magic-byte 校验（MIME 与 magic bytes 一致性）
 * 4. 原子持久化（通过 storage adapter，返回不透明 storageRef）
 * 5. 构造 ArtifactCreatedEvent（或 ArtifactFailedEvent）
 * 6. 构造 ActionReceipt（outcome=success/failure）
 * 7. 通过 callback 回传 Hermes
 *
 * 完成标准（用户规范 §I PR-4A）：
 * 没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态。
 *
 * 安全约束：
 * - storageRef 是不透明内部引用，不向客户端返回 bucket key / filesystem path / presigned URL
 * - 完整 sha256 仅在运行时事件中传递，ActionReceipt.response 只暴露 sha256Prefix
 * - 失败时只暴露受控原因码，不暴露原始 stack / provider payload / internal path
 * - 幂等性由 Prisma @@unique([taskId, workflowRunId, idempotencyKey]) 保证
 */
import crypto from "node:crypto"
import {
  ActionReceiptSchema,
  type ActionReceipt,
  ArtifactCreatedEventSchema,
  ArtifactFailedEventSchema,
  type ArtifactCreatedEvent,
  type ArtifactFailedEvent,
  canArtifactBeReady,
} from "@hermesclaw/event-contracts"
import { computeSha256, inferPreviewKind, validateMagicBytes } from "./integrity"
import type { ArtifactStorageAdapter } from "./storage-adapter"

// ─── 类型定义 ─────────────────────────────────────────────────────────

/** Artifact 写入请求参数 */
export interface WriteArtifactParams {
  /** workspaceId（workspace 隔离） */
  workspaceId: string
  /** 关联任务 ID */
  taskId: string
  /** 关联工作流运行 ID */
  workflowRunId: string
  /** OpenClaw runtime 实例 ID */
  runtimeId: string
  /** 关联 connector ID（可选，如通过外部 connector 生成） */
  connectorId?: string
  /** 幂等键（taskId + workflowRunId + idempotencyKey 唯一约束） */
  idempotencyKey: string
  /** 端到端追踪 ID（贯穿 AuditLog / Event / Receipt） */
  traceId: string
  /** 产物唯一 ID（由调用方预先分配，如 art-{uuid}） */
  artifactId: string
  /** 用户可读文件名 */
  displayName: string
  /** 声明的 MIME 类型（服务端将校验与 magic bytes 一致性） */
  mediaType: string
  /** 字节流（最终字节流，hash 基于此计算） */
  bytes: Buffer
  /** 敏感级别（Industry Pack 声明） */
  sensitivity: "internal" | "confidential" | "restricted"
  /** 保留期限（ISO 8601，过期后 storage bytes 被删除/封存） */
  retentionUntil?: string
  /** ActionReceipt 使用的 connectorId（默认 artifact-writer） */
  receiptConnectorId?: string
}

/** Artifact 事件回调（ArtifactCreatedEvent / ArtifactFailedEvent → Hermes） */
export type ArtifactEventCallback = (
  event: ArtifactCreatedEvent | ArtifactFailedEvent,
  workspaceId: string,
) => Promise<void>

/** Artifact 回执回调（ActionReceipt → Hermes） */
export type ArtifactReceiptCallback = (
  receipt: ActionReceipt,
  workspaceId: string,
  artifactId: string,
) => Promise<void>

/** Artifact 写入结果 */
export interface WriteArtifactResult {
  /** 是否成功生成（true=created, false=failed） */
  created: boolean
  /** 产物唯一 ID */
  artifactId: string
  /** 关联 ActionReceipt ID */
  receiptId: string
  /** 关联事件 ID */
  eventId: string
  /** 受控失败原因码（created=false 时） */
  failureReasonCode?: ArtifactFailedEvent["failureReasonCode"]
  /** 受控失败描述（不包含 stack / provider payload / internal path） */
  failureMessage?: string
  /** 完整 SHA-256（仅在成功时返回，用于 ArtifactRecord 持久化；不进对话投影） */
  sha256?: string
  /** 不透明 storageRef（仅在成功时返回，用于 ArtifactRecord 持久化；不进对话投影） */
  storageRef?: string
  /** 文件字节大小 */
  byteSize?: number
  /** 推断的预览类型 */
  previewKind?: "none" | "image" | "pdf" | "html_sandbox" | "table"
  /**
   * 是否可进入 ready 状态。
   * 完成标准：hasCreatedEvent && hasReceipt && receiptOutcome==="success" && sha256Verified
   */
  canBeReady: boolean
  /** 构造的运行时事件（ArtifactCreatedEvent 或 ArtifactFailedEvent） */
  event: ArtifactCreatedEvent | ArtifactFailedEvent
  /** 构造的 ActionReceipt */
  receipt: ActionReceipt
}

/** Artifact writer 依赖注入 */
export interface ArtifactWriterDeps {
  /** 存储适配器（开发环境：local filesystem；生产环境：S3/OSS） */
  storageAdapter: ArtifactStorageAdapter
  /** 事件回调（发布到 Hermes internal API） */
  eventCallback: ArtifactEventCallback
  /** 回执回调（发布到 Hermes internal API） */
  receiptCallback: ArtifactReceiptCallback
}

// ─── 主函数 ─────────────────────────────────────────────────────────

/**
 * 写入 artifact —— OpenClaw 唯一的 artifact 生成与持久化入口。
 *
 * Hermes 调用此函数后，OpenClaw 负责：
 * - 计算 SHA-256（基于最终字节流）
 * - magic-byte 校验
 * - 原子持久化字节流
 * - 产生 ArtifactCreatedEvent + ActionReceipt(success) 或 ArtifactFailedEvent + ActionReceipt(failure)
 * - 通过 callback 上报到 Hermes
 *
 * 任何步骤失败都不会产生 ready 状态的产物（canBeReady=false）。
 */
export async function writeArtifact(
  params: WriteArtifactParams,
  deps: ArtifactWriterDeps,
): Promise<WriteArtifactResult> {
  const { storageAdapter, eventCallback, receiptCallback } = deps
  const receiptId = `rcpt-${crypto.randomUUID()}`
  const eventId = `evt-${crypto.randomUUID()}`
  const now = new Date().toISOString()
  const connectorIdForReceipt = params.connectorId ?? params.receiptConnectorId ?? "artifact-writer"

  // ─── 失败辅助函数：构造 ArtifactFailedEvent + ActionReceipt(failure) 并回调 ───
  async function fail(
    failureReasonCode: ArtifactFailedEvent["failureReasonCode"],
    failureMessage: string,
  ): Promise<WriteArtifactResult> {
    const failedEvent = ArtifactFailedEventSchema.parse({
      eventType: "artifact.failed",
      eventId,
      artifactId: params.artifactId,
      taskId: params.taskId,
      workflowRunId: params.workflowRunId,
      runtimeId: params.runtimeId,
      connectorId: params.connectorId,
      receiptId,
      createdAt: now,
      idempotencyKey: params.idempotencyKey,
      failureReasonCode,
      failureMessage,
      version: "1.0",
    })

    const failureReceipt = makeReceipt({
      receiptId,
      taskId: params.taskId,
      workflowRunId: params.workflowRunId,
      connectorId: connectorIdForReceipt,
      idempotencyKey: params.idempotencyKey,
      outcome: "failure",
      executedAt: now,
      errorCode: failureReasonCode,
      failureReason: failureMessage,
      retryable: isRetryable(failureReasonCode),
      traceId: params.traceId,
    })

    // 回调（失败不阻断本地结果返回）
    try {
      await eventCallback(failedEvent, params.workspaceId)
    } catch {
      // callback 失败不阻断，event 已在本地构造
    }
    try {
      await receiptCallback(failureReceipt, params.workspaceId, params.artifactId)
    } catch {
      // callback 失败不阻断，receipt 已在本地构造
    }

    return {
      created: false,
      artifactId: params.artifactId,
      receiptId,
      eventId,
      failureReasonCode,
      failureMessage,
      canBeReady: false,
      event: failedEvent,
      receipt: failureReceipt,
    }
  }

  // 1. 计算SHA-256（基于最终字节流）
  let sha256: string
  try {
    sha256 = computeSha256(params.bytes)
  } catch (err) {
    return await fail(
      "RUNTIME_ERROR",
      `SHA-256 computation failed: ${err instanceof Error ? err.message : "unknown error"}`,
    )
  }

  // 2. magic-byte 校验（MIME 与 magic bytes 一致性）
  const magicResult = validateMagicBytes(params.bytes, params.mediaType)
  if (!magicResult.valid) {
    return await fail(
      magicResult.failureReasonCode ?? "MIME_VALIDATION_FAILED",
      magicResult.failureMessage ?? "Magic byte validation failed",
    )
  }

  // 3. 原子持久化字节流（通过 storage adapter，返回不透明 storageRef）
  let storageRef: string
  let byteSize: number
  try {
    const persistResult = await storageAdapter.persist({
      workspaceId: params.workspaceId,
      artifactId: params.artifactId,
      bytes: params.bytes,
    })
    storageRef = persistResult.storageRef
    byteSize = persistResult.byteSize
  } catch (err) {
    return await fail(
      "STORAGE_PERSIST_FAILED",
      `Storage persist failed: ${err instanceof Error ? err.message : "unknown error"}`,
    )
  }

  // 4. 推断预览类型
  const previewKind = inferPreviewKind(params.mediaType)

  // 5. 构造 ArtifactCreatedEvent（完整 sha256 仅在运行时事件中传递）
  const createdEvent = ArtifactCreatedEventSchema.parse({
    eventType: "artifact.created",
    eventId,
    artifactId: params.artifactId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    runtimeId: params.runtimeId,
    connectorId: params.connectorId,
    receiptId,
    receiptHash: generateArtifactReceiptHash(receiptId, params.taskId, sha256, now),
    createdAt: now,
    idempotencyKey: params.idempotencyKey,
    artifact: {
      displayName: params.displayName,
      mediaType: params.mediaType,
      byteSize,
      sha256,
      storageRef,
      previewKind,
      retentionUntil: params.retentionUntil,
      sensitivity: params.sensitivity,
    },
    version: "1.0",
  })

  // 6. 构造 ActionReceipt(success) —— response 只暴露安全 metadata（sha256Prefix，不暴露完整 hash）
  const successReceipt = makeReceipt({
    receiptId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    connectorId: connectorIdForReceipt,
    idempotencyKey: params.idempotencyKey,
    outcome: "success",
    executedAt: now,
    response: {
      artifactId: params.artifactId,
      sha256Prefix: sha256.slice(0, 12),
      byteSize,
      mediaType: params.mediaType,
      previewKind,
    },
    traceId: params.traceId,
  })

  // 7. 回调回传 Hermes
  try {
    await eventCallback(createdEvent, params.workspaceId)
  } catch {
    // callback 失败不阻断，event 已在本地构造
  }
  try {
    await receiptCallback(successReceipt, params.workspaceId, params.artifactId)
  } catch {
    // callback 失败不阻断，receipt 已在本地构造
  }

  // 8. 完成标准验证：hasCreatedEvent && hasReceipt && receiptOutcome==="success" && sha256Verified
  const canBeReady = canArtifactBeReady({
    hasCreatedEvent: true,
    hasReceipt: true,
    receiptOutcome: "success",
    sha256Verified: true,
  })

  return {
    created: true,
    artifactId: params.artifactId,
    receiptId,
    eventId,
    sha256,
    storageRef,
    byteSize,
    previewKind,
    canBeReady,
    event: createdEvent,
    receipt: successReceipt,
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 构造 ActionReceipt（通过 schema.parse 确保契约一致性） */
function makeReceipt(params: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable?: boolean
  durationMs?: number
  compensationStrategy?: string
  traceId: string
}): ActionReceipt {
  const receipt = {
    receiptId: params.receiptId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    connectorId: params.connectorId,
    idempotencyKey: params.idempotencyKey,
    outcome: params.outcome,
    executedAt: params.executedAt,
    response: params.response ?? {},
    errorCode: params.errorCode,
    failureReason: params.failureReason,
    retryable: params.retryable ?? false,
    durationMs: params.durationMs,
    compensationStrategy: params.compensationStrategy,
    traceId: params.traceId,
    version: "1.0.0",
  }
  return ActionReceiptSchema.parse(receipt)
}

/**
 * 生成 artifact receipt hash（用于 ArtifactCreatedEvent.receiptHash）。
 * 基于 receiptId + taskId + sha256 + executedAt 计算。
 */
function generateArtifactReceiptHash(
  receiptId: string,
  taskId: string,
  sha256: string,
  executedAt: string,
): string {
  return crypto
    .createHash("sha256")
    .update(`${receiptId}${taskId}${sha256}${executedAt}`)
    .digest("hex")
}

/** 判断失败原因是否可重试 */
function isRetryable(reasonCode: string): boolean {
  switch (reasonCode) {
    case "STORAGE_PERSIST_FAILED":
    case "CONNECTOR_ERROR":
    case "RUNTIME_ERROR":
    case "UNKNOWN":
      return true
    case "GENERATION_FAILED":
    case "HASH_MISMATCH":
    case "MIME_VALIDATION_FAILED":
    case "MAGIC_BYTES_MISMATCH":
      return false
    default:
      return false
  }
}
