/**
 * POST /api/plugins/clawhub/install
 * 安装单个 ClawHub 插件（市场通道）：L2 自动化门禁 + 审计 + 错误码映射，
 * 业务逻辑见 lib/server/clawhub-market.ts。
 *
 * 请求体：
 *   { name: string, confirm?: boolean }                        — 本地 runtime 清单内安装
 *   { name: string, confirm?: boolean, fromRepo: { ref } }     — 从 ClawHub 仓库直装（@owner/slug）
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { handleClawhubInstall } from "@/lib/server/clawhub-market"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const name = String(body?.name || "").trim()
    if (!name) return ApiResponse.error("缺少插件名 name", 400)

    // 仓库直装通道：ref 必须形如 @owner/slug
    const fromRepoRaw = body?.fromRepo as { ref?: unknown } | null | undefined
    const ref = String(fromRepoRaw?.ref ?? "").trim()
    const fromRepo =
      fromRepoRaw && ref ? { ref: ref.startsWith("@") ? ref : `@${ref}` } : null
    if (fromRepoRaw && !fromRepo) {
      return ApiResponse.error("仓库安装需提供有效的 ref（@owner/slug）", 400)
    }

    return handleClawhubInstall(ctx.workspaceId, name, body?.confirm === true, fromRepo)
  } catch (error) {
    return ApiResponse.error(
      error instanceof Error ? error.message : "安装 ClawHub 插件失败",
      500
    )
  }
}, "MEMBER")
