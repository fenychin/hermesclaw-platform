/**
 * WhatsApp 渠道接入（OpenClaw 个人号协议）— P4-5
 *
 * 个人号协议无官方 webhook：入站经 Gateway WS 订阅会话消息流，出站走 gateway
 * send RPC（见 outbound.ts sendWhatsappText）。协议契约（openclaw-sandbox 源码锁定）：
 *
 * 1. sessions.messages.subscribe 仅接受精确 sessionKey（无通配），因此采用
 *    「发现 → 订阅」两段式：
 *    - 启动/每次重连成功后 sessions.list 枚举（响应行含 key 字段），对含
 *      whatsapp 段的 sessionKey 逐个 subscribeSessionMessages；
 *    - 监听 sessions.changed（载荷含 sessionKey），新 WhatsApp 会话按需订阅。
 * 2. session.message 载荷：{sessionKey, agentId?, message, messageId?, messageSeq?}。
 *    message 是转录条目的显示投影（role + content/text），WhatsApp 入站以信封
 *    文本写入（src/auto-reply/envelope.ts formatInboundEnvelope）：
 *    - 群消息：`[WhatsApp <from> <ts>] <senderJid>: <body>`（真实发送者来自
 *      msg.key.participant，而非 contextInfo.participant——后者是 quote 发送者）
 *    - DM 自回声：`(self): <body>`（个人号自身发言，含出站回执回声）
 *    - DM 对端：`[WhatsApp <from> <ts>] <directSender>: <body>`
 * 3. sessionKey 反解（src/routing/session-key.ts buildAgentPeerSessionKey）：
 *    - 群：agent:<agentId>:whatsapp[:<account>]:group:<jid @g.us>
 *    - DM：agent:<agentId>:whatsapp[:<account>]:direct:<peerId E.164>
 *    - main scope DM：agent:<agentId>:main（OpenClaw 默认 session.dmScope=main
 *      会把私聊折叠进主会话，键里没有渠道段）→ 靠转录信封 `[WhatsApp ...]`
 *      识别，对端从信封提取；不解则默认配置下私聊入站全部丢弃
 *    （反解与路由纯函数集中在 ./whatsapp-routing.ts）
 *
 * 回环防护（三层）：
 * - role 过滤：转录 role=assistant/system 不回灌（agent 自身回复）
 * - (self) 信封过滤：个人号自身发言的 DM 回声
 * - 出站登记：send RPC 响应 messageId 登记（登记表由 outbound.ts 维护），
 *   session.message 命中即丢弃
 *
 * 账号与凭据：gateway 模式下出站鉴权由 GatewayWsClient（OPENCLAW_GATEWAY_TOKEN）
 * 承担，ImChannelAccount 凭据仅存展示性信息（sessionName/phone），因此凭据缺失
 * 传空对象即可走通回执链路；账号记录用于 accountId 观测与工作区归属。
 *
 * @module apps/web
 */
import { logger } from "@/lib/logger"
import {
  ensureGatewayWsStarted,
  getGatewayWsClient,
  type GatewayWsClient,
} from "@/lib/server/adapters/openclaw/gateway-ws-client"
import {
  decryptChannelCredentials,
  findAccountForIngress,
  touchChannelAccount,
} from "./channel-accounts"
import { runInboundPipeline } from "./inbound-pipeline"
import { extractSessionRows } from "./whatsapp-session-rows"
import {
  isMainScopeSessionKey,
  isWhatsappSessionKey,
  resolveWhatsappInboundTarget,
} from "./whatsapp-routing"
import {
  isRecentOutboundMessageId,
  resetWhatsappOutboundEchoForTests,
} from "./outbound"

// 会话键反解 / 信封解析 / 入站目标路由：见 ./whatsapp-routing（纯函数，可单测）
// —— whatsapp 键与 main 主会话（默认 dmScope=main）两种语义都在那里处理

// ============================================================
// 转录投影提取与回环防护
// ============================================================

