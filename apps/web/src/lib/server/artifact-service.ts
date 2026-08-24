/**
 * Hermes Artifact Service —— Artifact 注册表与策略服务（PR-4A）
 *
 * 域：Hermes Control Kernel（任务、策略、审批、审计、提案治理）。
 *
 * 职责（用户规范 §B / §I PR-4A）：
 * 1. 注册 ArtifactRecord —— 接收 OpenClaw 回传的 ArtifactCreatedEvent / ArtifactFailedEvent + ActionReceipt
 * 2. ready 状态门禁 —— 没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态
 * 3. 访问策略决策 —— RBAC + workspace scope + risk + approval gate
 * 4. 签发 ArtifactAccessGrant —— 一次性、短期限、绑定 actor + artifact + workspace
 * 5. 审计日志 —— 所有访问、下载、审批、保留/删除策略由 Hermes 决策并记录
 * 6. 幂等性 —— 同一 taskId + workflowRunId + idempotencyKey 重试不制造重复交付物
 *
 * 安全边界：
 * - storageRef 是不透明内部引用，绝不向客户端返回 bucket key / filesystem path / presigned URL
 * - 完整 sha256 仅在 ArtifactRecord 中存储，对话投影只暴露前 12 位
 * - 跨 workspace 访问返回 404/非枚举性拒绝 + AuditLog，无 artifact metadata 泄露
 *
 * @see docs/spec PR-4 §A 目标 / §B 所属层级 / §E 审计日志 / §F 人工审批点 / §I PR-4A
 */
import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import {
  AuditAction,
  canArtifactBeReady,
  toSha256Prefix,
  type ActionReceipt,
  type ArtifactCreatedEvent,
  type ArtifactFailedEvent,
} from "@orrix/agent-os/event-contracts"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import type { AuditRiskLevel } from "@/types"

// ─── 类型定义 ─────────────────────────────────────────────────────────

/** Artifact 访问动作 */
export type ArtifactAccessAction = "preview" | "download"

/** 访问策略决策结果 */
export interface AccessPolicyDecision {
  /** 是否允许 */
  allowed: boolean
  /** 拒绝原因码（allowed=false 时） */
  denyReasonCode?: string
  /** 受控拒绝描述 */
  denyMessage?: string
  /** 是否需要审批 */
  requiresApproval: boolean
  /** 策略风险等级 */
  riskLevel: "low" | "medium" | "high" | "critical"
}

/** 签发的访问授权 */
export interface IssuedAccessGrant {
  /** 授权唯一 ID（不透明，用于后续 validate/consume） */
  grantId: string
  /** 关联 artifactId */
  artifactId: string
  /** workspaceId */
  workspaceId: string
  /** 授权动作 */
  action: ArtifactAccessAction
  /** 签发时间 */
  issuedAt: Date
  /** 过期时间 */
  expiresAt: Date
  /** 审计追溯 ID */
  auditTraceId: string
}

/** 注册 ArtifactCreated 结果 */
export interface RegisterArtifactResult {
  /** 是否成功注册 */
  ok: boolean
  /** ArtifactRecord ID（Prisma 主键） */
  recordId?: string
  /** artifactId */
  artifactId: string
  /** 是否已进入 ready 状态 */
  ready: boolean
  /** 受控错误描述 */
  error?: string
  /** 是否幂等命中（已存在相同 idempotencyKey 的记录） */
  idempotentHit?: boolean
}

// ─── 1. 注册 ArtifactRecord ─────────────────────────────────────────

/**
 * 注册已生成的 artifact —— 接收 OpenClaw 回传的 ArtifactCreatedEvent + ActionReceipt。
 *
 * 严格顺序：
 * 1. 幂等性检查（taskId + workflowRunId + idempotencyKey 唯一约束）
 * 2. 持久化 ArtifactRecord
 * 3. ready 状态门禁（hasCreatedEvent && hasReceipt && receiptOutcome==="success" && sha256Verified）
 * 4. 写审计日志
 *
 * 完成标准：没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态。
 */
