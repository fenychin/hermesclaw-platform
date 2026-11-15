/**
 * GET  /api/im/channels/whatsapp/status  —— 读取绑定状态（只读）
 * POST /api/im/channels/whatsapp/status  —— 状态对账（网关已连、本工作区无账号行时补写）
 *
 * GET：
 * - link：来自网关 channels.status（linked/connected/phone）
 * - account：本工作区 ImChannelAccount（可能为 null）
 * 网关不可达时 readWhatsAppLinkState 内部降级为 linked=false，不返回 5xx
 * （页面其余渠道不应因 WhatsApp 单点故障整体报错）。
 *
 * POST：仅 linked=true 时执行与扫码成功相同的幂等落库（含跨工作区 409 检查），
 * 用于「先在网关侧完成过绑定、升级后才打开本页」的对账场景。
 */
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import {
  buildWorkspaceContext,
  ForbiddenError,
  UnauthorizedError,
  requireWritable,
} from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { getChannelAccount, ChannelPurposeError } from "@/lib/server/im/channel-accounts"
import {
  ensureWhatsAppAccountLinked,
  WhatsAppWorkspaceConflictError,
} from "@/lib/server/im/whatsapp-account-link"
import { readWhatsAppLinkState } from "@/lib/server/im/whatsapp-qr-login"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const link = await readWhatsAppLinkState()
    const account = await getChannelAccount(ctx.workspaceId, "whatsapp", "personal")
    return successResponse({ link, account })
  } catch (e) {
    if (e instanceof UnauthorizedError) return errorResponse(e.message, 401)
    logger.error("[im/channels/whatsapp/status] 读取状态失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const link = await readWhatsAppLinkState()
    if (!link.linked) {
      return errorResponse("网关侧尚未建立 WhatsApp 绑定，无法对账", 409)
    }
    const account = await ensureWhatsAppAccountLinked({
      workspaceId: ctx.workspaceId,
      actor: await actorFromSession().catch(() => "unknown"),
      phone: link.phone,
      accountId: link.accountId,
      source: "status.reconcile",
    })
    return successResponse({ link, account, reconciled: true })
  } catch (e) {
    if (e instanceof UnauthorizedError) return errorResponse(e.message, 401)
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof WhatsAppWorkspaceConflictError) return errorResponse(e.message, 409)
    if (e instanceof ChannelPurposeError) return errorResponse(e.message, 409)
    logger.error("[im/channels/whatsapp/status] 对账失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
