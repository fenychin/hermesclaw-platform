/**
 * Telegram Webhook 注册服务
 *
 * ## 背景（2026-10-14 根因修复）
 *
 * P4-3 只实现了入站适配器（TelegramChannelAdapter.verifyWebhook 为
 * fail-closed 设计：secretToken 缺失时拒绝一切请求），但「把回调 URL 注册给
 * Telegram」这前半截从未接线 —— 保存 botToken 后 Telegram 服务器并不知道
 * 该往哪里投递 update，渠道永远无法接通（生产 AuditLog 中 telegram 的
 * webhook 事件数恒为 0）。
 *
 * 本模块补齐注册链路：
 * - 保存渠道时：getMe 验证 token → 生成服务端 secret → setWebhook(url, secret_token)
 * - 删除渠道时：deleteWebhook（尽力而为，不阻塞删除）
 *
 * ## 语义约定
 *
 * - 回调 URL 全局唯一（Telegram bot 级 webhook 全平台仅一个）：多工作区
 *   复用同一 bot 时后保存者重复注册同一 URL，幂等无害；工作区归因由
 *   findAccountForIngress 按 payload 线索 / 唯一启用账号解析。
 * - secretToken 由服务端生成（crypto.randomBytes hex），对用户透明，
 *   加密落库后供 verifyWebhook 与真实投递比对（防伪造 update）。
 * - 公网基址：优先 NEXT_PUBLIC_BASE_URL（invite 流程既有惯例），
 *   缺失时回退请求头的 x-forwarded-proto + host（反向代理注入）。
 *
 * @module im/telegram-webhook
 */

import { randomBytes } from "crypto"
import { logger } from "@/lib/logger"
import { fetchExternal } from "@/lib/server/outbound-proxy"

const TELEGRAM_API_BASE = "https://api.telegram.org"
/** Bot API 网络抖动容忍上限；超时视为注册失败，保存流程快速失败 */
const TELEGRAM_API_TIMEOUT_MS = 10_000

export class TelegramWebhookError extends Error {
  constructor(
    message: string,
    public readonly reason: string,
    public readonly nextStep: string
  ) {
    super(message)
    this.name = "TelegramWebhookError"
  }
}

/** 解析公网基址：env 优先，请求头兜底，最后本地默认值 */
export function resolvePublicBaseUrl(request?: Request): string {
  const fromEnv = process.env.NEXT_PUBLIC_BASE_URL?.trim()
  if (fromEnv) return fromEnv.replace(/\/+$/, "")

  if (request) {
    const host =
      request.headers.get("x-forwarded-host") ?? request.headers.get("host")
    if (host) {
      const proto =
        request.headers.get("x-forwarded-proto") ??
        (host.startsWith("localhost") || host.startsWith("127.0.0.1")
          ? "http"
          : "https")
      return `${proto}://${host}`
    }
  }
  return "http://localhost:3000"
}