/** 从转录显示投影提取 role 与文本（content 支持 string 与 text blocks 数组） */
function extractRoleAndText(message: unknown): { role: string | null; text: string | null } {
  if (!message || typeof message !== "object") return { role: null, text: null }
  const record = message as Record<string, unknown>
  const role = typeof record.role === "string" ? record.role.toLowerCase() : null
  const content = record.content ?? record.text
  if (typeof content === "string") return { role, text: content }
  if (Array.isArray(content)) {
    const parts = content
      .map((block) => {
        if (block && typeof block === "object") {
          const blockText = (block as Record<string, unknown>).text
          if (typeof blockText === "string") return blockText
        }
        return ""
      })
      .filter(Boolean)
    if (parts.length > 0) return { role, text: parts.join("\n") }
  }
  return { role, text: null }
}

// ============================================================
// 入站处理
// ============================================================

async function handleSessionMessagePayload(payload: unknown): Promise<void> {
  if (!payload || typeof payload !== "object") return
  const record = payload as Record<string, unknown>
  const sessionKey = typeof record.sessionKey === "string" ? record.sessionKey : null
  if (!sessionKey) return

  // 快筛：whatsapp 会话键，或 main 主会话（默认 dmScope=main 的私聊落点）。
  // 其他键直接忽略，避免订阅面上的无关会话进入解析。
  if (!isWhatsappSessionKey(sessionKey) && !isMainScopeSessionKey(sessionKey)) return

  const { role, text } = extractRoleAndText(record.message)
  // 回环防护 ①：agent 自身回复（assistant/system）不回灌
  if (role && role !== "user") return
  if (!text || !text.trim()) return

  const messageId =
    typeof record.messageId === "string" && record.messageId ? record.messageId : null
  // 回环防护 ②：出站 send RPC 登记的 messageId 命中即丢弃
  if (messageId && isRecentOutboundMessageId(messageId)) return

  // 回环防护 ③（(self) 回声）/ main 会话非 WhatsApp 信封 / 群消息缺发送者：
  // 统一由纯函数判定，返回 null 即丢弃
  const target = resolveWhatsappInboundTarget(sessionKey, text)
  if (!target) return

  const { chatId, senderId, body } = target

  // 账号解析：多工作区启用时无法唯一定位，忽略并告警（与 webhook 入口语义一致）
  const resolution = await findAccountForIngress("whatsapp")
  if (resolution.kind !== "account") {
    logger.warn("[im/whatsapp-gateway] 未找到唯一启用的 WhatsApp 渠道账号，忽略入站消息", {
      kind: resolution.kind,
      ...(resolution.kind === "ambiguous" ? { enabledCount: resolution.enabledCount } : {}),
      sessionKey,
    })
    return
  }
  // 凭据仅存展示性信息（sessionName/phone）；出站鉴权由 GatewayWsClient 承担，
  // 解密失败传空对象保持回执链路可用
  const credentials = (await decryptChannelCredentials(resolution.account)) ?? {}

  // 入站活跃度留痕：IM 渠道页「最近事件」与排障都依赖该字段。
  // 旧实现只定义未调用，导致扫码成功后无法判断消息是否真的进来（2026-11-12）。
  void touchChannelAccount(resolution.account.id).catch(() => {})

  await runInboundPipeline({
    channel: "whatsapp",
    messageId: messageId ?? `wa:${sessionKey}:${typeof record.messageSeq === "number" ? record.messageSeq : Date.now()}`,
    chatId,
    senderId,
    msgType: "text",
    text: body,
    traceId: null,
    accountId: resolution.account.id,
    replyCredentials: credentials,
    replyTarget: { receiveIdType: "chat_id", target: chatId },
    source: "whatsapp-gateway",
  })
}

// ============================================================
// 订阅发现（gateway 无通配订阅 → 发现后按需精确订阅）
// ============================================================

const subscribedKeys = new Set<string>()
let unsubscribers: Array<() => void> = []
let started = false
let resubscribeInFlight: Promise<void> | null = null

