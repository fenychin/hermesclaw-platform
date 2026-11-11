/**
 * POST /api/im/channels/whatsapp/logout
 *
 * 解除 WhatsApp 个人号绑定（OpenClaw Gateway `channels.logout`）。
 *
 * 语义：
 * - 网关侧清除 WhatsApp Web 凭据，手机「已链接的设备」同步消失；
 * - 本工作区的 ImChannelAccount 行一并删除（卡片回到「未接入」）；
 * - force=true（仅 ADMIN/OWNER）：跨工作区清理所有 WhatsApp 个人入口行，
 *   用于「账号被旧工作区占用、当前工作区无解绑按钮」的恢复场景；
 * - 不可逆：再次接入必须重新扫码 → 请求体必须显式 { confirm: true }。
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { errorResponse, successResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, ForbiddenError, requireWritable } from "@/lib/workspace"
import { actorFromSession, writeAuditLog } from "@/lib/server/audit"
import {
  logoutWhatsApp,
  whatsAppQrHttpStatus,
  WhatsAppQrUnavailableError,
} from "@/lib/server/im/whatsapp-qr-login"

const BodySchema = z.object({
  confirm: z.literal(true, { message: "解绑属不可逆动作，必须传 confirm=true" }),
  /** 跨工作区强制解绑（仅 ADMIN/OWNER） */
  force: z.boolean().optional().default(false),
})

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const parsed = BodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message ?? "缺少 confirm=true", 400)
    }

    const isAdmin = ctx.role === "ADMIN" || ctx.role === "OWNER"
    const force = parsed.data.force === true
    if (force && !isAdmin) {
      return errorResponse("跨工作区强制断开仅限 ADMIN / OWNER 操作", 403)
    }

    // 单部署只有一个 WhatsApp 个人号：先盘点所有工作区的账号行。
    // - 本工作区有行且无外部行：普通成员可解绑自己的账号；
    // - 存在外部行 / 本工作区无行（网关仍 linked）：必须管理员 force，避免
    //   普通成员把其他工作区的全局账号踢下线。
    const rows = await prisma.imChannelAccount.findMany({
      where: { channel: "whatsapp", purpose: "personal" },
      select: { id: true, workspaceId: true },
    })
    const ownRow = rows.find((row) => row.workspaceId === ctx.workspaceId) ?? null
    const foreignRows = rows.filter((row) => row.workspaceId !== ctx.workspaceId)
    if (!force) {
      if (foreignRows.length > 0) {
        return errorResponse(
          "该 WhatsApp 账号属于其他工作区：普通解绑会留下外部账号行，请由 ADMIN/OWNER 使用「强制断开」（force=true）清理后再扫码",
          403,
        )
      }
      if (!ownRow && !isAdmin) {
        return errorResponse("当前工作区未持有该 WhatsApp 账号，只有管理员可解除全局绑定", 403)
      }
    }

    await logoutWhatsApp()

    const rowsToDelete = force ? rows : ownRow ? [ownRow] : []
    const actor = await actorFromSession().catch(() => "unknown")
    for (const row of rowsToDelete) {
      await prisma.imChannelAccount.delete({ where: { id: row.id } }).catch((err) => {
        logger.warn("[im/channels/whatsapp/logout] 删除账号行失败（继续）", {
          accountId: row.id,
          workspaceId: row.workspaceId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
      await writeAuditLog({
        actor,
        action: "im.channel.deleted",
        targetType: "ImChannelAccount",
        targetId: row.id,
        detail: force
          ? `WhatsApp 个人号已强制解绑（跨工作区清理；原工作区 ${row.workspaceId}；网关凭据清除，手机端已链接设备同步移除）`
          : "WhatsApp 个人号已解绑（网关凭据清除，手机端已链接设备同步移除）",
        riskLevel: force ? "high" : "medium",
        workspaceId: row.workspaceId,
        contextSnapshot: {
          channel: "whatsapp",
          action: force ? "qr.logout.force" : "qr.logout",
          requestedFromWorkspaceId: ctx.workspaceId,
          cleanedWorkspaces: rowsToDelete.map((r) => r.workspaceId),
        },
      }).catch(() => {})
    }

    return successResponse({
      loggedOut: true,
      force,
      cleanedRows: rowsToDelete.length,
      cleanedWorkspaces: rowsToDelete.map((row) => row.workspaceId),
    })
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
