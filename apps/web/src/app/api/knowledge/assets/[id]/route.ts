/**
 * GET /api/knowledge/assets/[id] —— 单条资产（详情面板 + 编辑前置数据）
 * PATCH /api/knowledge/assets/[id] —— 更新元数据（title / businessDomain / sensitivity / aclVersion / metadata）
 *   内容不可变（KB-1 版本模型）；改内容请走 ingest 新建版本。
 *   写 `knowledge.asset.update` 审计。
 * DELETE /api/knowledge/assets/[id] —— 软撤销（调 store.revoke，写审计）
 *   不真删文件、不真删版本：保留审计链 + 不可变版本语义。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: Request, ctx: RouteContext) {
  try {
    const { id } = await ctx.params
    const ws = await buildWorkspaceContext(_request)
    await ensureKnowledgeRestored(ws.workspaceId)
    const store = getKnowledgeStore(ws.workspaceId)
    const asset = store.getAsset(id, ws.workspaceId)
    if (!asset) return errorResponse("资产不存在", 404)
    return successResponse({ asset: store.serializeAsset(asset) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/assets/[id] 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}

export async function PATCH(request: Request, ctx: RouteContext) {
  try {
    const { id } = await ctx.params
    const ws = await buildWorkspaceContext(request)
    requireWritable(ws.role)
    const actor = await actorFromSession()
    await ensureKnowledgeRestored(ws.workspaceId)

    let body: Record<string, unknown>
    try {
      body = (await request.json()) as Record<string, unknown>
    } catch {
      return errorResponse("请求体必须为 JSON", 400)
    }

    const allowedFields = new Set(["title", "businessDomain", "sensitivity", "aclVersion", "metadata"])
    const patch: Record<string, unknown> = {}
    for (const k of allowedFields) {
      if (k in body) patch[k] = body[k]
    }
    if (Object.keys(patch).length === 0) {
      return errorResponse("无任何可更新字段（仅支持 title/businessDomain/sensitivity/aclVersion/metadata）", 400)
    }
    if (patch.sensitivity && !["public", "internal", "confidential", "restricted"].includes(String(patch.sensitivity))) {
      return errorResponse("sensitivity 非法", 400)
    }
    if (patch.metadata !== undefined && (typeof patch.metadata !== "object" || Array.isArray(patch.metadata))) {
      return errorResponse("metadata 必须为对象", 400)
    }

    const store = getKnowledgeStore(ws.workspaceId)
    const taskId = `kb1-update-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const auditTraceId = `trace-${taskId}`

    const existing = store.getAsset(id, ws.workspaceId)
    if (!existing) return errorResponse("资产不存在", 404)
    const asset = await store.updateAssetMeta(
      id,
      {
        title: typeof patch.title === "string" ? patch.title : undefined,
        businessDomain: typeof patch.businessDomain === "string" ? patch.businessDomain : undefined,
        sensitivity:
          typeof patch.sensitivity === "string" ? (patch.sensitivity as "public" | "internal" | "confidential" | "restricted") : undefined,
        aclVersion: typeof patch.aclVersion === "string" ? patch.aclVersion : undefined,
        metadata:
          patch.metadata && typeof patch.metadata === "object" && !Array.isArray(patch.metadata)
            ? (patch.metadata as Record<string, unknown>)
            : undefined,
      },
      {
        tenantId: ws.workspaceId,
        actorId: actor,
        workflowRunId: "kb1-direct",
        auditTraceId,
        taskId,
      },
    )
    return successResponse({ asset: store.serializeAsset(asset), auditTraceId })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("PATCH /api/knowledge/assets/[id] 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}

export async function DELETE(request: Request, ctx: RouteContext) {
  try {
    const { id } = await ctx.params
    const ws = await buildWorkspaceContext(request)
    requireWritable(ws.role)
    const actor = await actorFromSession()
    await ensureKnowledgeRestored(ws.workspaceId)

    const store = getKnowledgeStore(ws.workspaceId)
    const taskId = `kb1-revoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const auditTraceId = `trace-${taskId}`

    const existing = store.getAsset(id, ws.workspaceId)
    if (!existing) return errorResponse("资产不存在", 404)
    const asset = await store.revoke(id, {
      tenantId: ws.workspaceId,
      actorId: actor,
      workflowRunId: "kb1-direct",
      auditTraceId,
      taskId,
    })
    return successResponse({ asset: store.serializeAsset(asset), auditTraceId })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("DELETE /api/knowledge/assets/[id] 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}
