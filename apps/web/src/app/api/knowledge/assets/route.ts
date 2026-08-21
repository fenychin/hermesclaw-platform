/**
 * POST /api/knowledge/assets —— 登记文本资产（ingest）
 *
 * 支持两种输入：
 * - multipart/form-data：file 字段上传文本文件（.txt/.md/.json 等），其余字段用 form 字段
 * - application/json：content 内嵌文本（KB-1 原始路径）
 * 解析后走同一 ingest 逻辑，审计入 AuditLog。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { contentDigest, getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const store = getKnowledgeStore(ctx.workspaceId)
    const assets = store.listAssets(ctx.workspaceId)
    return successResponse({ assets: assets.map((a) => store.serializeAsset(a)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("GET /api/knowledge/assets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

/** 从请求解析 upload 字段（multipart 或 json），返回统一结构。 */
async function parseAssetInput(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") ?? ""
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData()
    const file = form.get("file")
    let content = ""
    let mimeType = "text/plain"
    let title = "未命名资产"
    if (file && file instanceof File) {
      content = await file.text()
      mimeType = file.type || "text/plain"
      title = file.name || title
    }
    const out: Record<string, unknown> = {
      content,
      mimeType,
      title: form.get("title") ? String(form.get("title")) : title,
      kind: form.get("kind") ? String(form.get("kind")) : "document",
      businessDomain: form.get("businessDomain") ? String(form.get("businessDomain")) : "general",
      sensitivity: form.get("sensitivity") ? String(form.get("sensitivity")) : "internal",
      retentionPolicyId: form.get("retentionPolicyId") ? String(form.get("retentionPolicyId")) : "default-retention",
      aclVersion: form.get("aclVersion") ? String(form.get("aclVersion")) : "1.0.0",
      scanProfile: form.get("scanProfile") ? String(form.get("scanProfile")) : "standard",
      publishMode: form.get("publishMode") ? String(form.get("publishMode")) : "approval_required",
    }
    const principalsRaw = form.get("principals")
    if (principalsRaw) {
      out.principals = String(principalsRaw).split(",").map((s) => s.trim()).filter(Boolean)
    }
    return out
  }
  return (await request.json()) as Record<string, unknown>
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()

    const body = await parseAssetInput(request)
    const content = typeof body.content === "string" ? body.content : ""
    if (!content.trim()) {
      return errorResponse("知识内容不能为空", 400)
    }

    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const tenantId = ctx.workspaceId
    const workflowRunId = typeof body.workflowRunId === "string" ? body.workflowRunId : "kb1-direct"
    const taskId = typeof body.taskId === "string" ? body.taskId : `kb1-ingest-${Date.now()}`
    const auditTraceId = typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-${taskId}`

    const { asset, version } = await store.ingest(
      {
        taskId,
        workflowRunId,
        tenantId,
        actor: { type: "user", id: actor, roles: [String(ctx.role)] },
        auditTraceId,
        content,
        asset: {
          kind: (body.kind as "document") ?? "document",
          source: "upload",
          contentDigest: contentDigest(content),
          mimeType: typeof body.mimeType === "string" ? body.mimeType : "text/plain",
          title: typeof body.title === "string" ? body.title : "未命名资产",
          businessDomain: typeof body.businessDomain === "string" ? body.businessDomain : "general",
          sensitivity: (body.sensitivity as "internal") ?? "internal",
          retentionPolicyId: typeof body.retentionPolicyId === "string" ? body.retentionPolicyId : "default-retention",
        },
        accessPolicy: {
          aclVersion: typeof body.aclVersion === "string" ? body.aclVersion : "1.0.0",
          principals:
            Array.isArray(body.principals) && body.principals.length > 0
              ? (body.principals as string[])
              : [actor],
        },
        ingestPolicy: {
          requestedBy: actor,
          scanProfile: (body.scanProfile as "standard") ?? "standard",
          publishMode: (body.publishMode as "approval_required") ?? "approval_required",
        },
      },
      { actorId: actor, workflowRunId },
    )

    return successResponse(
      {
        assetId: asset.assetId,
        assetVersionId: version.assetVersionId,
        status: asset.status,
        sensitivity: asset.sensitivity,
        contentDigest: version.contentDigest,
        riskFlags: version.riskFlags,
        tenantId: asset.tenantId,
        auditTraceId,
      },
      201,
    )
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/assets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
