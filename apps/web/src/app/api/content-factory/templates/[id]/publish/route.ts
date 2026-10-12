/**
 * Template Publish API —— POST（状态机 draft -> published）
 *
 * Prompt 2（M2-A 创意模板合同层）：
 * - 仅 draft 可发布；发布前库内合同 JSON 终校验（缺槽位 400 拒绝发布）；
 *   expectedVersion 乐观锁（错误版本 409）；版本随发布递增；GROWTH_TEMPLATE_PUBLISH 审计
 */
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import { publishTemplate } from "@/lib/server/content-factory/template-service"

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const rawBody = (await request.json().catch(() => null)) as
      | { expectedVersion?: number }
      | null
    if (rawBody !== null && typeof rawBody !== "object") {
      return errorResponse("请求体无效", 400)
    }
    const expectedVersion =
      rawBody && typeof rawBody.expectedVersion === "number" && Number.isInteger(rawBody.expectedVersion) && rawBody.expectedVersion > 0
        ? rawBody.expectedVersion
        : undefined

    const row = await publishTemplate(ctx.workspaceId, id, expectedVersion)

    await recordContentFactoryAudit({
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId ?? "unknown",
      action: AuditAction.GROWTH_TEMPLATE_PUBLISH,
      entityType: "creativeTemplate",
      entityId: id,
      keyInput: { code: row.code, name: row.name, version: row.version },
      metadata: { source: "api", status: row.status },
      riskLevel: "medium",
    })

    return successResponse(row)
  },
  "ADMIN",
)
