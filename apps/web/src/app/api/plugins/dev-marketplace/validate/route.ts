/**
 * POST /api/plugins/dev-marketplace/validate
 * 校验 dev 市场插件（plugin.json 清单 + SKILL.md frontmatter 一致性）。
 * 请求体：{ id: string } → 校验报告 { id, valid, errors[], warnings[] }
 */
import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { validateDevPlugin } from "@/lib/server/dev-marketplace"

export const POST = withRBAC(async (request: Request, _ctx: WorkspaceContext) => {
  try {
    const body = await request.json().catch(() => null)
    const id = String(body?.id || "")
    if (!id) return ApiResponse.error("缺少插件 id", 400)
    const report = validateDevPlugin(id)
    return ApiResponse.ok({ report })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "校验失败", 500)
  }
}, "MEMBER")
