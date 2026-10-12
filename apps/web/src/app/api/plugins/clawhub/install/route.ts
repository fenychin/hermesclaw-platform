/**
 * POST /api/plugins/clawhub/install
 * 按需安装单个 clawhub 技能（市场通道）：L2 自动化门禁 + 审计 + 错误码映射，
 * 业务逻辑见 lib/server/clawhub-market.ts。请求体：{ name: string, confirm?: boolean }。
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { handleClawhubInstall } from "@/lib/server/clawhub-market"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const name = String(body?.name || "").trim()
    if (!name) return ApiResponse.error("缺少技能名 name", 400)

    return handleClawhubInstall(ctx.workspaceId, name, body?.confirm === true)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "安装 clawhub 技能失败",
      500
    )
  }
}, "MEMBER")