export async function registerArtifactCreated(
  event: ArtifactCreatedEvent,
  receipt: ActionReceipt,
  workspaceId: string,
): Promise<RegisterArtifactResult> {
  // 1. 幂等性检查
  const existing = await prisma.artifactRecord.findUnique({
    where: {
      taskId_workflowRunId_idempotencyKey: {
        taskId: event.taskId,
        workflowRunId: event.workflowRunId,
        idempotencyKey: event.idempotencyKey,
      },
    },
    select: { id: true, artifactId: true, status: true },
  })

  if (existing) {
    logger.info("[artifact-service] 幂等命中：ArtifactRecord 已存在", {
      artifactId: existing.artifactId,
      idempotencyKey: event.idempotencyKey,
    })
    return {
      ok: true,
      recordId: existing.id,
      artifactId: existing.artifactId,
      ready: existing.status === "ready",
      idempotentHit: true,
    }
  }

  // 2. ready 状态门禁
  const canBeReady = canArtifactBeReady({
    hasCreatedEvent: true,
    hasReceipt: true,
    receiptOutcome: receipt.outcome === "success" ? "success" : "failure",
    sha256Verified: receipt.outcome === "success",
  })

  // 如果 receipt 是 failure，不应进入 ready
  const initialStatus = canBeReady ? "ready" : "pending"

  // 3. 持久化 ArtifactRecord
  const auditTraceId = `trace-${crypto.randomUUID()}`
  const record = await prisma.artifactRecord.create({
    data: {
      artifactId: event.artifactId,
      workspaceId,
      taskId: event.taskId,
      workflowRunId: event.workflowRunId,
      runtimeId: event.runtimeId,
      connectorId: event.connectorId ?? null,
      receiptId: event.receiptId,
      receiptHash: event.receiptHash,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      displayName: event.artifact.displayName,
      mediaType: event.artifact.mediaType,
      byteSize: event.artifact.byteSize,
      sha256: event.artifact.sha256,
      storageRef: event.artifact.storageRef,
      previewKind: event.artifact.previewKind,
      retentionUntil: event.artifact.retentionUntil ? new Date(event.artifact.retentionUntil) : null,
      sensitivity: event.artifact.sensitivity,
      status: initialStatus,
      automationLevel: "L2", // 默认 L2，由调用方通过 updateArtifactGovernance 调整
      riskLevel: "low",
      approvalStatus: "not_required",
      auditTraceId,
    },
  })

  // 4. 写审计日志
  try {
    await writeAuditLog({
      actor: "system",
      action: AuditAction.ARTIFACT_CREATE_REQUESTED,
      targetType: "artifact",
      targetId: event.artifactId,
      workspaceId,
      workflowRunId: event.workflowRunId,
      traceId: auditTraceId,
      contextSnapshot: {
        taskId: event.taskId,
        runtimeId: event.runtimeId,
        receiptId: event.receiptId,
        sha256Prefix: toSha256Prefix(event.artifact.sha256),
        byteSize: event.artifact.byteSize,
        mediaType: event.artifact.mediaType,
        sensitivity: event.artifact.sensitivity,
        ready: canBeReady,
      },
    })
  } catch {
    // 审计写入失败不阻断注册
  }

  logger.info("[artifact-service] ArtifactRecord 已注册", {
    artifactId: event.artifactId,
    recordId: record.id,
    ready: canBeReady,
    sha256Prefix: toSha256Prefix(event.artifact.sha256),
  })

  return {
    ok: true,
    recordId: record.id,
    artifactId: event.artifactId,
    ready: canBeReady,
  }
}

/**
 * 注册失败的 artifact —— 接收 OpenClaw 回传的 ArtifactFailedEvent + ActionReceipt。
 *
 * 失败 artifact 仍然持久化 ArtifactRecord（status=failed），用于审计追溯。
 * 失败 artifact 永远不能进入 ready 状态。
 */
