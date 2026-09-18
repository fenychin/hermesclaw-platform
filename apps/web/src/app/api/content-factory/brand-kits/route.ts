/**
 * BrandKit Collection API —— GET（列表）/ POST（创建）
 *
 * Prompt 1（M1 品牌上下文层）：
 * - GET：默认只返回未归档 BrandKit，强制 workspaceId 隔离（includeArchived=true 显式穿透）
 * - POST：ADMIN 及以上可创建；name 必填；绑定当前 workspace；GROWTH_BRANDKIT_CREATE 审计
 * - 校验：createBrandKitSchema（服务层共享 schema，路由薄壳）
 */
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { recordContentFactoryAudit } from "@/lib/server/content-factory/audit"
import {
  listBrandKits,
  createBrandKit,
  createBrandKitSchema,
} from "@/lib/server/content-factory/brand-service"

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const includeArchived =
    new URL(request.url).searchParams.get("includeArchived") === "true"
  const rows = await listBrandKits(ctx.workspaceId, { includeArchived })
  return successResponse(rows)
}, "VIEWER")

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)

  const parsed = createBrandKitSchema.safeParse(rawBody)
  if (!parsed.success) {
    return errorResponse(
      `参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      400,
    )
  }

  const row = await createBrandKit(ctx.workspaceId, parsed.data)

  await recordContentFactoryAudit({
    workspaceId: ctx.workspaceId,
    actorId: ctx.userId ?? "unknown",
    action: AuditAction.GROWTH_BRANDKIT_CREATE,
    entityType: "brandKit",
    entityId: row.id,
    keyInput: { name: row.name, defaultLocale: row.defaultLocale ?? null },
    metadata: { source: "api", version: row.version },
  })

  return successResponse(row, 201)
}, "ADMIN")