async function subscribeSessionSafe(
  client: GatewayWsClient,
  sessionKey: string
): Promise<void> {
  try {
    await client.subscribeSessionMessages(sessionKey)
    subscribedKeys.add(sessionKey)
  } catch (err) {
    logger.warn("[im/whatsapp-gateway] 会话消息订阅失败", {
      sessionKey,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** 枚举 gateway 全量会话，订阅所有 WhatsApp 会话（启动与每次重连成功后调用） */
async function resubscribeAllWhatsappSessions(): Promise<void> {
  if (resubscribeInFlight) return resubscribeInFlight
  resubscribeInFlight = (async () => {
    const client = getGatewayWsClient()
    subscribedKeys.clear()
    try {
      const result = await client.request("sessions.list", {
        limit: 500,
      })
      const rows = extractSessionRows(result)
      for (const row of rows) {
        // 兼容两代投影字段名：旧版 row.key，新版部分投影用 row.sessionKey
        const key =
          typeof row.key === "string"
            ? row.key
            : typeof row.sessionKey === "string"
              ? row.sessionKey
              : null
        // main 主会话也订阅：默认 dmScope=main 时 WhatsApp 私聊落在
        // agent:<id>:main（无渠道段），不订阅则私聊永远收不到
        if (
          typeof key === "string" &&
          (isWhatsappSessionKey(key) || isMainScopeSessionKey(key))
        ) {
          await subscribeSessionSafe(client, key)
        }
      }
      logger.info("[im/whatsapp-gateway] WhatsApp 会话订阅完成", {
        subscribed: subscribedKeys.size,
      })
    } catch (err) {
      logger.warn("[im/whatsapp-gateway] sessions.list 枚举失败，等待 sessions.changed 按需订阅", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })()
  try {
    await resubscribeInFlight
  } finally {
    resubscribeInFlight = null
  }
}

async function handleSessionsChangedPayload(payload: unknown): Promise<void> {
  const sessionKey =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>).sessionKey
      : null
  if (
    typeof sessionKey !== "string" ||
    (!isWhatsappSessionKey(sessionKey) && !isMainScopeSessionKey(sessionKey))
  ) {
    return
  }
  if (subscribedKeys.has(sessionKey)) return
  const client = getGatewayWsClient()
  if (!client.isConnected()) return
  await subscribeSessionSafe(client, sessionKey)
}

// ============================================================
// 生命周期（p4-6 接线复用）
// ============================================================

/**
 * 启动 WhatsApp 入站监听（幂等）。gateway WS 未启用时返回 false。
 * 事件订阅与重连重订阅均挂到 GatewayWsClient 单例上。
 */
export function ensureWhatsappGatewayStarted(): boolean {
  if (started) return true
  const client = ensureGatewayWsStarted()
  if (!client) return false
  started = true

  unsubscribers.push(
    client.on("session.message", (payload) => {
      void handleSessionMessagePayload(payload).catch((err) => {
        logger.warn("[im/whatsapp-gateway] session.message 处理失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    })
  )
  unsubscribers.push(
    client.on("sessions.changed", (payload) => {
      void handleSessionsChangedPayload(payload).catch((err) => {
        logger.warn("[im/whatsapp-gateway] sessions.changed 处理失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    })
  )
  // 订阅绑定 connId：重连后服务端订阅丢失，connected 即全量重订
  unsubscribers.push(
    client.onStateChange((state) => {
      if (state === "connected") {
        void resubscribeAllWhatsappSessions()
      }
    })
  )
  void resubscribeAllWhatsappSessions()
  return true
}

/** 停止 WhatsApp 入站监听（解除事件订阅，不清空订阅键——重连后由 onStateChange 重订） */
export async function stopWhatsappGateway(): Promise<void> {
  for (const off of unsubscribers) {
    try {
      off()
    } catch {
      /* 已解绑 */
    }
  }
  unsubscribers = []
  started = false
}

/** 测试辅助：清空出站回声登记与订阅状态 */
export function __resetWhatsappGatewayForTests(): void {
  resetWhatsappOutboundEchoForTests()
  subscribedKeys.clear()
}
