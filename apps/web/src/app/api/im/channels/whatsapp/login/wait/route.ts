/**
 * POST /api/im/channels/whatsapp/login/wait
 *
 * 长轮询等待扫码结果（OpenClaw Gateway `web.login.wait`）。
 * - connected=true：二维码已被手机确认，网关完成凭据落盘并拉起 WhatsApp 会话；
 *   本路由同步把 ImChannelAccount 落库（purpose=personal、ingressMode=gateway、
 *   phone 自动回填），使用户点开页面即可看到「已连接」。
 * - qrDataUrl 非空：二维码轮换，前端替换图片继续等待。
 * - 其余：超时未扫，前端继续下一轮（不报错）。
 *
 * 请求体：{ currentQrDataUrl?: string, timeoutMs?: number }
 */
import { z } from "zod"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, ForbiddenError, requireWritable } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { ChannelPurposeError } from "@/lib/server/im/channel-accounts"
import {
  ensureWhatsAppAccountLinked,
  WhatsAppWorkspaceConflictError,
} from "@/lib/server/im/whatsapp-account-link"
import {
  readWhatsAppLinkState,
  waitWhatsAppQrLogin,
  whatsAppQrHttpStatus,
  WhatsAppQrUnavailableError,
} from "@/lib/server/im/whatsapp-qr-login"

const BodySchema = z.object({
  currentQrDataUrl: z
    .string()
    .max(16384)
    .regex(/^data:image\/png;base64,/, "currentQrDataUrl 必须是 PNG data URL")
    .optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
})

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const parsed = BodySchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {
      return errorResponse(`请求参数不合法：${parsed.error.issues[0]?.message ?? "校验失败"}`, 400)
    }

    const result = await waitWhatsAppQrLogin({
      currentQrDataUrl: parsed.data.currentQrDataUrl,
      timeoutMs: parsed.data.timeoutMs,
    })

    if (!result.connected) {
      return successResponse({
        connected: false,
        qrDataUrl: result.qrDataUrl,
        message: result.message,
        account: null,
      })
    }

    // ── 已连接：落库账号行（跨工作区冲突 → 409） ───────────────────────
    const state = await readWhatsAppLinkState()
    const account = await ensureWhatsAppAccountLinked({
      workspaceId: ctx.workspaceId,
      actor: await actorFromSession().catch(() => "unknown"),
      phone: state.phone,
      accountId: state.accountId,
      source: "qr.login.wait",
    })

    return successResponse({
      connected: true,
      qrDataUrl: null,
      message: result.message || "WhatsApp 已连接",
      account,
      link: state,
    })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof WhatsAppWorkspaceConflictError) return errorResponse(e.message, 409)
    if (e instanceof ChannelPurposeError) return errorResponse(e.message, 409)
    if (e instanceof WhatsAppQrUnavailableError) {
      logger.warn("[im/channels/whatsapp/login/wait] 扫码等待失败", {
        reason: e.reason,
        error: e.message,
      })
      // 结构化 reason：前端区分「缺 Token / 网关不可达 / 插件缺失 / 权限」
      return Response.json(
        { success: false, error: e.message, reason: e.reason },
        { status: whatsAppQrHttpStatus(e.reason) },
      )
    }
    logger.error("[im/channels/whatsapp/login/wait] 未预期错误", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
