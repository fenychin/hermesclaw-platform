import { randomUUID } from "crypto"
import { logger } from "@/lib/logger"
import { getGatewayWsClient } from "@/lib/server/adapters/openclaw/gateway-ws-client"
import { fetchExternal } from "@/lib/server/outbound-proxy"
import type { ImChannelCredentials } from "./channel-accounts"
import { markdownToFeishuCard } from "./markdown-to-feishu-card"

const FEISHU_BASE_URL = "https://open.feishu.cn"
const WECOM_BASE_URL = "https://qyapi.weixin.qq.com"
// P4：Telegram Bot API（sendMessage 走 token 路径，无独立 access_token 握手）
const TELEGRAM_BASE_URL = "https://api.telegram.org"
// P4：Discord Bot REST API v10（创建消息 Authorization: Bot <token>）
const DISCORD_API_BASE = "https://discord.com/api/v10"
// 2026-11-11：Slack Web API（chat.postMessage 走 Bot Token）
const SLACK_API_BASE = "https://slack.com/api"
const HTTP_TIMEOUT_MS = 10_000
const TOKEN_SKEW_MS = 5 * 60 * 1000

interface CachedToken {
  token: string
  expiresAt: number
}

const tokenCache = new Map<string, CachedToken>()

export interface SendReplyInput {
  channel: string
  credentials: ImChannelCredentials
  // feishu：chat_id（回复到来源会话，单聊群聊通用）或 open_id；wecom 忽略该参数
  receiveIdType: "chat_id" | "open_id"
  target: string
  text: string
}

export interface SendReplyResult {
  ok: boolean
  error?: string
}

// WhatsApp 出站回声登记（FIFO 上限）：send RPC 返回的 messageId 登记后，
// whatsapp-gateway 在 session.message 投影命中时丢弃，兜底拦截出站消息经
// 转录投影回推的 user 自回声（登记职责归出站方，避免 outbound→whatsapp-gateway
// →inbound-pipeline→outbound 循环依赖）
const WHATSAPP_OUTBOUND_ECHO_LIMIT = 500
const whatsappOutboundEchoIds = new Set<string>()
const whatsappOutboundEchoOrder: string[] = []

function registerWhatsappOutboundMessageId(
  messageId: string | null | undefined
): void {
  if (!messageId) return
  if (whatsappOutboundEchoIds.has(messageId)) return
  whatsappOutboundEchoIds.add(messageId)
  whatsappOutboundEchoOrder.push(messageId)
  while (whatsappOutboundEchoOrder.length > WHATSAPP_OUTBOUND_ECHO_LIMIT) {
    const evicted = whatsappOutboundEchoOrder.shift()
    if (evicted) whatsappOutboundEchoIds.delete(evicted)
  }
}

export function isRecentOutboundMessageId(messageId: string): boolean {
  return whatsappOutboundEchoIds.has(messageId)
}

/** 测试辅助：清空 WhatsApp 出站回声登记 */
export function resetWhatsappOutboundEchoForTests(): void {
  whatsappOutboundEchoIds.clear()
  whatsappOutboundEchoOrder.length = 0
}

// P5 安全加固：出站日志禁止记录完整 URL —— Telegram 的 token 内嵌在路径
// （/bot<token>/sendMessage）、企微 gettoken 的 corpSecret 内嵌在 query，
// 原样落日志会把凭据写进日志系统。统一脱敏为 origin+pathname（query 剥离）。
function sanitizeHttpUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return "<invalid-url>"
  }
}

