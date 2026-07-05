/**
 * Channel Config Adapter — M6b 阶段
 *
 * 将 OpenClaw Gateway 的 Channel 管理能力封装为适配器，
 * 替换此前硬编码在 openclaw-gateway-connector.ts 中的 fetch 直连模式。
 *
 * ## 职责
 *
 * - 渠道配置：通过 Gateway WebSocket RPC 查询/添加/删除 Channel
 * - 消息发送：将 Hermes 的任务负载转换为 Channel 消息，通过 Gateway 投递
 * - 状态查询：查询每个渠道的健康状态和在线状态
 * - 故障隔离：单个渠道配置失败不影响其他渠道（每个渠道独立 try/catch）
 *
 * ## 与 openclaw-gateway-connector.ts 的关系
 *
 * 旧的 openclaw-gateway-connector.ts 通过 HTTP POST 直接 fetch 到
 * OPENCLAW_GATEWAY_BASE_URL/channels/{channel}/send，不经过 WebSocket RPC。
 * 本 Adapter 替代该路径，统一通过 GatewayClient（WebSocket RPC）通信。
 *
 * ## 凭据管理
 *
 * Channel 凭据（如 Telegram Bot Token）通过项目 SecretRef 机制管理：
 * 1. 当调用 addChannel 时，凭据从 Prisma secrets 表解密获取
 * 2. 注入到 Gateway RPC 调用的 params 中
 * 3. 禁止从 .openclaw.json 或本地 keychain 读取 — 对齐 M5 阶段 Hermes 凭据处理原则
 *
 * @module apps/web
 */

import type { GatewayClient } from "./gateway-client"

// ============================================================
// 类型定义
// ============================================================

/** OpenClaw 支持的 Channel 类型。 */
export type ChannelType =
  | "telegram" | "whatsapp" | "discord" | "slack" | "signal"
  | "imessage" | "googlechat" | "irc" | "msteams" | "matrix"
  | "line" | "zalo" | "sms" | "email" | "webhook"

/** Channel 配置（精简，对齐 openclaw channels add 参数）。 */
export interface ChannelConfig {
  /** 渠道类型。 */
  channel: ChannelType
  /** 账户显示名。 */
  name?: string
  /** Bot Token 或凭据。 */
  token?: string
  /** 账户 ID（多账户场景下区分）。 */
  accountId?: string
}

/** Channel 健康状态。 */
export type ChannelHealth = "healthy" | "degraded" | "down" | "unconfigured" | "unknown"

/** Channel 状态摘要。 */
export interface ChannelStatus {
  channel: string
  name?: string
  health: ChannelHealth
  lastHeartbeat?: string
  connectedSince?: string
  error?: string
}

/** 消息发送输入。 */
export interface SendMessageInput {
  /** 目标渠道。 */
  channel: ChannelType
  /** 目标地址（如 Telegram @username 或电话号码）。 */
  target: string
  /** 消息正文。 */
  body: string
  /** 消息主题（仅 email 等支持该字段的渠道）。 */
  subject?: string
  /** 幂等键（Gateway 层去重）。 */
  idempotencyKey?: string
  /** 透传元数据。 */
  metadata?: Record<string, unknown>
}

/** 消息发送结果。 */
export interface SendMessageOutput {
  ok: boolean
  messageId?: string
  error?: string
  channel: string
  sentAt: string
}

// ============================================================
// ChannelConfigAdapter
// ============================================================

export class ChannelConfigAdapter {
  private readonly gateway: GatewayClient

  constructor(gateway: GatewayClient) {
    this.gateway = gateway
  }

  // ============================================================
  // 渠道配置
  // ============================================================

