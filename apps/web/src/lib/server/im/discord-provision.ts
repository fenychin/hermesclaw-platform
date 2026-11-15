/**
 * Discord 接入编排（2026-11-11）
 *
 * 目标：把 Discord 配置压缩为「只填 1 个 Bot Token」，保存时自动完成：
 * 1. `GET /applications/@me` 校验 Token，读取 Application ID 与 Ed25519 `verify_key`；
 * 2. `PUT /applications/{id}/commands` 注册 ORRIX 斜杠命令（/bind /ask /task /approve /reject /help /projects /project /personal）；
 * 3. 尽力 `PATCH /applications/@me` 写入 `interactions_endpoint_url`；
 *    失败不阻断保存，返回 endpointUrl 让管理员到 Developer Portal 手动粘贴。
 *
 * 安全与稳定性：
 * - 出站经 fetchExternal（Discord 在大陆需代理），10s 超时；
 * - Token 无效 / 命令注册失败 → 快速失败不落库，避免「填了 Token 但 /bind 不存在」的假闭环；
 * - Endpoint URL 只由服务端公网基址派生，不接受用户输入，防 SSRF。
 *
 * @module im/discord-provision
 */

import { logger } from "@/lib/logger"
import { fetchExternal } from "@/lib/server/outbound-proxy"
import { resolvePublicBaseUrl } from "./telegram-webhook"

const DISCORD_API_BASE = "https://discord.com/api/v10"
const DISCORD_API_TIMEOUT_MS = 10_000

export class DiscordProvisionError extends Error {
  constructor(
    message: string,
    public readonly reason: string,
    public readonly nextStep: string,
  ) {
    super(message)
    this.name = "DiscordProvisionError"
  }
}

export function buildDiscordWebhookUrl(baseUrl: string, workspaceId?: string): string {
  const base = `${baseUrl.replace(/\/+$/, "")}/api/openclaw/channels/webhook/discord`
  return workspaceId ? `${base}?workspaceId=${encodeURIComponent(workspaceId)}` : base
}

interface DiscordApplication {
  id?: string
  name?: string
  verify_key?: string
}

interface DiscordCommandOption {
  name: string
  description: string
  type: number
  required?: boolean
}

interface DiscordCommand {
  name: string
  description: string
  type: number
  options?: DiscordCommandOption[]
}

/** ORRIX 标准命令集（与 im-router 文本命令一一对应；斜杠命令由适配器投影为文本） */
export const ORRIX_DISCORD_COMMANDS: DiscordCommand[] = [
  {
    name: "bind",
    description: "绑定 ORRIX 账号（Web 端「我的 IM 绑定」生成 6 位码）",
    type: 1,
    options: [{ name: "code", description: "6 位绑定码", type: 3, required: true }],
  },
  {
    name: "ask",
    description: "向 ORRIX Agent 提问",
    type: 1,
    options: [{ name: "text", description: "问题内容", type: 3, required: true }],
  },
  {
    name: "task",
    description: "下发任务给 Agent",
    type: 1,
    options: [{ name: "text", description: "任务描述", type: 3, required: true }],
  },
  {
    name: "approve",
    description: "批准待审批任务",
    type: 1,
    options: [{ name: "checkpoint_id", description: "审批 ID（acp-…）", type: 3, required: true }],
  },
  {
    name: "reject",
    description: "拒绝待审批任务",
    type: 1,
    options: [{ name: "checkpoint_id", description: "审批 ID（acp-…）", type: 3, required: true }],
  },
  { name: "projects", description: "列出我参与的项目", type: 1 },
  {
    name: "project",
    description: "进入指定项目（之后的对话只作用于该项目）",
    type: 1,
    options: [{ name: "target", description: "项目编号或名称", type: 3, required: true }],
  },
  { name: "personal", description: "退出项目，回到个人助手", type: 1 },
  { name: "help", description: "查看可用命令", type: 1 },
]

