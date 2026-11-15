/**
 * WhatsApp 渠道接入（OpenClaw 个人号协议）— P4-5
 *
 * 个人号协议无官方 webhook：入站经 Gateway WS 订阅会话消息流，出站走 gateway
 * send RPC（见 outbound.ts sendWhatsappText）。
 *
 * ## 订阅协议（2026-11-13 服务器实测，OpenClaw 2026.11.2）
 *
 * - **≥2026.11.2**：`sessions.subscribe {}` 全量投影订阅（官方 Control UI 同款）。
 *   旧式逐会话 `sessions.messages.subscribe` 的连接不在服务端投影状态内，
 *   session.message 被过滤——实测连出站消息广播都收不到。投影订阅后
 *   session.message 携带消息正文，sessions.changed 仅作行变更通知。
 * - **≤2026.6（legacy 回退）**：sessions.messages.subscribe 仅接受精确
 *   sessionKey（无通配），采用「sessions.list 枚举 → 按需订阅」两段式 +
 *   sessions.changed 增量订阅。
 *
 * ## 消息识别（两代投影差异）
 *
 * - whatsapp 专属会话键（agent:<id>:whatsapp[:<account>]:direct|group:<peer>）：
 *   转录投影带 `[WhatsApp <from> <ts>] <sender>: <body>` 信封（旧版）；
 * - **main 主会话（agent:<id>:main，默认 dmScope=main 多渠道共享）**：
 *   2026.11.2 的 user 消息投影**无信封**（content 为原文），渠道真相源是
 *   消息级 `message.__openclaw.transport.channel === "whatsapp"`（元数据经
 *   attachOpenClawTranscriptMeta 保留进广播）；对端从广播 payload 的会话级
 *   delivery.route.origin.from 提取（agent sqlite 实证字段存在）。
 *
 * 回环防护（三层）：
 * - role 过滤：转录 role=assistant/system 不回灌（agent 自身回复）
 * - (self) 信封过滤：个人号自身发言的 DM 回声（legacy 信封路径）
 * - 出站登记：send RPC 响应 messageId 登记（登记表由 outbound.ts 维护），
 *   session.message 命中即丢弃（含 2026.11.2 的 transport.messageId）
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

/** 消息级 OpenClaw 元数据（2026-11-2 转录投影：渠道与原生消息 ID 挂在 __openclaw） */
export interface WhatsappOpenClawMeta {
  channel: string | null
  /** 渠道原生消息 ID（Baileys ID；用于出站回声与幂等） */
  nativeMessageId: string | null
  conversationRef: string | null
  senderIsOwner: boolean | null
}

/** 从消息投影提取 __openclaw 元数据（不存在时字段为 null，不抛错） */
export function extractOpenClawMeta(message: unknown): WhatsappOpenClawMeta {
  const empty: WhatsappOpenClawMeta = {
    channel: null,
    nativeMessageId: null,
    conversationRef: null,
    senderIsOwner: null,
  }
  if (!message || typeof message !== "object") return empty
  const meta = (message as Record<string, unknown>)["__openclaw"]
  if (!meta || typeof meta !== "object") return empty
  const record = meta as Record<string, unknown>
  const transport = record.transport && typeof record.transport === "object"
    ? (record.transport as Record<string, unknown>)
    : null
  return {
    channel: typeof transport?.channel === "string" ? transport.channel : null,
    nativeMessageId: typeof transport?.messageId === "string" ? transport.messageId : null,
    conversationRef:
      typeof transport?.conversationRef === "string" ? transport.conversationRef : null,
    senderIsOwner: typeof record.senderIsOwner === "boolean" ? record.senderIsOwner : null,
  }
}

// ============================================================
// 入站处理
// ============================================================

