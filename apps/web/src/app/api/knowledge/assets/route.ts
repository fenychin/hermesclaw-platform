/**
 * POST /api/knowledge/assets —— 登记文本资产（ingest）
 *
 * KB-1 只做认知型能力，不触发外部写动作。资产内容经请求体 JSON 内嵌（KB-1
 * 不实现文件上传），解析分块后登记到内存 store，审计入 AuditLog。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { contentDigest, getKnowledgeStore } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const store = getKnowledgeStore(ctx.workspaceId)
    const assets = store.listAssets(ctx.workspaceId)
    return successResponse({ assets: assets.map((a) => store.serializeAsset(a)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("GET /api/knowledge/assets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()

    const body = (await request.json()) as Record<string, unknown>
    const content = typeof body.content === "string" ? body.content : ""
    if (!content.trim()) {
      return errorResponse("知识内容不能为空", 400)
    }

    const store = getKnowledgeStore(ctx.workspaceId)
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
