/**
 * GET /api/artifacts/[artifactId]/preview-content
 *
 * PR-4C: 受控预览内容端点
 *
 * 安全边界（用户规范 §C PR-4C + §L）：
 * - 必须携带有效 preview grantId（由 POST /preview 签发）
 * - grant 验证：workspace + actor + action=preview + 有效期 + 未消费
 * - 通过 storage adapter 读取字节（不暴露 storageRef）
 * - 按格式安全渲染（image / csv table / html sandbox / pdf / metadata-only）
 * - HTML 预览通过 sandbox iframe + 严格 CSP（不渲染到 DOM）
 * - Office/ZIP/未知 MIME 返回 metadata_only（不在浏览器端解析）
 *
 * 审计语义：
 * - grant 验证失败 → artifact.access.denied
 * - storage 读取失败 → artifact.access.denied（grant 未消费）
 * - 渲染失败 → artifact.access.denied（grant 未消费）
 * - 成功 → artifact.access.consumed（preview grant 消费）
 *
 * 归属：Hermes Control Kernel（grant 验证 + 审计 + 受控预览返回）
 */
import { NextRequest, NextResponse } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { errorResponse } from "@/lib/api-utils"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@hermesclaw/event-contracts"
import {
  validateAccessGrant,
  consumeAccessGrant,
} from "@/lib/server/artifact-service"
import {
  createLocalFilesystemAdapter,
  renderPreview,
  PreviewRenderError,
  isOfficeDocument,
  isDangerousMime,
} from "@hermesclaw/openclaw-adapter"