export async function registerArtifactFailed(
  event: ArtifactFailedEvent,
  receipt: ActionReceipt,
  workspaceId: string,
): Promise<RegisterArtifactResult> {
  // 幂等性检查
  const existing = await prisma.artifactRecord.findUnique({
    where: {
      taskId_workflowRunId_idempotencyKey: {
        taskId: event.taskId,
        workflowRunId: event.workflowRunId,
        idempotencyKey: event.idempotencyKey,
      },
    },
    select: { id: true, artifactId: true, status: true },
  })

  if (existing) {
    return {
      ok: true,
      recordId: existing.id,
      artifactId: existing.artifactId,
      ready: false,
      idempotentHit: true,
    }
  }

  const auditTraceId = `trace-${crypto.randomUUID()}`
  const record = await prisma.artifactRecord.create({
    data: {
      artifactId: event.artifactId,
      workspaceId,
      taskId: event.taskId,
      workflowRunId: event.workflowRunId,
      runtimeId: event.runtimeId,
      connectorId: event.connectorId ?? null,
      receiptId: event.receiptId,
      receiptHash: "", // failed event 无 receiptHash
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      displayName: "", // failed event 无 displayName
      mediaType: "",
      byteSize: 0,
      sha256: "",
      storageRef: "",
      previewKind: "none",
      sensitivity: "internal",
      status: "failed",
      failureReasonCode: event.failureReasonCode,
      failureMessage: event.failureMessage,
      auditTraceId,
    },
  })

  logger.info("[artifact-service] 失败 ArtifactRecord 已注册", {
    artifactId: event.artifactId,
    recordId: record.id,
    failureReasonCode: event.failureReasonCode,
  })

  return {
    ok: true,
    recordId: record.id,
    artifactId: event.artifactId,
    ready: false,
  }
}

// ─── 2. 查询 ArtifactRecord（workspace 隔离）────────────────────────

/**
 * 查询 ArtifactRecord（workspace 隔离）。
 *
 * 跨 workspace 访问返回 null（调用方应返回 404/非枚举性拒绝）。
 */
export async function getArtifactRecord(
  artifactId: string,
  workspaceId: string,
): Promise<{
  id: string
  artifactId: string
  workspaceId: string
  taskId: string
  workflowRunId: string
  runtimeId: string
  connectorId: string | null
  receiptId: string
  receiptHash: string
  eventId: string
  idempotencyKey: string
  displayName: string
  mediaType: string
  byteSize: number
  sha256: string
  storageRef: string
  previewKind: string
  retentionUntil: Date | null
  sensitivity: string
  status: string
  failureReasonCode: string | null
  failureMessage: string | null
  automationLevel: string
  riskLevel: string
  approvalStatus: string
  auditTraceId: string
  createdAt: Date
  updatedAt: Date
} | null> {
  const record = await prisma.artifactRecord.findFirst({
    where: {
      artifactId,
      workspaceId, // workspace 隔离：跨 workspace 返回 null
    },
  })
  return record
}

/**
 * 判断 artifact 是否处于 ready 状态。
 *
 * 完成标准：没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态。
 */
export async function isArtifactReady(
  artifactId: string,
  workspaceId: string,
): Promise<boolean> {
  const record = await prisma.artifactRecord.findFirst({
    where: { artifactId, workspaceId },
    select: { status: true },
  })
  return record?.status === "ready"
}

// ─── 3. 访问策略决策（RBAC + workspace + risk + approval）──────────

/**
 * 评估 artifact 访问策略（preview / download）。
 *
 * 默认策略（用户规范 §F）：
 * - 低风险内部 CSV/图片预览：RBAC + workspace scope，无需人工审批
 * - 下载内部低风险 artifact：RBAC，写下载审计
 * - 预览 HTML：服务端隔离渲染；高敏感时要求审批
 * - 下载 confidential/restricted：ApprovalCheckpoint 或企业策略确认
 * - 跨 workspace：拒绝（404/非枚举性）
 */
