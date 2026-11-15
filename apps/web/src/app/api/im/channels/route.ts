import { z } from "zod"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  listChannelAccounts,
  upsertChannelAccount,
  mergeOAuthCredentials,
  ImChannelSchema,
  ImChannelPurposeSchema,
  DEFAULT_CHANNEL_PURPOSE,
  ChannelCredentialsError,
  ChannelPurposeError,
} from "@/lib/server/im/channel-accounts"
import {
  prepareTelegramCredentials,
  TelegramWebhookError,
} from "@/lib/server/im/telegram-webhook"
import {
  prepareDiscordCredentials,
  setDiscordInteractionsEndpoint,
  DiscordProvisionError,
} from "@/lib/server/im/discord-provision"
import {
  prepareSlackCredentials,
  SlackProvisionError,
} from "@/lib/server/im/slack-provision"

const UpsertChannelSchema = z.object({
  channel: ImChannelSchema,
  /** 渠道用途：personal=个人入口（默认）；project_cs=项目客服入口（必须独立应用） */
  purpose: ImChannelPurposeSchema.optional(),
  displayName: z.string().min(1).max(100).nullish(),
  credentials: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional(),
})

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const purposeParam = new URL(request.url).searchParams.get("purpose")
    const purpose = purposeParam ? ImChannelPurposeSchema.safeParse(purposeParam) : null
    if (purpose && !purpose.success) return errorResponse("purpose 仅支持 personal / project_cs", 400)
    const channels = await listChannelAccounts(ctx.workspaceId, purpose?.data)
    // workspaceId 供前端拼装 WeCom/Slack 回调地址（第三方后台需逐字登记）
    return successResponse({ channels, workspaceId: ctx.workspaceId })
  } catch (e) {
    logger.error("[im/channels] GET 获取渠道列表失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role)
    const actor = await actorFromSession()
    const parsed = UpsertChannelSchema.safeParse(await request.json())
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return errorResponse(
        `请求参数不合法: ${issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "校验失败"}`,
        400
      )
    }
    // Telegram：保存前完成 webhook 注册链路（getMe 验证 + 服务端 secret + setWebhook）
    // —— 不注册则 Telegram 无从投递，渠道永远无法接通；注册失败快速失败不落库
    const credentials =
      parsed.data.channel === "telegram"
        ? await prepareTelegramCredentials(parsed.data.credentials, request)
        : parsed.data.channel === "discord"
          ? await prepareDiscordCredentials(parsed.data.credentials, request, ctx.workspaceId)
          : parsed.data.channel === "slack"
            ? await prepareSlackCredentials(parsed.data.credentials)
            : parsed.data.credentials

    const account = await upsertChannelAccount({
      workspaceId: ctx.workspaceId,
      channel: parsed.data.channel,
      purpose: parsed.data.purpose ?? DEFAULT_CHANNEL_PURPOSE,
      displayName: parsed.data.displayName ?? undefined,
      // P5：飞书/企微可一键沿用自动化 OAuth 应用凭据（env 补齐 appId/appSecret 等）
      credentials: mergeOAuthCredentials(parsed.data.channel, credentials),
      enabled: parsed.data.enabled,
    })

    await writeAuditLog({
      actor,
      action: "im.channel.upserted",
      targetType: "ImChannelAccount",
      targetId: account.id,
      detail: `配置 IM 渠道: ${account.channel}（${account.purpose === "project_cs" ? "项目客服入口" : "个人入口"}）${account.enabled ? "" : "（已停用）"}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[im/channels] im.channel.upserted 审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    // Discord：账号行已入库后再写 Interactions Endpoint（Discord 立即 PING，
    // 此时 webhook 才能解析到凭据并回 { type: 1 }）。失败不阻断接入。
    let discordEndpointSet: boolean | null = null
    if (
      parsed.data.channel === "discord" &&
      typeof credentials.botToken === "string" &&
      typeof credentials.endpointUrl === "string"
    ) {
      discordEndpointSet = await setDiscordInteractionsEndpoint(
        credentials.botToken,
        credentials.endpointUrl,
      )
    }

    return successResponse({ channel: account, discordEndpointSet }, 201)
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof ChannelCredentialsError) return errorResponse(e.message, 400)
    if (e instanceof ChannelPurposeError) return errorResponse(e.message, 400)
    if (e instanceof TelegramWebhookError) {
      return errorResponse(`${e.message}（${e.reason}）${e.nextStep}`, 400)
    }
    if (e instanceof DiscordProvisionError) {
      return errorResponse(`${e.message}（${e.reason}）${e.nextStep}`, 400)
    }
    if (e instanceof SlackProvisionError) {
      return errorResponse(`${e.message}（${e.reason}）${e.nextStep}`, 400)
    }
    logger.error("[im/channels] POST 保存渠道配置失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
