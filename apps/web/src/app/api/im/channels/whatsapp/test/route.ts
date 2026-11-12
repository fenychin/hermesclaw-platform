/**
 * POST /api/im/channels/whatsapp/test
 *
 * 发送一条 WhatsApp 测试消息，验证「扫码已连接」之外的真实出站链路。
 *
 * 背景（2026-11-12 用户投诉）：设置页扫码显示「已连接」，但自动化/项目空间
 * 收不到任何消息。扫码只能证明网关侧 Baileys 会话在线，不能证明 Hermes 的
 * 出站/入站可用。本路由让管理员在不触发任务的前提下验证 WS `send` 链路。
 *
 * 请求体：{ to?: string }
 * - to 省略时使用网关回读的已绑定手机号（发给自己，WhatsApp「Message yourself」）
 * - to 必须是 E.164（可带 +）
 */
import { z } from "zod"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, ForbiddenError, requireWritable } from "@/lib/workspace"
import { sendChannelReply } from "@/lib/server/im/outbound"
import { readWhatsAppLinkState } from "@/lib/server/im/whatsapp-qr-login"

const BodySchema = z
  .object({
    to: z.string().min(1).max(32).optional(),
  })
  .optional()

function normalizeE164(raw: string): string | null {
  const compact = raw.replace(/[\s()-]/g, "")
  if (!/^\+?[1-9]\d{6,14}$/.test(compact)) return null
  return compact.startsWith("+") ? compact : `+${compact}`
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const parsed = BodySchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) return errorResponse("请求参数不合法", 400)

    let target = parsed.data?.to?.trim() || null
    if (!target) {
      const link = await readWhatsAppLinkState()
      target = link.phone
    }
    if (!target) {
      return errorResponse(
        "未指定测试接收号码，且网关未回读已绑定手机号。请填写 E.164 号码（如 +8613800000000）",
        400,
      )
    }
    const to = normalizeE164(target)
    if (!to) return errorResponse("测试接收号码必须是 E.164 格式（如 +8613800000000）", 400)

    const text = `【ORRIX】WhatsApp 链路测试：如果你收到这条消息，说明扫码绑定与出站发送均已打通。时间 ${new Date().toISOString()}`
    const result = await sendChannelReply({
      channel: "whatsapp",
      credentials: {},
      receiveIdType: "chat_id",
      target: to,
      text,
    })

    if (!result.ok) {
      logger.warn("[im/channels/whatsapp/test] 测试消息发送失败", {
        workspaceId: ctx.workspaceId,
        target: to,
        error: result.error,
      })
      return errorResponse(result.error ?? "WhatsApp 测试消息发送失败", 502)
    }

    return successResponse({ sent: true, to })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/channels/whatsapp/test] 未预期错误", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