export function evaluateAccessPolicy(input: {
  artifactStatus: string
  sensitivity: string
  action: ArtifactAccessAction
  mediaType: string
  previewKind: string
  workspaceMatch: boolean
}): AccessPolicyDecision {
  // 跨 workspace 访问：非枚举性拒绝
  if (!input.workspaceMatch) {
    return {
      allowed: false,
      denyReasonCode: "WORKSPACE_SCOPE_MISMATCH",
      denyMessage: "Artifact not found", // 不泄露存在性
      requiresApproval: false,
      riskLevel: "high",
    }
  }

  // quarantined / expired：禁止所有访问
  if (input.artifactStatus === "quarantined") {
    return {
      allowed: false,
      denyReasonCode: "ARTIFACT_QUARANTINED",
      denyMessage: "Artifact is quarantined due to integrity or security concerns",
      requiresApproval: false,
      riskLevel: "critical",
    }
  }
  if (input.artifactStatus === "expired") {
    return {
      allowed: false,
      denyReasonCode: "ARTIFACT_EXPIRED",
      denyMessage: "Artifact has expired",
      requiresApproval: false,
      riskLevel: "medium",
    }
  }

  // failed：禁止所有访问
  if (input.artifactStatus === "failed") {
    return {
      allowed: false,
      denyReasonCode: "ARTIFACT_FAILED",
      denyMessage: "Artifact generation failed",
      requiresApproval: false,
      riskLevel: "low",
    }
  }

  // pending：禁止 preview/download（不能虚假 ready）
  if (input.artifactStatus === "pending") {
    return {
      allowed: false,
      denyReasonCode: "ARTIFACT_PENDING",
      denyMessage: "Artifact is still being generated",
      requiresApproval: false,
      riskLevel: "low",
    }
  }

  // ready 状态：根据 sensitivity + action 决策
  if (input.artifactStatus === "ready") {
    // HTML 预览：高敏感时要求审批
    if (input.action === "preview" && input.previewKind === "html_sandbox") {
      if (input.sensitivity === "restricted") {
        return {
          allowed: false,
          denyReasonCode: "APPROVAL_REQUIRED",
          denyMessage: "HTML preview of restricted artifact requires approval",
          requiresApproval: true,
          riskLevel: "high",
        }
      }
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: "medium",
      }
    }

    // 下载 confidential/restricted：要求审批
    if (input.action === "download") {
      if (input.sensitivity === "restricted") {
        return {
          allowed: false,
          denyReasonCode: "APPROVAL_REQUIRED",
          denyMessage: "Download of restricted artifact requires approval",
          requiresApproval: true,
          riskLevel: "critical",
        }
      }
      if (input.sensitivity === "confidential") {
        return {
          allowed: false,
          denyReasonCode: "APPROVAL_REQUIRED",
          denyMessage: "Download of confidential artifact requires approval",
          requiresApproval: true,
          riskLevel: "high",
        }
      }
      // internal 下载：允许，写审计
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: "low",
      }
    }

    // preview 低风险内部：允许
    if (input.action === "preview" && input.sensitivity === "internal") {
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: "low",
      }
    }

    // preview confidential：允许但记录
    if (input.action === "preview" && input.sensitivity === "confidential") {
      return {
        allowed: true,
        requiresApproval: false,
        riskLevel: "medium",
      }
    }

    // preview restricted：要求审批
    if (input.action === "preview" && input.sensitivity === "restricted") {
      return {
        allowed: false,
        denyReasonCode: "APPROVAL_REQUIRED",
        denyMessage: "Preview of restricted artifact requires approval",
        requiresApproval: true,
        riskLevel: "high",
      }
    }
  }

  // 默认拒绝
  return {
    allowed: false,
    denyReasonCode: "POLICY_DENY_DEFAULT",
    denyMessage: "Access denied by default policy",
    requiresApproval: false,
    riskLevel: "medium",
  }
}

// ─── 4. 签发与验证 ArtifactAccessGrant ──────────────────────────────

/**
 * 签发一次性、短期限访问授权。
 *
 * 绑定 actor + artifact + workspace + action。
 * 短期有效（默认 5 分钟），一次性使用（consume 后失效）。
 */
