/**
 * POST /api/im/channels/whatsapp/logout
 *
 * 解除 WhatsApp 个人号绑定（OpenClaw Gateway `channels.logout`）。
 *
 * 语义：
 * - 网关侧清除 WhatsApp Web 凭据，手机「已链接的设备」同步消失；
 * - 本工作区的 ImChannelAccount 行一并删除（卡片回到「未接入」）；
 * - 不可逆：再次接入必须重新扫码 → 请求体必须显式 { confirm: true }。
 */
import { z } from "zod"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, ForbiddenError, requireWritable } from "@/lib/workspace"
import { actorFromSession, writeAuditLog } from "@/lib/server/audit"
import { deleteChannelAccount, getChannelAccount } from "@/lib/server/im/channel-accounts"
import {
  logoutWhatsApp,
  whatsAppQrHttpStatus,
  WhatsAppQrUnavailableError,
} from "@/lib/server/im/whatsapp-qr-login"

const BodySchema = z.object({
  confirm: z.literal(true, { message: "解绑属不可逆动作，必须传 confirm=true" }),
})

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const parsed = BodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message ?? "缺少 confirm=true", 400)
    }

    await logoutWhatsApp()

    const existing = await getChannelAccount(ctx.workspaceId, "whatsapp", "personal")
    if (existing) {
      await deleteChannelAccount(ctx.workspaceId, "whatsapp", "personal")
      await writeAuditLog({
        actor: await actorFromSession().catch(() => "unknown"),
        action: "im.channel.deleted",
        targetType: "ImChannelAccount",
        targetId: existing.id,
        detail: "WhatsApp 个人号已解绑（网关凭据清除，手机端已链接设备同步移除）",
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: { channel: "whatsapp", action: "qr.logout" },
      }).catch(() => {})
    }

    return successResponse({ loggedOut: true })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof WhatsAppQrUnavailableError) {
      logger.warn("[im/channels/whatsapp/logout] 解绑失败", { reason: e.reason, error: e.message })
      // 结构化 reason：前端区分「缺 Token / 网关不可达 / 插件缺失 / 权限」
      return Response.json(
        { success: false, error: e.message, reason: e.reason },
        { status: whatsAppQrHttpStatus(e.reason) },
      )
    }
    logger.error("[im/channels/whatsapp/logout] 未预期错误", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
