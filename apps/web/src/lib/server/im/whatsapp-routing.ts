/**
 * WhatsApp 会话键 / 信封路由纯函数（无 I/O，可单测）
 *
 * 从 whatsapp-gateway.ts 抽出，覆盖两代 OpenClaw 会话语义：
 * - whatsapp 专属键：`agent:<id>:whatsapp[:<account>]:direct|group:<peer>`
 * - main 主会话：`agent:<id>:main`（OpenClaw `session.dmScope` 默认 `main`，
 *   所有私聊折叠进主会话，键里没有渠道段）
 *
 * main 主会话只能靠转录信封 `[WhatsApp <from> <ts>] ...` 判别渠道；若不处理，
 * 默认配置下 WhatsApp 私聊入站会全部静默丢弃（2026-11-10 升级审查发现）。
 *
 * @module im/whatsapp-routing
 */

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

/** 主会话键（agent:<agentId>:main） */
export function isMainScopeSessionKey(sessionKey: string): boolean {
  return /^agent:[^:]+:main$/.test(sessionKey)
}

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

export interface WhatsappInboundTarget {
  chatType: "direct" | "group"
  /** 回复目标：群 JID 或对端 E.164/JID */
  chatId: string
  /** 发送者：群内真实发送者 / 私聊对端 */
  senderId: string
  body: string
}

/**
 * 会话消息 → WhatsApp 入站目标（纯函数，无 I/O）。
 *
 * 两条路径：
 * - whatsapp 会话键（dmScope=per-channel-peer / 群会话）：对端来自键，群发送者
 *   来自信封；
 * - main 主会话（默认 dmScope=main）：仅当正文以 `[WhatsApp ...]` 信封开头才
 *   认领，避免把同一主会话里的 Web/Telegram 消息误当 WhatsApp；对端取信封里的
 *   发送者。
 *
 * 返回 null 表示「不是可路由的 WhatsApp 入站消息」（自身回声、空正文、群消息
 * 缺发送者、主会话非 WhatsApp 信封）。
 */
export function resolveWhatsappInboundTarget(
  sessionKey: string,
  rawText: string,
): WhatsappInboundTarget | null {
  const text = rawText.trim()
  if (!text) return null
  const parsed = parseWhatsappEnvelopeText(text)
  if (parsed.isSelfEcho) return null

  const ref = parseWhatsappSessionKey(sessionKey)
  if (!ref) {
    // main scope：键无渠道段，只认明确的 WhatsApp 信封
    if (!/^\[\s*WhatsApp\s+/i.test(text)) return null
    if (!parsed.senderHint || !parsed.body) return null
    return {
      chatType: "direct",
      chatId: parsed.senderHint,
      senderId: parsed.senderHint,
      body: parsed.body,
    }
  }

  if (!parsed.body) return null
  if (ref.chatType === "group") {
    if (!parsed.senderHint) return null
    return {
      chatType: "group",
      chatId: ref.peerId,
      senderId: parsed.senderHint,
      body: parsed.body,
    }
  }
  return {
    chatType: "direct",
    chatId: ref.peerId,
    senderId: ref.peerId,
    body: parsed.body,
  }
}
