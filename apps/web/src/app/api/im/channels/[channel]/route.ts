import { z } from "zod"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  ImChannelSchema,
  ImChannelPurposeSchema,
  DEFAULT_CHANNEL_PURPOSE,
  ChannelPurposeError,
  getChannelAccount,
  getChannelAccountWithCredentials,
  updateChannelAccount,
  deleteChannelAccount,
  decryptChannelCredentials,
} from "@/lib/server/im/channel-accounts"
import { unregisterTelegramWebhook } from "@/lib/server/im/telegram-webhook"

const PatchChannelSchema = z
  .object({
    displayName: z.string().min(1).max(100).nullish(),
    enabled: z.boolean().optional(),
    /** 2026-10-18 M3：绑定项目空间（外部客户消息直路由；null 解绑） */
    projectId: z.string().nullish(),
    /** 接待 Agent（null 回退项目第一个 AGENT 成员） */
    agentId: z.string().nullish(),
  })
  .refine(
    (data) =>
      data.displayName !== undefined ||
      data.enabled !== undefined ||
      data.projectId !== undefined ||
      data.agentId !== undefined,
    { message: "至少提供 displayName、enabled、projectId 或 agentId 之一" },
  )

interface Params {
  channel: string
}

/** 解析 ?purpose=personal|project_cs（缺省 personal，与旧前端行为兼容） */
function resolvePurpose(request: Request):
  | { ok: true; purpose: "personal" | "project_cs" }
  | { ok: false; response: Response } {
  const raw = new URL(request.url).searchParams.get("purpose")
  if (!raw) return { ok: true, purpose: DEFAULT_CHANNEL_PURPOSE }
  const parsed = ImChannelPurposeSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, response: errorResponse("purpose 仅支持 personal / project_cs", 400) }
  }
  return { ok: true, purpose: parsed.data }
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
    const p = resolvePurpose(request)
    if (!p.ok) return p.response
    const account = await getChannelAccount(wsCtx.workspaceId, parsedChannel.data, p.purpose)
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
    const p = resolvePurpose(request)
    if (!p.ok) return p.response
    const account = await updateChannelAccount(
      wsCtx.workspaceId,
      parsedChannel.data,
      {
        displayName: parsed.data.displayName ?? undefined,
        enabled: parsed.data.enabled,
        projectId: parsed.data.projectId !== undefined ? parsed.data.projectId : undefined,
        agentId: parsed.data.agentId !== undefined ? parsed.data.agentId : undefined,
      },
      p.purpose,
    )
    if (!account) return errorResponse("渠道账号不存在（或项目/Agent 不属于本工作区）", 404)

    await writeAuditLog({
      actor,
      action: "im.channel.updated",
      targetType: "ImChannelAccount",
      targetId: account.id,
      detail: `更新 IM 渠道 ${account.channel}: enabled=${account.enabled}${parsed.data.projectId !== undefined ? `, projectId=${parsed.data.projectId ?? "(解绑)"}` : ""}${parsed.data.agentId !== undefined ? `, agentId=${parsed.data.agentId ?? "(清除)"}` : ""}`,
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
    if (e instanceof ChannelPurposeError) return errorResponse(e.message, 400)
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
    const p = resolvePurpose(request)
    if (!p.ok) return p.response
    const existing = await getChannelAccount(wsCtx.workspaceId, parsedChannel.data, p.purpose)
    if (!existing) return errorResponse("渠道账号不存在", 404)
    // Telegram 注销 webhook 需要解密 botToken：密文行须在删除前取出
    const rawForCleanup =
      parsedChannel.data === "telegram"
        ? await getChannelAccountWithCredentials(wsCtx.workspaceId, parsedChannel.data, p.purpose)
        : null
    const deleted = await deleteChannelAccount(wsCtx.workspaceId, parsedChannel.data, p.purpose)
    if (!deleted) return errorResponse("渠道账号删除失败", 500)

    // Telegram：删除后尽力注销 webhook（不阻塞响应；多工作区复用同一 bot 时
    // 注销会影响他区投递，属 bot 级语义，重新保存即可恢复）
    if (rawForCleanup) {
      const creds = await decryptChannelCredentials(rawForCleanup)
      const botToken = creds?.botToken
      if (typeof botToken === "string" && botToken) {
        void unregisterTelegramWebhook(botToken).catch(() => {})
      }
    }

    await writeAuditLog({
      actor,
      action: "im.channel.deleted",
      targetType: "ImChannelAccount",
      targetId: existing.id,
      detail: `删除 IM 渠道账号: ${existing.channel}（${existing.purpose === "project_cs" ? "项目客服入口" : "个人入口"}）`,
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
