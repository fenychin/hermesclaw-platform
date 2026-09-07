import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { rollbackPack, PackInstallationNotFoundError, PackRollbackTargetInvalidError } from "@/lib/server/industry-pack-loader"
import { clearCache } from "@orrix/agent-os/sdk"
import type { WorkspaceContext } from "@/lib/workspace"

export const POST = withRBAC<RouteContext<{ packId: string }>>(
  async (req: Request, ctx: WorkspaceContext, routeCtx: RouteContext<{ packId: string }>) => {
    const { packId } = await routeCtx.params

    let body: Record<string, unknown> = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }

    const targetVersion: string | undefined =
      typeof body.targetVersion === "string" ? body.targetVersion : undefined
    const operatorId: string | undefined =
      typeof body.operatorId === "string" ? body.operatorId : undefined

    // P2-3：高危操作确认机制
    // 方案 A（env token）：若配置了 INDUSTRY_PACK_ROLLBACK_TOKEN，则要求 body.confirmationToken 与之一致
    // 方案 B（confirm 信号）：若未配置 env token，则要求 body.confirm === true（依赖 RBAC ADMIN + 前端二次确认弹窗 + 高危审计）
    // 这样前端无需硬编码 token，env 配置时优先使用更严格的 token 校验
    const INDUSTRY_ROLLBACK_TOKEN = process.env["INDUSTRY_PACK_ROLLBACK_TOKEN"] ?? ""
    const confirmationToken =
      typeof body.confirmationToken === "string" ? body.confirmationToken : ""
    const confirmSignal = body.confirm === true

    const confirmed = INDUSTRY_ROLLBACK_TOKEN
      ? confirmationToken === INDUSTRY_ROLLBACK_TOKEN
      : confirmSignal

    if (!confirmed) {
      return ApiResponse.error(
        INDUSTRY_ROLLBACK_TOKEN
          ? "行业包回滚属高危操作，请携带正确的 confirmationToken。该操作将废弃当前版本能力并恢复上一版本。"
          : "行业包回滚属高危操作，请通过前端二次确认弹窗发起（body.confirm=true）。该操作将废弃当前版本能力并恢复上一版本。",
        409
      )
    }

    try {
      // 清除 SDK 缓存以读取目标版本的 manifest
      clearCache(packId)

      const result = await rollbackPack(
        packId,
        ctx.workspaceId,
        operatorId || ctx.userId || "system",
        targetVersion
      )

      return ApiResponse.ok({
        packId,
        rolledBackFrom: result.previousInstallation.packVersion,
        rolledBackTo: result.restoredInstallation.packVersion,
        previousStatus: result.previousInstallation.status,
        restoredStatus: result.restoredInstallation.status,
        rolledBackAt: new Date().toISOString(),
        message: `行业包 ${packId} 已从 v${result.previousInstallation.packVersion} 回滚到 v${result.restoredInstallation.packVersion}`
      })
    } catch (error) {
      if (error instanceof PackInstallationNotFoundError) {
        return ApiResponse.error(error.message, 404)
      }
      // P0-4 修复：回滚目标版本状态非法（仅允许 deprecated）→ 400 客户端参数错误
      if (error instanceof PackRollbackTargetInvalidError) {
        return ApiResponse.error(error.message, 400)
      }
      const msg = error instanceof Error ? error.message : "回滚失败"
      return ApiResponse.error(msg, 500)
    }
  },
  "ADMIN"
)
