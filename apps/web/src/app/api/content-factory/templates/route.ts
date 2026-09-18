/**
 * Template Collection API —— GET（列表）/ POST（创建）
 *
 * Prompt 2（M2-A 创意模板合同层）：
 * - GET：Pack/类别/渠道/状态筛选（渠道走 Json array_contains），默认只返回未归档
 * - POST：ADMIN 及以上；合同四列结构化校验（非法拒绝入库）；绑定当前 workspace；GROWTH_TEMPLATE_CREATE 审计
 */
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  listTemplates,
  createTemplate,
  createTemplateSchema,
} from "@/lib/server/content-factory/template-service"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const params = new URL(request.url).searchParams
  const rows = await listTemplates(ctx.workspaceId, {
    includeArchived: params.get("includeArchived") === "true",
    category: params.get("category") ?? undefined,
    packId: params.get("packId") ?? undefined,
    channel: params.get("channel") ?? undefined,
    status: params.get("status") ?? undefined,
  })
  return successResponse(rows)
}, "VIEWER")

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)

  const parsed = createTemplateSchema.safeParse(rawBody)
  if (!parsed.success) {
    return errorResponse(
      `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      400,
    )
  }

  const row = await createTemplate(ctx.workspaceId, parsed.data)

  await recordContentFactoryAudit({
    workspaceId: ctx.workspaceId,
    actorId: ctx.userId ?? "unknown",
    action: AuditAction.GROWTH_TEMPLATE_CREATE,
    entityType: "creativeTemplate",
    entityId: row.id,
    keyInput: { code: row.code, name: row.name, category: row.category },
    metadata: { source: "api", version: row.version, status: row.status },
  })

  return successResponse(row, 201)
}, "ADMIN")