export async function issueAccessGrant(params: {
  artifactId: string
  workspaceId: string
  actor: string
  action: ArtifactAccessAction
  traceId: string
  /** 有效期（毫秒，默认 300000 = 5 分钟） */
  ttlMs?: number
}): Promise<IssuedAccessGrant> {
  const grantId = `grant-${crypto.randomUUID()}`
  const issuedAt = new Date()
  const expiresAt = new Date(issuedAt.getTime() + (params.ttlMs ?? 300000))

  await prisma.artifactAccessGrant.create({
    data: {
      grantId,
      artifactId: params.artifactId,
      workspaceId: params.workspaceId,
      actor: params.actor,
      action: params.action,
      issuedAt,
      expiresAt,
      status: "active",
      auditTraceId: params.traceId,
    },
  })

  return {
    grantId,
    artifactId: params.artifactId,
    workspaceId: params.workspaceId,
    action: params.action,
    issuedAt,
    expiresAt,
    auditTraceId: params.traceId,
  }
}

/**
 * 验证访问授权是否有效。
 *
 * 检查：
 * - grant 存在
 * - workspace 匹配
 * - actor 匹配
 * - action 匹配
 * - 未过期
 * - 未撤销
 * - 未消费（一次性）
 */
export async function validateAccessGrant(params: {
  grantId: string
  workspaceId: string
  actor: string
  action: ArtifactAccessAction
}): Promise<{ valid: boolean; denyReason?: string; artifactId?: string }> {
  const grant = await prisma.artifactAccessGrant.findUnique({
    where: { grantId: params.grantId },
  })

  if (!grant) {
    return { valid: false, denyReason: "GRANT_NOT_FOUND" }
  }

  if (grant.workspaceId !== params.workspaceId) {
    return { valid: false, denyReason: "GRANT_WORKSPACE_MISMATCH" }
  }

  if (grant.actor !== params.actor) {
    return { valid: false, denyReason: "GRANT_ACTOR_MISMATCH" }
  }

  if (grant.action !== params.action) {
    return { valid: false, denyReason: "GRANT_ACTION_MISMATCH" }
  }

  if (grant.status === "revoked") {
    return { valid: false, denyReason: "GRANT_REVOKED" }
  }

  if (grant.status === "consumed") {
    return { valid: false, denyReason: "GRANT_ALREADY_CONSUMED" }
  }

  if (grant.expiresAt.getTime() <= Date.now()) {
    return { valid: false, denyReason: "GRANT_EXPIRED" }
  }

  return { valid: true, artifactId: grant.artifactId }
}

/**
 * 消费访问授权（标记为已使用，一次性）。
 *
 * @deprecated 改用 {@link consumeAccessGrantAtomically}。
 * 旧版本仅在 DB 层标记 consumed，不与审计写入原子化；
 * 调用方容易通过 `.catch(() => {})` 静默吞错导致 grant 可被重放。
 */
export async function consumeAccessGrant(grantId: string): Promise<void> {
  await prisma.artifactAccessGrant.update({
    where: { grantId },
    data: {
      status: "consumed",
      consumedAt: new Date(),
    },
  })
}

/**
 * 消费访问授权 + 审计写入的原子化版本（C2 修复）。
 *
 * 安全设计：
 * - 使用 Prisma `$transaction` 把 "标记 grant 为 consumed" 与 "写入访问审计"
 *   放入同一事务。事务回滚时 grant 仍为 active，不会出现"已发字节但未消费"状态。
 * - `updateMany` + `where: { status: "active" }` 保证只有 active grant 能被消费，
 *   避免并发请求把已消费的 grant 再次标记。
 * - 返回结构化结果，调用方必须检查 `ok` 后再返回 bytes，否则返回 503 + critical 审计。
 *
 * @param grantId      要消费的 grant ID
 * @param auditContext 审计字段（actor/workspaceId/traceId/workflowRunId/artifactId）
 * @param auditDetail  审计 detail 文本
 * @returns `{ ok: true }` 或 `{ ok: false, reason }`
 */
