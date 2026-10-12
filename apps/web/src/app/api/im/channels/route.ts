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
  ChannelCredentialsError,
} from "@/lib/server/im/channel-accounts"

const UpsertChannelSchema = z.object({
  channel: ImChannelSchema,
  displayName: z.string().min(1).max(100).nullish(),
  credentials: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional(),
})

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const channels = await listChannelAccounts(ctx.workspaceId)
    return successResponse({ channels })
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
    const account = await upsertChannelAccount({
      workspaceId: ctx.workspaceId,
      channel: parsed.data.channel,
      displayName: parsed.data.displayName ?? undefined,
      // P5：飞书/企微可一键沿用自动化 OAuth 应用凭据（env 补齐 appId/appSecret 等）
      credentials: mergeOAuthCredentials(parsed.data.channel, parsed.data.credentials),
      enabled: parsed.data.enabled,
    })

    await writeAuditLog({
      actor,
      action: "im.channel.upserted",
      targetType: "ImChannelAccount",
      targetId: account.id,
      detail: `配置 IM 渠道: ${account.channel}${account.enabled ? "" : "（已停用）"}`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[im/channels] im.channel.upserted 审计写入失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ channel: account }, 201)
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    if (e instanceof ChannelCredentialsError) return errorResponse(e.message, 400)
    logger.error("[im/channels] POST 保存渠道配置失败", {
      error: e instanceof Error ? e.message : String(e),
    })
    return errorResponse("服务器内部错误")
  }
}