async function fetchJson(
  url: string,
  init: RequestInit
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> | null }> {
  try {
    // Telegram/Discord 境外 API 大陆被墙：fetchExternal 命中 OUTBOUND_PROXY 时经代理出站
    const res = await fetchExternal(url, {
      ...init,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
    let body: Record<string, unknown> | null = null
    try {
      body = (await res.json()) as Record<string, unknown>
    } catch {
      body = null
    }
    return { ok: res.ok, status: res.status, body }
  } catch (err) {
    logger.warn("[im/outbound] 出站请求异常", {
      url: sanitizeHttpUrl(url),
      error: err instanceof Error ? err.message : String(err),
    })
    return { ok: false, status: 0, body: null }
  }
}

function readString(body: Record<string, unknown> | null, key: string): string | null {
  const value = body?.[key]
  return typeof value === "string" ? value : null
}

function readNumber(body: Record<string, unknown> | null, key: string): number | null {
  const value = body?.[key]
  return typeof value === "number" ? value : null
}

// tenant_access_token / access_token 进程内缓存（提前 5 分钟过期，避免边界失败）
// P5 安全加固：cacheKey 不含 secret（token 是 app 级凭据，appId/corpId 已唯一
// 标识缓存槽；secret 原样进 key 会在调试 dump/序列化时泄漏，且造成无上限条目）
export async function getFeishuTenantAccessToken(
  appId: string,
  appSecret: string
): Promise<string | null> {
  const cacheKey = `feishu:${appId}`
  const cached = tokenCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.token

  const res = await fetchJson(
    `${FEISHU_BASE_URL}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    }
  )
  const code = readNumber(res.body, "code")
  const token = readString(res.body, "tenant_access_token")
  const expire = readNumber(res.body, "expire")
  if (!res.ok || code !== 0 || !token) {
    logger.warn("[im/outbound] 获取飞书 tenant_access_token 失败", {
      code,
      msg: readString(res.body, "msg"),
      status: res.status,
    })
    return null
  }
  tokenCache.set(cacheKey, {
    token,
    expiresAt: Date.now() + Math.max((expire ?? 7200) * 1000 - TOKEN_SKEW_MS, 60_000),
  })
  return token
}

export async function getWecomAccessToken(
  corpId: string,
  corpSecret: string
): Promise<string | null> {
  const cacheKey = `wecom:${corpId}`
  const cached = tokenCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.token

  const res = await fetchJson(
    `${WECOM_BASE_URL}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`,
    { method: "GET" }
  )
  const errcode = readNumber(res.body, "errcode")
  const token = readString(res.body, "access_token")
  const expiresIn = readNumber(res.body, "expires_in")
  if (!res.ok || errcode !== 0 || !token) {
    logger.warn("[im/outbound] 获取企微 access_token 失败", {
      errcode,
      errmsg: readString(res.body, "errmsg"),
      status: res.status,
    })
    return null
  }
  tokenCache.set(cacheKey, {
    token,
    expiresAt: Date.now() + Math.max((expiresIn ?? 7200) * 1000 - TOKEN_SKEW_MS, 60_000),
  })
  return token
}

/** 飞书消息发送核心：给定 msg_type + content 字符串直接投递 */
async function sendFeishuMessage(
  input: SendReplyInput,
  token: string,
  msgType: string,
  content: string
): Promise<SendReplyResult> {
  const res = await fetchJson(
    `${FEISHU_BASE_URL}/open-apis/im/v1/messages?receive_id_type=${input.receiveIdType}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        receive_id: input.target,
        msg_type: msgType,
        content,
      }),
    }
  )
  const code = readNumber(res.body, "code")
  if (!res.ok || code !== 0) {
    const error = `飞书发送失败: code=${code} msg=${readString(res.body, "msg") ?? `HTTP ${res.status}`}`
    logger.warn("[im/outbound] 飞书消息发送失败", {
      error,
      receiveIdType: input.receiveIdType,
      msgType,
    })
    return { ok: false, error }
  }
  return { ok: true }
}

async function sendFeishuText(input: SendReplyInput): Promise<SendReplyResult> {
  const appId = typeof input.credentials.appId === "string" ? input.credentials.appId : ""
  const appSecret =
    typeof input.credentials.appSecret === "string" ? input.credentials.appSecret : ""
  if (!appId || !appSecret) {
    return { ok: false, error: "飞书凭据缺失 appId/appSecret" }
  }
  const token = await getFeishuTenantAccessToken(appId, appSecret)
  if (!token) {
    return { ok: false, error: "获取飞书 tenant_access_token 失败" }
  }

  // 富文本优先：Markdown 回复转交互卡片（lark_md 原生渲染粗体/代码/列表/分割线，
  // 参考图 1 版式）；转换失败或飞书拒收时自动降级纯文本，保证回复必达。
  if (input.text.length <= 4000) {
    try {
      const card = markdownToFeishuCard(input.text)
      if (card) {
        const cardResult = await sendFeishuMessage(
          input,
          token,
          "interactive",
          JSON.stringify(card)
        )
        if (cardResult.ok) return cardResult
        logger.warn("[im/outbound] 卡片发送失败，降级纯文本重发", {
          error: cardResult.error,
        })
      }
    } catch (cardErr) {
      logger.warn("[im/outbound] 卡片转换异常，降级纯文本", {
        error: cardErr instanceof Error ? cardErr.message : String(cardErr),
      })
    }
  }

  return sendFeishuMessage(input, token, "text", JSON.stringify({ text: input.text }))
}

async function sendWecomText(input: SendReplyInput): Promise<SendReplyResult> {
  const corpId = typeof input.credentials.corpId === "string" ? input.credentials.corpId : ""
  const corpSecret =
    typeof input.credentials.corpSecret === "string" ? input.credentials.corpSecret : ""
  const agentId = input.credentials.agentId
  if (!corpId || !corpSecret) {
    return { ok: false, error: "企微凭据缺失 corpId/corpSecret" }
  }
  const token = await getWecomAccessToken(corpId, corpSecret)
  if (!token) {
    return { ok: false, error: "获取企微 access_token 失败" }
  }

  const res = await fetchJson(
    `${WECOM_BASE_URL}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        touser: input.target,
        msgtype: "text",
        agentid: typeof agentId === "string" ? (Number(agentId) || agentId) : agentId,
        text: { content: input.text },
      }),
    }
  )
  const errcode = readNumber(res.body, "errcode")
  if (!res.ok || errcode !== 0) {
    const error = `企微发送失败: errcode=${errcode} errmsg=${readString(res.body, "errmsg") ?? `HTTP ${res.status}`}`
    logger.warn("[im/outbound] 企微消息发送失败", { error })
    return { ok: false, error }
  }
  return { ok: true }
}

// P4：Telegram 直连 Bot API 出站（sendMessage）
// 与飞书/企微不同：botToken 即鉴权凭证，内嵌 URL 路径调用，无 access_token 握手
async function sendTelegramText(input: SendReplyInput): Promise<SendReplyResult> {
  const botToken = typeof input.credentials.botToken === "string" ? input.credentials.botToken : ""
  if (!botToken) {
    return { ok: false, error: "Telegram 凭据缺失 botToken" }
  }

  const res = await fetchJson(`${TELEGRAM_BASE_URL}/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: input.target, text: input.text }),
  })
  // Bot API 响应统一为 { ok: boolean, result?, description? }
  const ok = res.body?.ok === true
  if (!res.ok || !ok) {
    const error = `Telegram 发送失败: ${readString(res.body, "description") ?? `HTTP ${res.status}`}`
    logger.warn("[im/outbound] Telegram 消息发送失败", { error, target: input.target })
    return { ok: false, error }
  }
  return { ok: true }
}

