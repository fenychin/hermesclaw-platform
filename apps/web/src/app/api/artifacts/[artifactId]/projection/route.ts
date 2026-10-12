/**
 * GET /api/artifacts/[artifactId]/projection
 *
 * PR-4B: 返回单个 artifact 的对话投影 block。
 *
 * 安全边界（用户规范 §D + §L）：
 * - workspace 隔离：跨 workspace 返回 404（非枚举性拒绝，不泄露存在性）
 * - storageRef 绝不输出（Prisma select 中已排除）
 * - 完整 sha256 绝不输出，只暴露 sha256Prefix（前 12 位）
 * - 审计：projection read 记录
 *
 * 归属：Hermes Control Kernel（控制域生成投影）
 */
import { NextRequest } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { toSha256Prefix, type ArtifactBlock } from "@orrix/agent-os/event-contracts"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ artifactId: string }> },
) {
  const ctx = await buildWorkspaceContext(_request as unknown as Request)
  const { artifactId } = await params

  // workspace 隔离查询：跨 workspace 返回 null → 404
  const record = await prisma.artifactRecord.findFirst({
    where: {
      artifactId,
      workspaceId: ctx.workspaceId,
    },
    select: {
      artifactId: true,
      displayName: true,
      mediaType: true,
      byteSize: true,
      sha256: true,
      previewKind: true,
      sensitivity: true,
      status: true,
      taskId: true,
      workflowRunId: true,
      receiptId: true,
      automationLevel: true,
      riskLevel: true,
      approvalStatus: true,
      auditTraceId: true,
      failureReasonCode: true,
      // 明确不查询：storageRef（不透明内部引用，绝不进对话投影）
    },
  })

  if (!record) {
    // 跨 workspace 非枚举性拒绝：返回 404，不泄露存在性
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_PROJECTION_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: "projection: artifact not found or workspace mismatch",
      riskLevel: "medium",
      triggeredBy: "user",
      contextSnapshot: { reasonCode: "WORKSPACE_SCOPE_MISMATCH" },
    }).catch(() => {})

    return errorResponse("Artifact not found", 404)
  }

  // 组装 ArtifactBlock（严格只暴露允许字段）
  const block = buildArtifactBlock(record)

  // 审计：projection read（R1 修复 — 使用 AuditAction 枚举，不再自由拼接字符串）
  await writeAuditLog({
    actor: ctx.userId ?? "unknown",
    action: AuditAction.ARTIFACT_PROJECTION_READ,
    targetType: "artifact",
    targetId: artifactId,
    workspaceId: ctx.workspaceId,
    detail: `status=${record.status},sha256Prefix=${block.file.sha256Prefix}`,
    riskLevel: "low",
    workflowRunId: record.workflowRunId ?? undefined,
    traceId: record.auditTraceId ?? undefined,
    triggeredBy: "user",
  }).catch(() => {})

  return successResponse({ block })
}

/**
 * 从 ArtifactRecord 构建 ArtifactBlock（严格映射，不泄露禁止字段）
 */
function buildArtifactBlock(record: {
  artifactId: string
  displayName: string
  mediaType: string
  byteSize: number
  sha256: string
  previewKind: string
  sensitivity: string
  status: string
  taskId: string
  workflowRunId: string
  receiptId: string
  automationLevel: string
  riskLevel: string
  approvalStatus: string
  auditTraceId: string
  failureReasonCode: string | null
}): ArtifactBlock {
  const status = mapStatus(record.status)
  const previewKind = mapPreviewKind(record.previewKind)
  const receiptStatus = deriveReceiptStatus(record.receiptId, record.status)
  const actions = deriveActions(record.status, record.approvalStatus, record.previewKind)

  return {
    kind: "artifact",
    artifactId: record.artifactId,
    title: record.displayName || "未命名产物",
    file: {
      name: record.displayName || "unnamed",
      mediaType: record.mediaType || "application/octet-stream",
      byteSize: record.byteSize,
      sha256Prefix: toSha256Prefix(record.sha256), // 只暴露前 12 位
    },
    status,
    preview: {
      available: previewKind !== "none" && status === "ready",
      kind: previewKind,
    },
    provenance: {
      taskId: record.taskId,
      workflowRunId: record.workflowRunId,
      receiptStatus,
    },
    governance: {
      automationLevel: record.automationLevel as ArtifactBlock["governance"]["automationLevel"],
      riskLevel: record.riskLevel as ArtifactBlock["governance"]["riskLevel"],
      approvalStatus: record.approvalStatus as ArtifactBlock["governance"]["approvalStatus"],
      auditTraceId: record.auditTraceId || "",
    },
    actions,
  }
}

function mapStatus(status: string): ArtifactBlock["status"] {
  switch (status) {
    case "pending": return "pending"
    case "ready": return "ready"
    case "failed": return "failed"
    case "expired": return "expired"
    case "quarantined": return "quarantined"
    default: return "pending"
  }
}

function mapPreviewKind(kind: string): ArtifactBlock["preview"]["kind"] {
  switch (kind) {
    case "none": return "none"
    case "image": return "image"
    case "pdf": return "pdf"
    case "html_sandbox": return "html_sandbox"
    case "table": return "table"
    default: return "none"
  }
}

function deriveReceiptStatus(
  receiptId: string,
  status: string,
): ArtifactBlock["provenance"]["receiptStatus"] {
  if (!receiptId) return "missing"
  if (status === "ready") return "complete"
  return "partial"
}

function deriveActions(
  status: string,
  approvalStatus: string,
  previewKind: string,
): ArtifactBlock["actions"] {
  if (status !== "ready") {
    return { canPreview: false, canDownload: false, requiresApproval: false }
  }
  const requiresApproval =
    approvalStatus === "pending" || approvalStatus === "expired"
  if (requiresApproval) {
    return { canPreview: false, canDownload: false, requiresApproval: true }
  }
  return {
    canPreview: previewKind !== "none",
    canDownload: true,
    requiresApproval: false,
  }
}
