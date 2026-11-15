/**
 * MessageChannel 通用接口 —— 飞书/企业微信/未来其他 IM 渠道适配器契约
 *
 * ## 范围
 *
 * 本接口面向「私有 IM 协议层」(飞书、企业微信、钉钉 等)，
 * 它们与 OpenClaw Gateway CLI 桥接的 telegram/slack 模式不同：
 * - 有自己的 webhook 校验（Feishu URL challenge / Wecom msg_signature）
 * - 有自己的消息体格式（msg_type / encrypted body）
 * - 不通过 `openclaw channels send` CLI 转发，而是直接通过 HTTPS 调用 IM API
 *
 * 因此，本目录下的适配器是**纯逻辑**实现，**不调用 Gateway CLI**，
 * 也不依赖 prisma。它们依赖通过构造函数注入，便于测试与替换。
 *
 * ## 入站方向
 *
 * `parseIncomingMessage(body) -> IncomingMessage`：
 * 用于 webhook 路由验签后解析消息体，归一化为内部格式。
 * 不写库、不发后续动作 —— 入站消息会进入 Hermes 入站队列(M11+)再决策。
 *
 * ## 出站方向
 *
 * `buildSendPayload(target, body, opts?)`：
 * 用于上游发送动作（暂未在本任务中调用，预留给 send-side 业务）。
 * 返回的是「待 POST 给 IM 平台的 payload」，调用方负责实际 fetch。
 *
 * @module openclaw-adapter
 */

/** 归一化的入站消息。 */
export interface IncomingMessage {
  /** 渠道类型。 */
  channelType: "feishu" | "wecom" | "telegram" | "discord" | "slack"
  /** 发送方 ID（飞书 open_id / 企微 user_id）。 */
  senderId: string
  /** 会话 ID（群聊 ID 或单聊 ID）。 */
  chatId?: string
  /** 消息 ID（用于去重 / 关联）。 */
  messageId: string
  /** 消息类型（text / image / event 等）。 */
  messageType: string
  /** 文本内容（非文本类型可能为 undefined）。 */
  text?: string
  /** 时间戳（毫秒）。 */
  timestamp?: number
  /** 原始 payload（调试用）。 */
  raw: unknown
}

/** 出站发送选项。 */
export interface SendOpts {
  /** 消息类型（默认 "text"）。 */
  msgType?: "text" | "interactive" | string
  /** 业务透传字段，会被原样注入 payload。 */
  extras?: Record<string, unknown>
}

/**
 * 消息渠道适配器接口。
 *
 * 所有适配器（Feishu / Wecom / 未来钉钉 等）必须实现：
 * 1. verifyWebhook: webhook 路由验签
 * 2. parseIncomingMessage: webhook 体解析
 * 3. buildSendPayload: 出站 payload 组装
 */
export interface MessageChannel {
  readonly channelType: "feishu" | "wecom" | "telegram" | "discord" | "slack"
  /**
   * 验证 webhook 请求是否合法。
   * 返回 true 表示通过，应继续解析；返回 false 应返回 401。
   */
  verifyWebhook(headers: Record<string, string>, body: string): boolean
  /**
   * 解析入站消息体为归一化的 IncomingMessage。
   * 必须在 verifyWebhook 返回 true 后再调用。
   */
  parseIncomingMessage(body: unknown): IncomingMessage
  /**
   * 组装出站发送 payload。
   * 返回的对象是「待 POST 给 IM 平台 API 的请求体」，由调用方负责实际请求。
   */
  buildSendPayload(target: string, body: string, opts?: SendOpts): unknown
}
