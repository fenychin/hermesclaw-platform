import { z } from "zod"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  ImChannelSchema,
  getChannelAccount,
  updateChannelAccount,
  deleteChannelAccount,
} from "@/lib/server/im/channel-accounts"

const PatchChannelSchema = z
  .object({
    displayName: z.string().min(1).max(100).nullish(),
    enabled: z.boolean().optional(),
  })
  .refine((data) => data.displayName !== undefined || data.enabled !== undefined, {
    message: "至少提供 displayName 或 enabled 之一",
  })

interface Params {
  channel: string
}

export async function GET(
  request: Request,
  ctx: { params: Promise<Params> }
) {
  try {
    const wsCtx = await buildWorkspaceContext(request)
    const { channel } = await ctx.params
    const parsedChannel = ImChannelSchema.safeParse(channel)
    if (!parsedChannel.success) return errorResponse(`不支持的渠道: ${channel}`, 404)
    const account = await getChannelAccount(wsCtx.workspaceId, parsedChannel.data)
    if (!account) return errorResponse("渠道账号不存在", 404)
    return successResponse({ channel: account })
  } catch (e) {
    logger.error("[im/channels/[channel]] GET 获取渠道详情失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}

export async function PATCH(
  request: Request,
  ctx: { params: Promise<Params> }
) {
  try {
    const wsCtx = await buildWorkspaceContext(request); requireWritable(wsCtx.role)
    const actor = await actorFromSession()
    const { channel } = await ctx.params
    const parsedChannel = ImChannelSchema.safeParse(channel)
    if (!parsedChannel.success) return errorResponse(`不支持的渠道: ${channel}`, 404)
    const parsed = PatchChannelSchema.safeParse(await request.json())
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return errorResponse(`请求参数不合法: ${issue?.message ?? "校验失败"}`, 400)
    }
    const account = await updateChannelAccount(wsCtx.workspaceId, parsedChannel.data, {
      displayName: parsed.data.displayName ?? undefined,
      enabled: parsed.data.enabled,
    })
    if (!account) return errorResponse("渠道账号不存在", 404)

    await writeAuditLog({
      actor,
      action: "im.channel.updated",
      targetType: "ImChannelAccount",
      targetId: account.id,
      detail: `更新 IM 渠道 ${account.channel}: enabled=${account.enabled}`,
      riskLevel: "low",
      workspaceId: wsCtx.workspaceId,
    }).catch((err) => {
      logger.error("[im/channels/[channel]] im.channel.updated 审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ channel: account })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/channels/[channel]] PATCH 更新渠道失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}

export async function DELETE(
  request: Request,
  ctx: { params: Promise<Params> }
) {
  try {
    const wsCtx = await buildWorkspaceContext(request); requireWritable(wsCtx.role)
    const actor = await actorFromSession()
    const { channel } = await ctx.params
    const parsedChannel = ImChannelSchema.safeParse(channel)
    if (!parsedChannel.success) return errorResponse(`不支持的渠道: ${channel}`, 404)
    const existing = await getChannelAccount(wsCtx.workspaceId, parsedChannel.data)
    if (!existing) return errorResponse("渠道账号不存在", 404)
    const deleted = await deleteChannelAccount(wsCtx.workspaceId, parsedChannel.data)
    if (!deleted) return errorResponse("渠道账号删除失败", 500)

    await writeAuditLog({
      actor,
      action: "im.channel.deleted",
      targetType: "ImChannelAccount",
      targetId: existing.id,
      detail: `删除 IM 渠道账号: ${existing.channel}`,
      riskLevel: "medium",
      workspaceId: wsCtx.workspaceId,
    }).catch((err) => {
      logger.error("[im/channels/[channel]] im.channel.deleted 审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ deleted: true, channel: existing.channel })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[im/channels/[channel]] DELETE 删除渠道失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
