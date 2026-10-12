import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { createBindingCode, listUserBindings } from "@/lib/server/im/binding-codes"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    if (!ctx.userId) {
      return errorResponse("当前会话缺少用户身份，无法查询绑定", 400)
    }
    const bindings = await listUserBindings(ctx.workspaceId, ctx.userId)
    return successResponse({ bindings })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/bindings] GET 查询绑定列表失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    if (!ctx.userId) {
      return errorResponse("当前会话缺少用户身份，无法生成绑定码", 400)
    }
    const { binding, bindCode, reused } = await createBindingCode({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      workspaceRole: ctx.role,
    })

    const actor = await actorFromSession()
    await writeAuditLog({
      actor,
      action: "im.binding.code_created",
      targetType: "ImUserBinding",
      targetId: binding.id,
      detail: `生成 IM 绑定码（${reused ? "复用未过期码" : "新建"}，10 分钟内有效）`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[im/bindings] 绑定码审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ binding, bindCode, reused }, reused ? 200 : 201)
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/bindings] POST 生成绑定码失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