export interface ConsumeGrantAuditContext {
  actor: string
  workspaceId: string
  artifactId: string
  traceId?: string
  workflowRunId?: string
}

export type ConsumeAccessGrantResult =
  | { ok: true; consumedAt: Date }
  | { ok: false; reason: "ALREADY_CONSUMED" | "NOT_FOUND" | "TX_FAILED" }

export async function consumeAccessGrantAtomically(
  grantId: string,
  auditCtx: ConsumeGrantAuditContext,
  auditDetail: string,
): Promise<ConsumeAccessGrantResult> {
  try {
    const consumedAt = new Date()
    const result = await prisma.$transaction(async (tx) => {
      // 1. 原子消费：仅当 status="active" 时更新
      const update = await tx.artifactAccessGrant.updateMany({
        where: { grantId, status: "active" },
        data: { status: "consumed", consumedAt },
      })
      if (update.count === 0) {
        // 可能已被并发消费或不存在 —— 查一下当前状态用于返回
        const current = await tx.artifactAccessGrant.findUnique({
          where: { grantId },
          select: { status: true },
        })
        if (!current) return { ok: false as const, reason: "NOT_FOUND" as const }
        return { ok: false as const, reason: "ALREADY_CONSUMED" as const }
      }

      // 2. 在同一事务内写入访问审计（与 writeAuditLog 字段一致）
      await tx.auditLog.create({
        data: {
          actor: auditCtx.actor,
          action: AuditAction.ARTIFACT_ACCESS_CONSUMED,
          targetType: "artifact",
          targetId: auditCtx.artifactId,
          detail: auditDetail,
          riskLevel: "high",
          workspaceId: auditCtx.workspaceId,
          status: "success",
          workflowRunId: auditCtx.workflowRunId ?? null,
          traceId: auditCtx.traceId ?? null,
          triggeredBy: "user",
        },
      })

      return { ok: true as const, consumedAt }
    })
    return result
  } catch (err) {
    logger.error("[ArtifactService] consumeAccessGrantAtomically 事务失败", {
      grantId,
      artifactId: auditCtx.artifactId,
      error: err instanceof Error ? err.message : String(err),
    })
    return { ok: false, reason: "TX_FAILED" }
  }
}

// ─── 5. 请求预览 / 下载（策略决策 + 审计 + 签发 grant）──────────────

/**
 * 请求预览 artifact。
 *
 * 流程：
 * 1. 查询 ArtifactRecord（workspace 隔离）
 * 2. 评估访问策略
 * 3. 写审计日志（granted / denied）
 * 4. 如果允许，签发一次性访问授权
 */
export async function requestPreview(params: {
  artifactId: string
  workspaceId: string
  actor?: string
  traceId?: string
}): Promise<{
  allowed: boolean
  denyReasonCode?: string
  denyMessage?: string
  requiresApproval?: boolean
  grant?: IssuedAccessGrant
}> {
  const actor = params.actor ?? (await actorFromSession())
  const traceId = params.traceId ?? `trace-${crypto.randomUUID()}`

  const record = await prisma.artifactRecord.findFirst({
    where: { artifactId: params.artifactId, workspaceId: params.workspaceId },
  })

  // workspace 隔离：跨 workspace 返回 404/非枚举性拒绝
  const workspaceMatch = !!record
  const sensitivity = record?.sensitivity ?? "internal"
  const status = record?.status ?? "pending"
  const mediaType = record?.mediaType ?? ""
  const previewKind = record?.previewKind ?? "none"

  const decision = evaluateAccessPolicy({
    artifactStatus: status,
    sensitivity,
    action: "preview",
    mediaType,
    previewKind,
    workspaceMatch,
  })

  // 写审计日志
  const auditRiskLevel = mapRiskLevelToAudit(decision.riskLevel)
  try {
    await writeAuditLog({
      actor,
      action: decision.allowed
        ? AuditAction.ARTIFACT_PREVIEW_GRANTED
        : AuditAction.ARTIFACT_PREVIEW_DENIED,
      targetType: "artifact",
      targetId: params.artifactId,
      workspaceId: params.workspaceId,
      riskLevel: auditRiskLevel,
      traceId,
      contextSnapshot: {
        action: "preview",
        allowed: decision.allowed,
        denyReasonCode: decision.denyReasonCode,
        sensitivity,
        artifactStatus: status,
      },
    })
  } catch {
    // 审计写入失败不阻断
  }

  if (!decision.allowed) {
    return {
      allowed: false,
      denyReasonCode: decision.denyReasonCode,
      denyMessage: decision.denyMessage,
      requiresApproval: decision.requiresApproval,
    }
  }

  // 签发一次性访问授权
  const grant = await issueAccessGrant({
    artifactId: params.artifactId,
    workspaceId: params.workspaceId,
    actor,
    action: "preview",
    traceId,
  })

  return { allowed: true, grant }
}

