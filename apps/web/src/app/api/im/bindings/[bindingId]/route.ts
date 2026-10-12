import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { revokeUserBinding } from "@/lib/server/im/binding-codes"

interface RouteContext {
  params: Promise<{ bindingId: string }>
}

export async function DELETE(request: Request, ctx: RouteContext) {
  try {
    const ws = await buildWorkspaceContext(request)
    requireWritable(ws.role)
    if (!ws.userId) {
      return errorResponse("当前会话缺少用户身份，无法吊销绑定", 400)
    }
    const { bindingId } = await ctx.params
    // 仅允许吊销自己的绑定（跨用户吊销走管理端能力，后续阶段开放）
    const revoked = await revokeUserBinding(ws.workspaceId, bindingId, ws.userId)
    if (!revoked) {
      return errorResponse("绑定不存在或已吊销", 404)
    }

    const actor = await actorFromSession()
    await writeAuditLog({
      actor,
      action: "im.binding.revoked",
      targetType: "ImUserBinding",
      targetId: bindingId,
      detail: "吊销 IM 账号绑定",
      riskLevel: "medium",
      workspaceId: ws.workspaceId,
    }).catch((err) => {
      logger.error("[im/bindings] 吊销绑定审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ revoked: true })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/bindings] DELETE 吊销绑定失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
