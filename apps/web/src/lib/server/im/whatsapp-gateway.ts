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
 *    - main scope DM：agent:<agentId>:whatsapp:<peerId E.164>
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
} from "./channel-accounts"
import { runInboundPipeline } from "./inbound-pipeline"
import {
  isRecentOutboundMessageId,
  resetWhatsappOutboundEchoForTests,
} from "./outbound"

// ============================================================
// sessionKey 反解
// ============================================================

export interface WhatsappSessionRef {
  chatType: "direct" | "group"
  /** DM：E.164 号码；群：JID（@g.us） */
  peerId: string
  /** per-account 作用域的账户段（openclaw 侧 WhatsApp 账户标识，非 Hermes 账号 ID） */
  accountSegment: string | null
}

/**
 * 反解 WhatsApp 会话键为聊天类型与对端标识。
 * 兼容四种形态：per-channel/per-account × direct/group，以及 main scope DM。
 */
export function parseWhatsappSessionKey(sessionKey: string): WhatsappSessionRef | null {
  const segments = sessionKey.split(":")
  if (segments.length < 4 || segments[0] !== "agent" || segments[2] !== "whatsapp") {
    return null
  }
  const peerId = segments[segments.length - 1]
  if (!peerId) return null
  const kindSegment = segments[segments.length - 2]
  if (kindSegment === "direct" || kindSegment === "group") {
    const accountSegment =
      segments.length >= 5 && segments[segments.length - 3] !== "whatsapp"
        ? segments[segments.length - 3]
        : null
    return { chatType: kindSegment, peerId, accountSegment }
  }
  // main scope DM（agent:<agentId>:whatsapp:<peerId>）：
  // 4 段时 kindSegment 必为 "whatsapp"（segments[2] 已校验），直接按 main scope 处理
  if (segments.length === 4) {
    return { chatType: "direct", peerId, accountSegment: null }
  }
  return null
}

/** 会话键是否属于 WhatsApp 渠道（agent:<agentId>:whatsapp[:...]） */
export function isWhatsappSessionKey(sessionKey: string): boolean {
  return /^agent:[^:]+:whatsapp(?::|$)/.test(sessionKey)
}

// ============================================================
// 信封文本解析
// ============================================================

export interface WhatsappEnvelopeParseResult {
  body: string
  /** 信封内提取的发送者标识（JID / E.164）；群消息缺失时调用方应丢弃 */
  senderHint: string | null
  isSelfEcho: boolean
}

// 信封 header：[WhatsApp <from> <ts> ...]（envelope.ts formatAgentEnvelope）
const ENVELOPE_HEADER_RE = /^\[\s*WhatsApp\s+[^\]]*\]\s*/i
// 个人号自身发言标记（DM fromMe 回声）
const SELF_ECHO_RE = /^\(\s*self\s*\)\s*:\s*/i
// 发送者前缀形态一：JID（群真实发送者 msg.key.participant / DM directSender）
const SENDER_JID_RE = /^([\w.+\-]+@[\w.\-]+):\s*/
// 发送者前缀形态二：E.164（+8613...)
const SENDER_E164_RE = /^(\+\d{3,20}):\s*/
// 发送者前缀形态三：`pushname (jid):`（resolvedSender 带昵称标注）
const SENDER_NAMED_JID_RE = /^(?:.{1,80}?)\s*\(([\w.+\-]+@[\w.\-]+)\)\s*:\s*/

/**
 * 解析 WhatsApp 信封文本为 body 与发送者标识。
 *
 * 防误切约束：发送者前缀仅识别 JID / E.164 / pushname(jid) 三种形态，
 * 普通正文（如 "note: 明天开会"）不会被误剥 sender。
 */
export function parseWhatsappEnvelopeText(raw: string): WhatsappEnvelopeParseResult {
  const text = raw.trim()
  if (SELF_ECHO_RE.test(text)) {
    return { body: "", senderHint: null, isSelfEcho: true }
  }
  const rest = text.replace(ENVELOPE_HEADER_RE, "")
  if (SELF_ECHO_RE.test(rest)) {
    return { body: "", senderHint: null, isSelfEcho: true }
  }
  for (const re of [SENDER_JID_RE, SENDER_E164_RE, SENDER_NAMED_JID_RE]) {
    const match = re.exec(rest)
    const body = match ? rest.slice(match[0].length).trim() : ""
    if (match && body) {
      return { body, senderHint: match[1], isSelfEcho: false }
    }
  }
  // 无发送者前缀 → 整段视为 body（DM main scope 场景），sender 由调用方按 chatType 决定
  return { body: rest, senderHint: null, isSelfEcho: false }
}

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
  if (!sessionKey || !isWhatsappSessionKey(sessionKey)) return

  const ref = parseWhatsappSessionKey(sessionKey)
  if (!ref) {
    logger.info("[im/whatsapp-gateway] 无法反解 WhatsApp 会话键，忽略", { sessionKey })
    return
  }

  const { role, text } = extractRoleAndText(record.message)
  // 回环防护 ①：agent 自身回复（assistant/system）不回灌
  if (role && role !== "user") return
  if (!text || !text.trim()) return

  const messageId =
    typeof record.messageId === "string" && record.messageId ? record.messageId : null
  // 回环防护 ②：出站 send RPC 登记的 messageId 命中即丢弃
  if (messageId && isRecentOutboundMessageId(messageId)) return

  const parsed = parseWhatsappEnvelopeText(text)
  // 回环防护 ③：(self) 信封 = 个人号自身发言的 DM 回声
  if (parsed.isSelfEcho) return
  if (!parsed.body) {
    logger.warn("[im/whatsapp-gateway] 信封解析后正文为空，忽略", { sessionKey })
    return
  }

  // 身份与回复目标：
  // - 群：chatId=群 JID（sessionKey.peerId），senderId=信封内真实发送者（msg.key.participant）
  // - DM：chatId=senderId=peerId（E.164）
  let senderId: string
  let chatId: string
  if (ref.chatType === "group") {
    if (!parsed.senderHint) {
      logger.warn("[im/whatsapp-gateway] 群消息信封缺少发送者标识，丢弃", { sessionKey })
      return
    }
    chatId = ref.peerId
    senderId = parsed.senderHint
  } else {
    chatId = ref.peerId
    senderId = ref.peerId
  }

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

  await runInboundPipeline({
    channel: "whatsapp",
    messageId: messageId ?? `wa:${sessionKey}:${typeof record.messageSeq === "number" ? record.messageSeq : Date.now()}`,
    chatId,
    senderId,
    msgType: "text",
    text: parsed.body,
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
      const result = await client.request<{ sessions?: unknown }>("sessions.list", {
        limit: 500,
      })
      const rows = Array.isArray(result?.sessions) ? result.sessions : []
      for (const row of rows) {
        const key =
          row && typeof row === "object" ? (row as Record<string, unknown>).key : null
        if (typeof key === "string" && isWhatsappSessionKey(key)) {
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
  if (typeof sessionKey !== "string" || !isWhatsappSessionKey(sessionKey)) return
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