/** 回调地址（与入站路由 Path 一一对应，禁止在此拼接 query） */
export function buildTelegramWebhookUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/api/openclaw/channels/webhook/telegram`
}

/**
 * 生成 setWebhook(secret_token) 防伪造密钥。
 * Telegram 官方约束：1-256 字符，仅 A-Z a-z 0-9 _ -（hex 满足）。
 */
export function generateWebhookSecret(): string {
  return randomBytes(24).toString("hex")
}

interface TelegramApiResponse<T> {
  ok: boolean
  result?: T
  description?: string
  error_code?: number
}

async function callTelegramApi<T>(
  botToken: string,
  method: string,
  payload?: Record<string, unknown>
): Promise<TelegramApiResponse<T>> {
  // api.telegram.org 大陆被墙：fetchExternal 命中 OUTBOUND_PROXY 时经代理出站
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(TELEGRAM_API_TIMEOUT_MS),
  }

  let res: Response
  try {
    res = await fetchExternal(`${TELEGRAM_API_BASE}/bot${botToken}/${method}`, init)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new TelegramWebhookError(
      `Telegram API ${method} 请求失败`,
      msg.includes("Timeout") || msg.includes("abort") ? "网络超时" : "网络错误",
      "请检查服务器到 api.telegram.org 的出站网络连通性（海外渠道通常需出站代理）"
    )
  }
  const body = (await res.json().catch(() => null)) as TelegramApiResponse<T> | null
  if (!body) {
    throw new TelegramWebhookError(
      `Telegram API ${method} 响应解析失败`,
      `HTTP ${res.status}`,
      "请稍后重试；持续失败请检查 api.telegram.org 可达性"
    )
  }
  return body
}

/** getMe 验证 botToken 有效性，返回 bot 用户名（用于保存反馈） */
export async function verifyTelegramBotToken(
  botToken: string
): Promise<{ botUsername: string }> {
  const res = await callTelegramApi<{ username?: string }>(botToken, "getMe")
  if (!res.ok || !res.result) {
    throw new TelegramWebhookError(
      "Telegram Bot Token 无效",
      res.description ?? "getMe 校验未通过",
      "请确认 token 来自 @BotFather 且完整复制（形如 123456:ABC-xxx）"
    )
  }
  return { botUsername: res.result.username ?? "unknown" }
}

/**
 * setWebhook 注册回调地址。
 * allowed_updates 收敛到 message：编辑/回调等其余 update 类型当前链路不消费。
 */
export async function registerTelegramWebhook(input: {
  botToken: string
  url: string
  secretToken: string
}): Promise<void> {
  const res = await callTelegramApi<true>(input.botToken, "setWebhook", {
    url: input.url,
    secret_token: input.secretToken,
    allowed_updates: ["message"],
  })
  if (!res.ok) {
    throw new TelegramWebhookError(
      "Telegram webhook 注册失败",
      res.description ?? "setWebhook 未通过",
      res.description?.includes("https")
        ? "Telegram 要求回调地址必须为 HTTPS（本地联调可用 ngrok 等隧道）"
        : "请检查回调地址与网络连通性"
    )
  }
  logger.info("[im/telegram-webhook] webhook 已注册", { url: input.url })
}

/** deleteWebhook 注销（尽力而为：失败仅告警，不阻塞渠道删除） */
export async function unregisterTelegramWebhook(botToken: string): Promise<void> {
  try {
    const res = await callTelegramApi<true>(botToken, "deleteWebhook")
    if (!res.ok) {
      logger.warn("[im/telegram-webhook] deleteWebhook 未通过", {
        description: res.description,
      })
    }
  } catch (err) {
    logger.warn("[im/telegram-webhook] deleteWebhook 失败（忽略）", {
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * 保存渠道前的 Telegram 注册编排：getMe 验证 → 生成 secret → setWebhook。
 *
 * 任一步骤失败抛 TelegramWebhookError（路由层转 400 快速失败），不落库 ——
 * 避免"凭据已存但 Telegram 无从投递"的半接通假象。
 * 返回合并了服务端生成 secretToken 的凭据（调用方继续走加密落库）。
 */
export async function prepareTelegramCredentials(
  credentials: Record<string, unknown>,
  request: Request
): Promise<Record<string, unknown>> {
  const botToken = typeof credentials.botToken === "string" ? credentials.botToken : ""
  if (!botToken) {
    throw new TelegramWebhookError(
      "缺少 botToken",
      "credentials.botToken 为空",
      "请填写 @BotFather 签发的 Bot Token"
    )
  }

  const { botUsername } = await verifyTelegramBotToken(botToken)

  // secret 每次保存重新生成：重复注册同一 URL 幂等，旧 secret 随新注册自然失效
  const secretToken = generateWebhookSecret()
  const webhookUrl = buildTelegramWebhookUrl(resolvePublicBaseUrl(request))
  await registerTelegramWebhook({ botToken, url: webhookUrl, secretToken })

  logger.info("[im/telegram-webhook] 渠道凭据就绪", {
    botUsername,
    webhookUrl,
  })
  return { ...credentials, secretToken }
}