/**
 * 请求下载 artifact。
 *
 * 流程同 requestPreview，但 action="download"，审计动作不同。
 */
export async function requestDownload(params: {
  artifactId: string
  workspaceId: string
  actor?: string
  traceId?: string
  purpose?: string
}): Promise<{
  allowed: boolean
  denyReasonCode?: string
  denyMessage?: string
  requiresApproval?: boolean
  grant?: IssuedAccessGrant
}> {
  const actor = params.actor ?? (await actorFromSession())
  const traceId = params.traceId ?? `trace-${crypto.randomUUID()}`

  const record = await prisma.artifactRecord.findFirst({
    where: { artifactId: params.artifactId, workspaceId: params.workspaceId },
  })

  const workspaceMatch = !!record
  const sensitivity = record?.sensitivity ?? "internal"
  const status = record?.status ?? "pending"
  const mediaType = record?.mediaType ?? ""
  const previewKind = record?.previewKind ?? "none"

  const decision = evaluateAccessPolicy({
    artifactStatus: status,
    sensitivity,
    action: "download",
    mediaType,
    previewKind,
    workspaceMatch,
  })

  // 写审计日志
  const auditRiskLevel = mapRiskLevelToAudit(decision.riskLevel)
  try {
    await writeAuditLog({
      actor,
      action: decision.allowed
        ? AuditAction.ARTIFACT_DOWNLOAD_GRANTED
        : AuditAction.ARTIFACT_DOWNLOAD_DENIED,
      targetType: "artifact",
      targetId: params.artifactId,
      workspaceId: params.workspaceId,
      riskLevel: auditRiskLevel,
      traceId,
      contextSnapshot: {
        action: "download",
        allowed: decision.allowed,
        denyReasonCode: decision.denyReasonCode,
        sensitivity,
        artifactStatus: status,
        purpose: params.purpose,
      },
    })
  } catch {
    // 审计写入失败不阻断
  }

  if (!decision.allowed) {
    return {
      allowed: false,
      denyReasonCode: decision.denyReasonCode,
      denyMessage: decision.denyMessage,
      requiresApproval: decision.requiresApproval,
    }
  }

  // 签发一次性访问授权
  const grant = await issueAccessGrant({
    artifactId: params.artifactId,
    workspaceId: params.workspaceId,
    actor,
    action: "download",
    traceId,
  })

  return { allowed: true, grant }
}

// ─── 6. 隔离与过期 ──────────────────────────────────────────────────

/**
 * 隔离 artifact（hash 不匹配 / MIME 不匹配 / 安全事件）。
 *
 * 隔离后禁止所有预览和下载，写高风险审计。
 */
