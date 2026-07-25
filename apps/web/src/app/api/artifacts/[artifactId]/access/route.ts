/**
 * POST /api/artifacts/[artifactId]/access
 *
 * PR-4B: 受控访问端点 —— 消费一次性 grant，返回实际 artifact 字节。
 *
 * 安全边界（用户规范 §F + §G + §L）：
 * - 必须携带有效 grantId（由 preview/download 请求签发）
 * - grant 绑定核查：artifactId + workspaceId + actor + action + status + expiry
 * - grant 消费时机：仅在 storage bytes 成功读取且 SHA-256 验证通过后才消费
 *   （storage 故障或 hash mismatch 不耗尽 grant）
 * - 通过 storage adapter 读取字节，绝不暴露 storageRef / 公开 URL
 * - 返回 Content-Type + Content-Disposition + 字节流
 *
 * 审计语义（PR-4B 修正）：
 * - grant 验证失败 → artifact.access.denied（不混淆为 download.denied）
 * - storage 读取失败 → artifact.access.denied（grant 未消费）
 * - hash 不匹配 → artifact.access.integrity_failed（grant 未消费，触发 quarantine）
 * - 成功消费 → artifact.access.consumed（不再记为 download.granted）
 *
 * 归属：Hermes Control Kernel（grant 验证 + 审计 + 受控字节返回）
 * 注意：OpenClaw 是唯一存储执行层，本端点通过 storage adapter 间接读取
 */
import { NextRequest, NextResponse } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { errorResponse } from "@/lib/api-utils"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import {
  validateAccessGrant,
  consumeAccessGrantAtomically,
  recordIntegrityCheck,
  quarantineArtifact,
} from "@/lib/server/artifact-service"
import { createLocalFilesystemAdapter } from "@hermesclaw/openclaw-adapter"
import { computeSha256 } from "@hermesclaw/openclaw-adapter"