  /**
   * 通过 Gateway RPC 配置一个新渠道。
   *
   * @param config - 渠道配置
   * @param secrets - 凭据注入（来自 Prisma secrets 表解密后的值）
   */
  async addChannel(config: ChannelConfig, secrets?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    try {
      const token = config.token ?? secrets?.[`${config.channel}_token`] ?? secrets?.OPENCLAW_CHANNEL_TOKEN
      await this.gateway.call("channels/add", {
        channel: config.channel,
        name: config.name,
        token,
        account: config.accountId,
      })
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `配置渠道 ${config.channel} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 查询所有已配置渠道的状态。
   *
   * 每个渠道独立查询，一个失败不影响其他。
   * 这是"多渠道路由"基本健壮性要求的实现。
   */
  async listChannels(): Promise<ChannelStatus[]> {
    try {
      const status = await this.gateway.call<{ channels?: Record<string, unknown> }>("status")
      const channelSummary = (status as Record<string, unknown>)?.channelSummary as Array<Record<string, unknown>> ?? []

      return channelSummary.map((c) => ({
        channel: (c.channel as string) ?? "unknown",
        name: c.name as string | undefined,
        health: (c.health as ChannelHealth) ?? "unknown",
        lastHeartbeat: c.lastHeartbeat as string | undefined,
        connectedSince: c.connectedSince as string | undefined,
        error: c.error as string | undefined,
      }))
    } catch (err) {
      return [{
        channel: "all",
        health: "unknown",
        error: `查询渠道状态失败: ${err instanceof Error ? err.message : String(err)}`,
      }]
    }
  }

  /**
   * 查询单个渠道的健康状态。
   *
   * @param channel - 渠道名
   */
  async getChannelHealth(channel: ChannelType): Promise<ChannelStatus> {
    try {
      // 通过 status 查询该渠道（RPC 中没有专门的单渠道查询方法）
      const all = await this.listChannels()
      const found = all.find((c) => c.channel === channel)
      return found ?? { channel, health: "unconfigured" }
    } catch (err) {
      return {
        channel,
        health: "unknown",
        error: `查询渠道 ${channel} 健康状态失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 删除一个渠道配置。
   *
   * @param channel - 渠道名
   * @param accountId - 账户 ID（多账户场景）
   */
  async removeChannel(channel: ChannelType, accountId?: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.call("channels/remove", { channel, account: accountId })
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `删除渠道 ${channel} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  // ============================================================
  // 消息发送
  // ============================================================

  /**
   * 通过 Gateway 发送消息到指定渠道。
   *
   * 这是 M6b 阶段替换"Mock 消息发送"的核心方法。
   * 与旧的 openclaw-gateway-connector.ts 相比：
   * - 旧：HTTP POST → OPENCLAW_GATEWAY_BASE_URL/channels/{channel}/send
   * - 新：WebSocket RPC → GatewayClient.call("channels/send", {...})
   *
   * @param input - 消息发送输入
   * @returns 发送结果
   */
  async sendMessage(input: SendMessageInput): Promise<SendMessageOutput> {
    try {
      const result = await this.gateway.call<{ messageId?: string; ok?: boolean; error?: string }>(
        "channels/send",
        {
          channel: input.channel,
          target: input.target,
          message: input.body,
          subject: input.subject,
          idempotencyKey: input.idempotencyKey ?? `idem-${Date.now()}`,
          metadata: input.metadata,
        },
        30000 // Channel 消息发送给更长超时
      )

      return {
        ok: result.ok !== false,
        messageId: result.messageId,
        error: result.error,
        channel: input.channel,
        sentAt: new Date().toISOString(),
      }
    } catch (err) {
      return {
        ok: false,
        error: `发送消息到 ${input.channel} 失败: ${err instanceof Error ? err.message : String(err)}`,
        channel: input.channel,
        sentAt: new Date().toISOString(),
      }
    }
  }
}

// ============================================================
// 工厂函数
// ============================================================

/**
 * 创建 Channel Config Adapter 实例。
 *
 * @param gateway - Gateway 客户端（需已连接）
 * @returns ChannelConfigAdapter 实例
 */
export function createChannelConfigAdapter(gateway: GatewayClient): ChannelConfigAdapter {
  return new ChannelConfigAdapter(gateway)
}
