/**
 * GET /api/plugins/clawhub
 * Clawhub 技能市场清单：Runtime join DB 安装状态，Runtime 不可用时降级
 * DB 清单 + degraded 标记。业务逻辑见 lib/server/clawhub-market.ts。
 *
 * 门禁：withRBAC('VIEWER')（只读）。
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { handleClawhubList } from "@/lib/server/clawhub-market"

export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  return handleClawhubList(ctx.workspaceId)
}, "VIEWER")