export async function quarantineArtifact(params: {
  artifactId: string
  workspaceId: string
  reason: string
  actor?: string
  traceId?: string
}): Promise<void> {
  const actor = params.actor ?? (await actorFromSession())
  const traceId = params.traceId ?? `trace-${crypto.randomUUID()}`

  await prisma.artifactRecord.updateMany({
    where: {
      artifactId: params.artifactId,
      workspaceId: params.workspaceId,
    },
    data: {
      status: "quarantined",
      auditTraceId: traceId,
    },
  })

  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ARTIFACT_QUARANTINED,
      targetType: "artifact",
      targetId: params.artifactId,
      workspaceId: params.workspaceId,
      riskLevel: "high", // AuditRiskLevel 不含 critical，映射为 high
      traceId,
      contextSnapshot: {
        reason: params.reason,
      },
    })
  } catch {
    // 审计写入失败不阻断
  }

  logger.warn("[artifact-service] Artifact 已隔离", {
    artifactId: params.artifactId,
    reason: params.reason,
  })
}

/**
 * 过期 artifact（retention 到期）。
 *
 * 过期后 storage bytes 被删除/封存，保留最小 metadata、receipt hash、audit trace。
 */
export async function expireArtifact(params: {
  artifactId: string
  workspaceId: string
  actor?: string
  traceId?: string
}): Promise<void> {
  const actor = params.actor ?? "system"
  const traceId = params.traceId ?? `trace-${crypto.randomUUID()}`

  await prisma.artifactRecord.updateMany({
    where: {
      artifactId: params.artifactId,
      workspaceId: params.workspaceId,
    },
    data: {
      status: "expired",
      auditTraceId: traceId,
    },
  })

  try {
    await writeAuditLog({
      actor,
      action: AuditAction.ARTIFACT_EXPIRED,
      targetType: "artifact",
      targetId: params.artifactId,
      workspaceId: params.workspaceId,
      riskLevel: "medium",
      traceId,
    })
  } catch {
    // 审计写入失败不阻断
  }

  logger.info("[artifact-service] Artifact 已过期", {
    artifactId: params.artifactId,
  })
}

// ─── 7. 完整性校验记录 ──────────────────────────────────────────────

/**
 * 记录完整性校验结果。
 *
 * 用于 hash 校验、quarantine 决策和审计追溯。
 */
export async function recordIntegrityCheck(params: {
  artifactId: string
  workspaceId: string
  expectedSha256: string
  actualSha256: string
  verified: boolean
  checkReason: string
  traceId?: string
}): Promise<void> {
  const traceId = params.traceId ?? `trace-${crypto.randomUUID()}`

  await prisma.artifactIntegrityCheck.create({
    data: {
      artifactId: params.artifactId,
      workspaceId: params.workspaceId,
      expectedSha256: params.expectedSha256,
      actualSha256: params.actualSha256,
      verified: params.verified,
      checkedAt: new Date(),
      checkReason: params.checkReason,
      auditTraceId: traceId,
    },
  })

  // 如果校验失败，自动隔离并写审计
  if (!params.verified) {
    await quarantineArtifact({
      artifactId: params.artifactId,
      workspaceId: params.workspaceId,
      reason: `Integrity check failed: expected ${params.expectedSha256.slice(0, 12)}... but got ${params.actualSha256.slice(0, 12)}...`,
      traceId,
    })

    try {
      await writeAuditLog({
        actor: "system",
        action: AuditAction.ARTIFACT_INTEGRITY_FAILED,
        targetType: "artifact",
        targetId: params.artifactId,
        workspaceId: params.workspaceId,
        riskLevel: "high", // AuditRiskLevel 不含 critical，映射为 high
        traceId,
        contextSnapshot: {
          expectedSha256Prefix: params.expectedSha256.slice(0, 12),
          actualSha256Prefix: params.actualSha256.slice(0, 12),
          checkReason: params.checkReason,
        },
      })
    } catch {
      // 审计写入失败不阻断
    }
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 将策略风险等级映射为审计 riskLevel */
function mapRiskLevelToAudit(risk: string): AuditRiskLevel {
  switch (risk) {
    case "low":
      return "low"
    case "medium":
      return "medium"
    case "high":
      return "high"
    case "critical":
      return "high" // AuditRiskLevel 不含 critical，映射为 high
    default:
      return "medium"
  }
}
