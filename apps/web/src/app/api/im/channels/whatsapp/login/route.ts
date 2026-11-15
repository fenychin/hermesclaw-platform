/**
 * POST /api/im/channels/whatsapp/login
 *
 * 发起 WhatsApp 个人号扫码登录（OpenClaw Gateway `web.login.start`）。
 * 返回二维码 PNG data URL；前端渲染为 <img>，用户用手机 WhatsApp 扫码。
 *
 * 请求体：{ force?: boolean }
 * - force=true：先解除既有绑定再生成新码（会踢掉当前已链接设备，前端须二次确认）
 *
 * 权限：工作区可写角色（MEMBER 及以上）。绑定成功的治理审计在
 * `/login/wait`（扫码真正完成时）写入；本路由不写审计，避免「每次打开弹窗
 * 都记一条发起扫码」的噪声。
 */
import { z } from "zod"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, ForbiddenError, requireWritable } from "@/lib/workspace"
import {
  startWhatsAppQrLogin,
  whatsAppQrHttpStatus,
  WhatsAppQrUnavailableError,
} from "@/lib/server/im/whatsapp-qr-login"

const BodySchema = z
  .object({
    force: z.boolean().optional(),
  })
  .optional()

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const raw = await request.json().catch(() => null)
    const parsed = BodySchema.safeParse(raw ?? undefined)
    if (!parsed.success) return errorResponse("请求参数不合法：force 必须为布尔值", 400)
    const force = parsed.data?.force === true

    const result = await startWhatsAppQrLogin({ force })

    return successResponse({
      qrDataUrl: result.qrDataUrl,
      message: result.message,
      alreadyLinked: result.alreadyLinked,
      connected: result.connected,
    })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof WhatsAppQrUnavailableError) {
      logger.warn("[im/channels/whatsapp/login] 扫码发起失败", { reason: e.reason, error: e.message })
      // 2026-11-10：附带结构化 reason，前端据此展示可执行的运维指引
      //（此前只有字符串，UI 无法区分「缺 Token / 网关不可达 / 插件缺失」）
      return Response.json(
        { success: false, error: e.message, reason: e.reason },
        { status: whatsAppQrHttpStatus(e.reason) },
      )
    }
    logger.error("[im/channels/whatsapp/login] 未预期错误", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
