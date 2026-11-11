/**
 * Slack 接入编排（2026-11-11）
 *
 * 保存时用 `auth.test` 校验 Bot Token，并回填 team_id / bot user_id：
 * - team_id 用于 webhook 事件归属校验（防跨 team 伪造）
 * - botUserId 用于过滤 Bot 自身消息（防回环）
 *
 * Slack 的 Events API Request URL 只能由管理员在 App 后台填写（无公开 API），
 * UI 会展示本工作区的回调地址（带 workspaceId），保存后粘贴一次即可。
 *
 * @module im/slack-provision
 */

import { logger } from "@/lib/logger"
import { fetchExternal } from "@/lib/server/outbound-proxy"

const SLACK_API_BASE = "https://slack.com/api"
const SLACK_API_TIMEOUT_MS = 10_000

export class SlackProvisionError extends Error {
  constructor(
    message: string,
    public readonly reason: string,
    public readonly nextStep: string,
  ) {
    super(message)
    this.name = "SlackProvisionError"
  }
}

interface SlackAuthTestResponse {
  ok?: boolean
  error?: string
  team_id?: string
  team?: string
  user_id?: string
  user?: string
}

export function buildSlackWebhookUrl(baseUrl: string, workspaceId?: string): string {
  const base = `${baseUrl.replace(/\/+$/, "")}/api/openclaw/channels/webhook/slack`
  return workspaceId ? `${base}?workspaceId=${encodeURIComponent(workspaceId)}` : base
}

export async function prepareSlackCredentials(
  credentials: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const botToken = typeof credentials.botToken === "string" ? credentials.botToken.trim() : ""
  const signingSecret =
    typeof credentials.signingSecret === "string" ? credentials.signingSecret.trim() : ""
  if (!botToken) {
    throw new SlackProvisionError(
      "缺少 Bot Token",
      "credentials.botToken 为空",
      "请填写 Slack App → OAuth & Permissions → Bot User OAuth Token（xoxb-…）",
    )
  }
  if (!signingSecret) {
    throw new SlackProvisionError(
      "缺少 Signing Secret",
      "credentials.signingSecret 为空",
      "请填写 Slack App → Basic Information → App Credentials → Signing Secret（Events API 验签必需）",
    )
  }

  let res: Response
  try {
    res = await fetchExternal(`${SLACK_API_BASE}/auth.test`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${botToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "",
      signal: AbortSignal.timeout(SLACK_API_TIMEOUT_MS),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new SlackProvisionError(
      "Slack API 请求失败",
      msg.includes("Timeout") || msg.includes("abort") ? "网络超时" : "网络错误",
      "请检查服务器到 slack.com 的出站网络连通性（海外渠道通常需出站代理）",
    )
  }
  const body = (await res.json().catch(() => null)) as SlackAuthTestResponse | null
  if (!body?.ok) {
    throw new SlackProvisionError(
      "Slack Bot Token 无效",
      body?.error ?? `HTTP ${res.status}`,
      "请确认 Token 为 xoxb- 开头且未撤销；Slack App 至少需要 chat:write / im:history / im:read / app_mentions:read 权限",
    )
  }

  logger.info("[im/slack-provision] 渠道凭据就绪", {
    teamId: body.team_id,
    botUserId: body.user_id,
    team: body.team,
  })

  return {
    ...credentials,
    botToken,
    signingSecret,
    teamId: body.team_id ?? undefined,
    botUserId: body.user_id ?? undefined,
    teamName: body.team ?? undefined,
  }
}
