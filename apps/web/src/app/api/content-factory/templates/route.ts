/**
 * Template Collection API —— GET（列表）/ POST（创建）
 *
 * Prompt 2（M2-A 创意模板合同层）：
 * - GET：Pack/类别/渠道/状态筛选（渠道走 Json array_contains），默认只返回未归档；
 *   2026-10-07 收紧为仅全局管理员（营销工作室 /growth 未上线，模板资产暂不对普通用户曝光，
 *   与 /growth layout 服务端门禁同款 requireGlobalAdmin 判定）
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
// 2026-10-06：首启系统模板种子（工作区模板数为 0 时按 industry-packs YAML
// 事实源幂等 upsert；此前种子只跑 prisma seed 的 ws-admin，真实工作区列表为空）
import { ensureContentFactoryTemplatesSeeded } from "@/lib/server/content-factory/template-seed-ensure"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const params = new URL(request.url).searchParams
  // 首启 fallback：空工作区先种系统模板（fail-open，不阻断列表）
  await ensureContentFactoryTemplatesSeeded(ctx.workspaceId)
  const rows = await listTemplates(ctx.workspaceId, {
    includeArchived: params.get("includeArchived") === "true",
    category: params.get("category") ?? undefined,
    packId: params.get("packId") ?? undefined,
    channel: params.get("channel") ?? undefined,
    status: params.get("status") ?? undefined,
  })
  return successResponse(rows)
}, "ADMIN", { requireGlobalAdmin: true })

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