async function handleSessionMessagePayload(payload: unknown): Promise<void> {
  if (!payload || typeof payload !== "object") return
  const record = payload as Record<string, unknown>
  const sessionKey = typeof record.sessionKey === "string" ? record.sessionKey : null
  if (!sessionKey) return

  const meta = extractOpenClawMeta(record.message)
  const metaChannel = meta.channel

  // 快筛：whatsapp 会话键 / main 主会话（默认 dmScope=main 的私聊落点）/
  // 消息级 __openclaw 元数据标注的 whatsapp 渠道（2026.11.2 新投影：main 会话
  // 多渠道共享，键与信封都不可靠，消息级 transport.channel 才是真相源）。
  if (
    !isWhatsappSessionKey(sessionKey) &&
    !isMainScopeSessionKey(sessionKey) &&
    metaChannel !== "whatsapp"
  ) {
    return
  }

  const { role, text } = extractRoleAndText(record.message)
  // 回环防护 ①：agent 自身回复（assistant/system）不回灌
  if (role && role !== "user") return
  if (!text || !text.trim()) return

  const messageId =
    typeof record.messageId === "string" && record.messageId
      ? record.messageId
      : meta.nativeMessageId
  // 回环防护 ②：出站 send RPC 登记的 messageId 命中即丢弃
  if (messageId && isRecentOutboundMessageId(messageId)) {
    logger.info("[im/whatsapp-gateway] 出站回声命中，丢弃", { sessionKey, messageId })
    return
  }

  // 回环防护 ③（(self) 回声）/ 群消息缺发送者：由纯函数判定。
  // main 会话（多渠道共享）：优先用消息级 transport.channel 认领，不再要求
  // [WhatsApp ...] 信封（2026.11.2 投影 user content 无信封——2026-11-13 实测）。
  let target = resolveWhatsappInboundTarget(sessionKey, text)
  if (!target && metaChannel === "whatsapp" && isMainScopeSessionKey(sessionKey)) {
    // main 会话 + WhatsApp 元数据：对端从会话级 route 兜底（DM 场景对端即发送者）
    const sessionRouteFrom = extractSessionRouteFrom(record)
    if (!sessionRouteFrom) {
      logger.warn(
        "[im/whatsapp-gateway] main 会话 WhatsApp 消息缺少会话 route 对端，丢弃（dump 结构供校准）",
        { sessionKey, payloadKeys: Object.keys(record), metaConversationRef: meta.conversationRef },
      )
      return
    }
    target = { chatType: "direct", chatId: sessionRouteFrom, senderId: sessionRouteFrom, body: text }
  }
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

/**
 * 从广播 payload 提取会话级 route 对端（DM 对端手机号/JID）。
 *
 * 2026.11.2 广播 payload 携带 sessionSnapshot（buildGatewaySessionSnapshot），
 * 其中 session.delivery.route.origin.from 为对端标识（agent sqlite 实证：
 * session_nodes.entry_json.delivery.route.origin.from="+8618578793222"）。
 * 字段位置存在多形态可能（session.delivery / session.route / 顶层 route），
 * 逐层尽力提取；都取不到返回 null（调用方 dump 日志校准）。
 */
function extractSessionRouteFrom(payload: Record<string, unknown>): string | null {
  const candidates: unknown[] = []
  const session = payload.session
  if (session && typeof session === "object") {
    const s = session as Record<string, unknown>
    candidates.push(s.delivery, s.route, s.origin)
    const delivery = s.delivery
    if (delivery && typeof delivery === "object") {
      const d = delivery as Record<string, unknown>
      candidates.push(d.route, d.origin, d.target)
    }
  }
  candidates.push(payload.delivery, payload.route, payload.origin)
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue
    const rec = c as Record<string, unknown>
    const from = typeof rec.from === "string" ? rec.from : null
    if (from && /\d{6,}/.test(from.replace(/\D/g, ""))) return from
    const to = typeof rec.to === "string" ? rec.to : null
    if (to && /\d{6,}/.test(to.replace(/\D/g, ""))) return to
  }
  return null
}

// ============================================================
// 订阅发现（gateway 无通配订阅 → 发现后按需精确订阅）
// ============================================================

const subscribedKeys = new Set<string>()
let unsubscribers: Array<() => void> = []
let started = false
let resubscribeInFlight: Promise<void> | null = null
/** true = 已建立 sessions.subscribe 投影订阅（2026.11.2+），无需逐会话订阅 */
let projectionSubscribed = false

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

/**
 * 建立会话事件投影订阅（OpenClaw ≥2026.11.2 事件协议，2026-11-13 实测）。
 *
 * `sessions.subscribe {}` 是官方 Control UI 的订阅方式：空参数、全量投影，
 * 订阅后连接进入"当前投影"状态，session.message / sessions.changed 才会
 * 推送（服务端 prepareSessionEventProjection 对非投影连接直接过滤——
 * 2026-11-13 服务器实测：旧式逐会话 sessions.messages.subscribe 订阅后
 * 连真实的出站消息广播都收不到）。
 *
 * 保留逐会话 messages.subscribe 作为 ≤2026.6 旧网关的兼容路径：先发投影
 * 订阅，失败（方法不存在）时回退旧枚举订阅。
 */
async function resubscribeAllWhatsappSessions(): Promise<void> {
  if (resubscribeInFlight) return resubscribeInFlight
  resubscribeInFlight = (async () => {
    const client = getGatewayWsClient()
    subscribedKeys.clear()
    try {
      await client.request("sessions.subscribe", {}, { timeoutMs: 15_000 })
      projectionSubscribed = true
      logger.info("[im/whatsapp-gateway] 会话事件投影订阅完成（sessions.subscribe）")
      return
    } catch (err) {
      logger.warn("[im/whatsapp-gateway] sessions.subscribe 不可用（旧网关），回退逐会话订阅", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
    // ── 旧网关回退：枚举会话逐个订阅 ──────────────────────────────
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
      logger.info("[im/whatsapp-gateway] WhatsApp 会话订阅完成（legacy）", {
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
  // 投影订阅模式（2026.11.2+）：sessions.changed 只是行变更通知（含 phase=message），
  // 消息正文由 session.message 携带，无需按需订阅
  if (projectionSubscribed) return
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