const DEFAULT_STORAGE_ROOT = process.env.OPENCLAW_ARTIFACT_STORAGE_ROOT ?? "/tmp/openclaw-artifacts"

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ artifactId: string }> },
) {
  const ctx = await buildWorkspaceContext(request as unknown as Request)
  const { artifactId } = await params

  // 安全核查 2：grantId 从请求头获取（不写入 query string，避免落入访问日志/浏览器历史/Referer）
  const grantId = request.headers.get("x-preview-grant")
  if (!grantId) {
    return errorResponse("Missing grantId", 400)
  }

  // 1. 验证 grant（workspace + actor + action=preview + 有效期 + 未消费）
  const grantValidation = await validateAccessGrant({
    grantId,
    workspaceId: ctx.workspaceId,
    actor: ctx.userId ?? "unknown",
    action: "preview",
  })

  if (!grantValidation.valid) {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `preview grant validation failed: ${grantValidation.denyReason ?? "unknown"}`,
      riskLevel: "medium",
      triggeredBy: "user",
      contextSnapshot: { grantId, denyReason: grantValidation.denyReason, action: "preview" },
    }).catch(() => {})

    return errorResponse("Preview grant invalid or expired", 403)
  }

  // 2. Grant 绑定核查：grant.artifactId 必须匹配路由参数
  if (grantValidation.artifactId !== artifactId) {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: "preview grant artifactId mismatch",
      riskLevel: "high",
      triggeredBy: "user",
      contextSnapshot: {
        grantId,
        denyReason: "GRANT_ARTIFACT_MISMATCH",
        grantArtifactId: grantValidation.artifactId,
      },
    }).catch(() => {})

    return errorResponse("Preview grant invalid or expired", 403)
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
      previewKind: true,
      status: true,
      taskId: true,
      workflowRunId: true,
      auditTraceId: true,
    },
  })

  if (!record) {
    return errorResponse("Artifact not found", 404)
  }

  // 4. 状态检查：只有 ready 可以预览
  if (record.status !== "ready") {
    return errorResponse("Artifact not ready for preview", 409)
  }

  // 5. 格式白名单检查：Office/危险 MIME 不支持预览
  if (isOfficeDocument(record.mediaType) || isDangerousMime(record.mediaType)) {
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `preview not supported for mime: ${record.mediaType}`,
      riskLevel: "low",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: { mediaType: record.mediaType, reason: "UNSUPPORTED_PREVIEW_MIME" },
    }).catch(() => {})

    return errorResponse("Preview not supported for this file type", 415)
  }

  // 6. 通过 storage adapter 读取字节（不暴露 storageRef）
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
      detail: "preview storage read failed",
      riskLevel: "high",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: { grantId, failureStage: "storage_read", action: "preview" },
    }).catch(() => {})

    return errorResponse("Artifact storage unavailable", 503)
  }

  // 7. 按格式安全渲染
  const previewKind = record.previewKind as "image" | "pdf" | "html_sandbox" | "table" | "none"
  if (previewKind === "none") {
    return errorResponse("Preview not available for this artifact", 404)
  }

  let renderResult
  try {
    renderResult = renderPreview({
      bytes,
      mediaType: record.mediaType,
      previewKind: previewKind as "image" | "pdf" | "html_sandbox" | "table",
      workspaceId: ctx.workspaceId,
      artifactId,
      grantId,
    })
  } catch (error) {
    const code = error instanceof PreviewRenderError ? error.code : "RENDER_FAILED"
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: AuditAction.ARTIFACT_ACCESS_DENIED,
      targetType: "artifact",
      targetId: artifactId,
      workspaceId: ctx.workspaceId,
      detail: `preview render failed: ${code}`,
      riskLevel: "medium",
      workflowRunId: record.workflowRunId ?? undefined,
      traceId: record.auditTraceId ?? undefined,
      triggeredBy: "system",
      contextSnapshot: { grantId, renderErrorCode: code, action: "preview" },
    }).catch(() => {})

    return errorResponse(`Preview render failed: ${code}`, 422)
  }

  // 8. 消费 grant（一次性）—— 仅在渲染成功后
  await consumeAccessGrant(grantId).catch(() => {})

  // 9. 审计：preview consumed
  await writeAuditLog({
    actor: ctx.userId ?? "unknown",
    action: AuditAction.ARTIFACT_ACCESS_CONSUMED,
    targetType: "artifact",
    targetId: artifactId,
    workspaceId: ctx.workspaceId,
    detail: `preview grant consumed, kind=${renderResult.kind}`,
    riskLevel: "medium",
    workflowRunId: record.workflowRunId ?? undefined,
    traceId: record.auditTraceId ?? undefined,
    triggeredBy: "user",
    contextSnapshot: {
      grantId,
      action: "preview",
      previewKind: renderResult.kind,
      byteSize: bytes.length,
      sha256Prefix: record.sha256.slice(0, 12),
    },
  }).catch(() => {})

  // 10. 构造响应（按 contentType 返回不同格式）
  const headers = new Headers(renderResult.httpHeaders)
  headers.set("Content-Type", renderResult.httpContentType)
  headers.set("X-Artifact-Id", artifactId)
  headers.set("X-Preview-Kind", renderResult.kind)
  headers.set("X-Sha256-Prefix", record.sha256.slice(0, 12))

  if (renderResult.meta?.truncated) {
    headers.set("X-Preview-Truncated", "true")
  }
  if (renderResult.meta?.rowCount !== undefined) {
    headers.set("X-Preview-Row-Count", String(renderResult.meta.rowCount))
  }
  if (renderResult.meta?.columnCount !== undefined) {
    headers.set("X-Preview-Column-Count", String(renderResult.meta.columnCount))
  }

  // CSV table → JSON
  if (renderResult.contentType === "csv_table_json") {
    const jsonPayload = JSON.stringify(renderResult.payload)
    return new NextResponse(jsonPayload, { status: 200, headers })
  }

  // metadata_only → JSON
  if (renderResult.contentType === "metadata_only") {
    return new NextResponse(
      JSON.stringify({ preview: "not_available", reason: "metadata_only" }),
      { status: 200, headers },
    )
  }

  // image_bytes / pdf_bytes / html_sandbox_payload → 字节流
  // 修复：html_sandbox_payload 的 payload 是 string（已注入 CSP meta 的 HTML），
  // 而 image_bytes / pdf_bytes 的 payload 是 Buffer。
  // new Uint8Array(string) 在 V8 中返回空数组（length=0），导致 Content-Length
  // 与实际 body 不匹配，浏览器抛 "Failed to fetch"（连接挂起等待未到达的字节）。
  // 必须将 string 显式转为 Buffer 再构造 Uint8Array。
  const payloadBytes =
    typeof renderResult.payload === "string"
      ? Buffer.from(renderResult.payload, "utf-8")
      : (renderResult.payload as Buffer)
  headers.set("Content-Length", String(payloadBytes.length))
  return new NextResponse(new Uint8Array(payloadBytes), { status: 200, headers })
}
