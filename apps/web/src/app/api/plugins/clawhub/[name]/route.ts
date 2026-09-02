/**
 * DELETE /api/plugins/clawhub/[name]
 * 卸载单个 clawhub 技能（软删除 + 所有权校验 + 审计），
 * 业务逻辑见 lib/server/clawhub-market.ts。
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { handleClawhubUninstall } from "@/lib/server/clawhub-market"

/** 从 ctx 或 URL 解析动态路由 name（withRBAC 包装下 params 可能是 Promise） */
async function resolveName(request: Request, ctx: WorkspaceContext): Promise<string> {
  const params = (ctx as unknown as { params?: Promise<{ name: string }> | { name: string } })
    .params
  const resolved = params instanceof Promise ? await params : params
  return (
    resolved?.name ??
    decodeURIComponent(new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "")
  )
}

export const DELETE = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const name = await resolveName(request, ctx)
    if (!name) return ApiResponse.error("缺少技能名", 400)
    return handleClawhubUninstall(ctx.workspaceId, name)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "卸载 clawhub 技能失败",
      500
    )
  }
}, "MEMBER")