const DEFAULT_STORAGE_ROOT = process.env.OPENCLAW_ARTIFACT_STORAGE_ROOT ?? "/tmp/openclaw-artifacts"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ artifactId: string }> },
) {
  const ctx = await buildWorkspaceContext(request as unknown as Request)
  const { artifactId } = await params

  // 解析 grantId 和请求的 action
  // R9 修复：默认 deny —— body 解析失败或 action 字段缺失/非法时返回 400，
  // 不再静默赋予 download 权限（最小权限原则）。
  let grantId: string | undefined
  let requestedAction: "preview" | "download" | undefined
  try {
    const body = await request.json()
    grantId = typeof body?.grantId === "string" ? body.grantId : undefined
    if (body?.action === "preview" || body?.action === "download") {
      requestedAction = body.action
    }
  } catch {
    // body 为空或非 JSON —— requestedAction 保持 undefined，下方会拒绝
  }

  if (!grantId) {
    return errorResponse("Missing grantId", 400)
  }

  // R9 修复：要求显式 action 字段 —— 未指定或非法值时拒绝（最小权限）
  if (requestedAction === undefined) {
    return errorResponse(
      "Missing or invalid 'action' field (must be 'preview' or 'download')",
      400,
    )
  }

  // 1. 验证 grant（workspace + actor + action + 有效期 + 未消费 + artifactId 绑定）
  const grantValidation = await validateAccessGrant({
    grantId,
    workspaceId: ctx.workspaceId,
    actor: ctx.userId ?? "unknown",
    action: requestedAction,
  })

  if (!grantValidation.valid) {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `grant validation failed: ${grantValidation.denyReason ?? "unknown"}`,
      riskLevel: "high",
      triggeredBy: "user",
      contextSnapshot: { grantId, denyReason: grantValidation.denyReason },
    }).catch(() => {})

    return errorResponse("Access grant invalid or expired", 403)
  }

  // 2. Grant 绑定核查：grant.artifactId 必须匹配路由参数 artifactId
  if (grantValidation.artifactId !== artifactId) {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: "grant artifactId mismatch",
      riskLevel: "high",
      triggeredBy: "user",
      contextSnapshot: {
        grantId,
        denyReason: "GRANT_ARTIFACT_MISMATCH",
        grantArtifactId: grantValidation.artifactId,
      },
    }).catch(() => {})

    return errorResponse("Access grant invalid or expired", 403)
  }

  // 3. 查询 artifact 记录（workspace 隔离）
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
      storageRef: true, // 仅服务端用于读取字节，绝不返回给客户端
      status: true,
      taskId: true,
      workflowRunId: true,
      auditTraceId: true,
    },
  })

  if (!record) {
    return errorResponse("Artifact not found", 404)
  }

  // 4. 状态检查：只有 ready 可以访问字节
  if (record.status !== "ready") {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `artifact not ready: status=${record.status}`,
      riskLevel: "medium",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "user",
      contextSnapshot: { grantId, artifactStatus: record.status },
    }).catch(() => {})

    return errorResponse("Artifact not ready for access", 409)
  }

  // 5. 通过 storage adapter 读取字节（不暴露 storageRef）
  // 注意：storage 读取失败不消费 grant（用户可稍后重试）
  const storageAdapter = createLocalFilesystemAdapter({
    baseDir: DEFAULT_STORAGE_ROOT,
  })

  let bytes: Buffer
  try {
    bytes = await storageAdapter.read(record.storageRef, ctx.workspaceId)
  } catch {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: "storage retrieve failed",
      riskLevel: "high",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: { grantId, failureStage: "storage_retrieve" },
    }).catch(() => {})

    return errorResponse("Artifact storage unavailable", 503)
  }

  // 6. 完整性校验：重新计算 SHA-256，与记录比对
  // 注意：hash 不匹配不消费 grant（因为是安全事件，不是用户过错）
  const actualSha256 = computeSha256(bytes)
  const expectedSha256 = record.sha256
  const integrityVerified = actualSha256 === expectedSha256

  // 记录完整性检查（失败时自动隔离）
  await recordIntegrityCheck({
    artifactId,
    workspaceId: ctx.workspaceId,
    expectedSha256,
    actualSha256,
    verified: integrityVerified,
    checkReason: "access-control-integrity-verification",
    traceId: record.auditTraceId ?? undefined,
  }).catch(() => {})

  if (!integrityVerified) {
    // hash 不匹配 → 立即隔离，禁止访问，不消费 grant
    await quarantineArtifact({
      artifactId,
      workspaceId: ctx.workspaceId,
      reason: "INTEGRITY_HASH_MISMATCH_ON_ACCESS",
      actor: ctx.userId,
      traceId: record.auditTraceId ?? undefined,
    }).catch(() => {})

    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_INTEGRITY_FAILED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `hash mismatch: expected=${expectedSha256.slice(0, 12)}, actual=${actualSha256.slice(0, 12)}`,
      riskLevel: "high",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: {
        grantId,
        expectedSha256Prefix: expectedSha256.slice(0, 12),
        actualSha256Prefix: actualSha256.slice(0, 12),
      },
    }).catch(() => {})

    return errorResponse("Artifact integrity check failed", 422)
  }

  // 7. 原子消费 grant + 写审计（C2 修复）。
  //    必须在返回 bytes 之前完成。事务失败时返回 503 + critical 审计，
  //    防止"已发字节但 grant 仍为 active"导致同一 grant 可被重放。
  const consumeResult = await consumeAccessGrantAtomically(
    grantId,
    {
      actor: ctx.userId ?? "unknown",
      workspaceId: ctx.workspaceId,
      artifactId,
      traceId: record.auditTraceId ?? undefined,
      workflowRunId: record.workflowRunId ?? undefined,
    },
    `grant consumed, action=${requestedAction}, bytes=${bytes.length}`,
  )

  if (!consumeResult.ok) {
    // 消费失败 —— 不能返回 bytes，记录 critical 审计并返回 503
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_INTEGRITY_FAILED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `grant consume failed: reason=${consumeResult.reason}, grantId=${grantId.slice(0, 8)}`,
      riskLevel: "high",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: {
        grantId,
        consumeFailReason: consumeResult.reason,
        action: requestedAction,
        byteSize: bytes.length,
        sha256Prefix: expectedSha256.slice(0, 12),
      },
    }).catch(() => {})
    return errorResponse(
      "Grant consumption failed; access denied to prevent grant replay",
      503,
    )
  }

  // 8. 返回字节流（Content-Disposition: attachment 触发下载）
  const headers = new Headers()
  headers.set("Content-Type", record.mediaType || "application/octet-stream")
  headers.set(
    "Content-Disposition",
    `attachment; filename="${encodeURIComponent(record.displayName || artifactId)}"`,
  )
  headers.set("Content-Length", String(bytes.length))
  headers.set("X-Artifact-Id", artifactId)
  headers.set("X-Sha256-Prefix", expectedSha256.slice(0, 12))

  return new NextResponse(new Uint8Array(bytes), { status: 200, headers })
}