// P4：Discord Bot REST 出站（创建频道/DM 消息）
// target 即 channel_id（Interaction 的 channel_id，guild 频道或 DM 频道均适用）
async function sendDiscordText(input: SendReplyInput): Promise<SendReplyResult> {
  const botToken = typeof input.credentials.botToken === "string" ? input.credentials.botToken : ""
  if (!botToken) {
    return { ok: false, error: "Discord 凭据缺失 botToken" }
  }

  const res = await fetchJson(
    `${DISCORD_API_BASE}/channels/${encodeURIComponent(input.target)}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bot ${botToken}` },
      body: JSON.stringify({ content: input.text }),
    }
  )
  // REST 成功返回 Message 对象（HTTP 2xx）；失败返回 { message, code }
  if (!res.ok) {
    const error = `Discord 发送失败: ${readString(res.body, "message") ?? `HTTP ${res.status}`}`
    logger.warn("[im/outbound] Discord 消息发送失败", { error, target: input.target })
    return { ok: false, error }
  }
  return { ok: true }
}

// 2026-11-11：Slack Bot 出站（chat.postMessage）
// target 即 Slack channel（事件里的 channel / channel_id），DM 与频道通用；
// Slack 习惯返回 HTTP 200 + { ok:false, error }，必须同时校验 ok 字段。
async function sendSlackText(input: SendReplyInput): Promise<SendReplyResult> {
  const botToken = typeof input.credentials.botToken === "string" ? input.credentials.botToken : ""
  if (!botToken) {
    return { ok: false, error: "Slack 凭据缺失 botToken" }
  }

  const res = await fetchJson(`${SLACK_API_BASE}/chat.postMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${botToken}`,
    },
    body: JSON.stringify({ channel: input.target, text: input.text }),
  })
  if (!res.ok || res.body?.ok !== true) {
    const error = `Slack 发送失败: ${readString(res.body, "error") ?? `HTTP ${res.status}`}`
    logger.warn("[im/outbound] Slack 消息发送失败", { error, target: input.target })
    return { ok: false, error }
  }
  return { ok: true }
}

// P4：WhatsApp 个人号协议出站（OpenClaw Gateway send RPC）
// 个人号无官方 REST API：出站统一经 gateway WS 转发到 WhatsApp 通道适配器；
// to 接受 E.164（DM）或群 JID（@g.us），显式指定 channel 避免落到 gateway 默认
// 渠道；响应 messageId 登记用于回环防护（见上方回声登记）
async function sendWhatsappText(input: SendReplyInput): Promise<SendReplyResult> {
  const client = getGatewayWsClient()
  if (!client.isConnected()) {
    return { ok: false, error: "OpenClaw Gateway WS 未连接，无法发送 WhatsApp 消息" }
  }
  try {
    const result = await client.request<{ messageId?: unknown }>("send", {
      channel: "whatsapp",
      to: input.target,
      message: input.text,
      idempotencyKey: randomUUID(),
    })
    registerWhatsappOutboundMessageId(
      typeof result?.messageId === "string" ? result.messageId : null
    )
    return { ok: true }
  } catch (err) {
    const error = `WhatsApp 发送失败: ${err instanceof Error ? err.message : String(err)}`
    logger.warn("[im/outbound] WhatsApp 消息发送失败", { error, target: input.target })
    return { ok: false, error }
  }
}

// 发送文本回执（P1 feishu/wecom；P4 telegram 直连 Bot API、discord 直连 Bot REST、
// whatsapp 经 OpenClaw Gateway send RPC）
export async function sendChannelReply(input: SendReplyInput): Promise<SendReplyResult> {
  if (input.channel === "feishu") return sendFeishuText(input)
  if (input.channel === "wecom") return sendWecomText(input)
  if (input.channel === "telegram") return sendTelegramText(input)
  if (input.channel === "discord") return sendDiscordText(input)
  if (input.channel === "slack") return sendSlackText(input)
  if (input.channel === "whatsapp") return sendWhatsappText(input)
  return { ok: false, error: `渠道 ${input.channel} 的出站能力将在后续阶段接入` }
}
