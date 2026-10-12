import { withRBAC } from "@/lib/server/api-handler"; import type { RouteContext } from "@/lib/server/api-handler"
import { checkConfirmValue } from "@/lib/server/guardrail"; import { retryFailedRollback, formatRollbackError } from "@/lib/server/rollback"

export const POST = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeContext: RouteContext<{ id: string }>) => {
    try {
      const { id } = await routeContext.params; if (!id) return Response.json({ success: false, error: "缺少回滚记录ID" }, { status: 400 })
      let body: { confirm?: unknown } = {}; try { body = await request.json() } catch {}
      const confirmResult = await checkConfirmValue(body.confirm, "重试回滚属于高危变更，需要二次确认")
      if (!confirmResult.ok) return confirmResult.response
      // P1 租户隔离修复（2026-09-03）：按 ctx.workspaceId 归属校验（retryFailedRollback 内部 fail-closed）。
      // actor 一律取会话身份（confirmResult.actor），不再接受请求体 retriedBy 署名。
      const rollback = await retryFailedRollback(id, confirmResult.actor || "system", ctx.workspaceId)
      return Response.json({ success: true, data: rollback })
    } catch (error) { return formatRollbackError(error) }
  },
  "ADMIN"
)