async function discordFetch(
  path: string,
  botToken: string,
  init: RequestInit = {},
): Promise<Response> {
  try {
    return await fetchExternal(`${DISCORD_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(DISCORD_API_TIMEOUT_MS),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new DiscordProvisionError(
      "Discord API 请求失败",
      msg.includes("Timeout") || msg.includes("abort") ? "网络超时" : "网络错误",
      "请检查服务器到 discord.com 的出站网络连通性（海外渠道通常需出站代理）",
    )
  }
}

/**
 * 保存 Discord 渠道前的编排。
 *
 * 返回合并后的凭据（botToken/publicKey/applicationId/endpointUrl/endpointSet/
 * commandCount），由 `/api/im/channels` 继续加密落库。
 */
export async function prepareDiscordCredentials(
  credentials: Record<string, unknown>,
  request: Request,
  workspaceId?: string,
): Promise<Record<string, unknown>> {
  const botToken = typeof credentials.botToken === "string" ? credentials.botToken.trim() : ""
  if (!botToken) {
    throw new DiscordProvisionError(
      "缺少 Bot Token",
      "credentials.botToken 为空",
      "请填写 Discord Developer Portal → Bot → Token（Bot 页 Reset Token 获取）",
    )
  }

  // 1) 校验 Token + 读取 Application ID / Ed25519 公钥
  const appRes = await discordFetch("/applications/@me", botToken, { method: "GET" })
  const appBody = (await appRes.json().catch(() => null)) as DiscordApplication | null
  if (!appRes.ok || !appBody?.id || !appBody?.verify_key) {
    throw new DiscordProvisionError(
      "Discord Bot Token 无效或权限不足",
      appBody ? `HTTP ${appRes.status}` : "响应非 JSON",
      "请确认 Token 属于当前应用，且 OAuth2 授权包含 bot 与 applications.commands",
    )
  }
  const applicationId = appBody.id
  const publicKey = appBody.verify_key

  // 2) 注册斜杠命令（PUT 为幂等覆盖；专用 ORRIX Bot 场景）
  const cmdRes = await discordFetch(`/applications/${applicationId}/commands`, botToken, {
    method: "PUT",
    body: JSON.stringify(ORRIX_DISCORD_COMMANDS),
  })
  if (!cmdRes.ok) {
    const errText = await cmdRes.text().catch(() => "")
    throw new DiscordProvisionError(
      "Discord 斜杠命令注册失败",
      `HTTP ${cmdRes.status}${errText ? ` ${errText.slice(0, 160)}` : ""}`,
      "请在 Discord OAuth2 授权链接中包含 applications.commands scope 并重新邀请 Bot；该 Bot 的全局命令会被统一为 ORRIX 命令集",
    )
  }

  // 3) 返回 endpoint URL 供「落库后」写入（Discord 保存 URL 时会立即 PING，
  //    必须等账号行已入库、webhook 能解析到凭据；因此 PATCH 由路由在 upsert 后调用）。
  const endpointUrl = buildDiscordWebhookUrl(resolvePublicBaseUrl(request), workspaceId)

  logger.info("[im/discord-provision] 渠道凭据就绪", {
    applicationId,
    commandCount: ORRIX_DISCORD_COMMANDS.length,
    endpointUrl,
  })

  return {
    ...credentials,
    botToken,
    publicKey,
    applicationId,
    endpointUrl,
    endpointSet: false,
    commandCount: ORRIX_DISCORD_COMMANDS.length,
  }
}

/**
 * 落库后写入 Interactions Endpoint URL（Discord 会立即向该地址发 PING）。
 * 此时账号行已存在，webhook 可解析凭据并返回 { type: 1 } 完成验证。
 * 失败返回 false（UI 引导用户到 Developer Portal 手动粘贴），不抛错阻断接入。
 */
export async function setDiscordInteractionsEndpoint(
  botToken: string,
  endpointUrl: string,
): Promise<boolean> {
  try {
    const res = await discordFetch("/applications/@me", botToken, {
      method: "PATCH",
      body: JSON.stringify({ interactions_endpoint_url: endpointUrl }),
    })
    if (!res.ok) {
      logger.warn("[im/discord-provision] endpoint 自动写入失败（需手填）", {
        status: res.status,
        endpointUrl,
      });
      return false;
    }
    logger.info("[im/discord-provision] endpoint 已自动写入", { endpointUrl });
    return true;
  } catch (err) {
    logger.warn("[im/discord-provision] endpoint 自动写入异常（需手填）", {
      error: err instanceof Error ? err.message : String(err),
      endpointUrl,
    });
    return false;
  }
}
