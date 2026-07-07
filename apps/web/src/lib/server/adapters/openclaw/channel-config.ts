/**
 * Channel Config Adapter — M6b 阶段
 *
 * 将 OpenClaw Gateway 的 Channel 管理能力封装为适配器。
 *
 * ## 职责
 *
 * - 渠道配置：通过 Gateway CLI 桥接查询/添加/删除 Channel
 * - 消息发送：将 Hermes 的任务负载转换为 Channel 消息，通过 Gateway 投递
 * - 状态查询：查询每个渠道的健康状态和在线状态
 * - 故障隔离：单个渠道配置失败不影响其他渠道（每个渠道独立 try/catch）
 *
 * ## 传输模式
 *
 * GatewayClient 是 **CLI Bridge** 模式（每次调用 spawnSync 一个独立
 * openclaw 子进程），不是 WebSocket RPC。本 Adapter 通过 GatewayClient
 * 暴露的具体方法（addChannel / removeChannel / listChannels / sendMessage）
 * 与 Gateway 通信，而不是通过泛型 RPC。
 *
 * ## 凭据管理
 *
 * Channel 凭据（如 Telegram Bot Token）通过项目 SecretRef 机制管理：
 * 1. 当调用 addChannel 时，凭据从 Prisma secrets 表解密获取
 * 2. 注入到 Gateway CLI 子进程的环境变量中（不出现于 argv，避免进程列表泄露）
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
  | "feishu" | "wecom"

/** Channel 配置（精简，对齐 openclaw channels add 参数）。 */
export interface ChannelConfig {
  /** 渠道类型。 */
  channel: ChannelType
  /** 账户显示名（仅用于本地展示，CLI 版本不消费）。 */
  name?: string
  /** Bot Token 或凭据。 */
  token?: string
  /** 账户 ID（多账户场景下区分 — CLI 版本暂不消费，仅作为入参透传以便上层记录）。 */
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
  // ─── P3-1（2026-07-07）：设备/会话状态扩展 ──────────────────────────
  /** 设备状态字符串（来自 Gateway status.channelSummary，如 "online"/"offline"）。 */
  deviceStatus?: string
  /** 设备是否在线（基于 deviceStatus 推导：online/connected 视为 true）。 */
  deviceOnline?: boolean
  /** 该渠道的活跃会话数（来自 Gateway status.sessions.recent 聚合，无数据时 undefined）。 */
  activeSessions?: number
  /** 最近一次消息投递时间（来自会话最近活动时间戳，无数据时 undefined）。 */
  lastDeliveryAt?: string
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

/** 单行 `channels list` 输出解析后的形态。 */
interface ChannelListLine {
  channel?: string
  name?: string
  health?: string
  lastHeartbeat?: string
  connectedSince?: string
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
   * 通过 Gateway CLI 桥接配置一个新渠道。
   *
   * 注意：CLI 版本仅支持 `channel + token`，不接受额外的 `name`/`accountId` 参数。
   * 详细名/账户 ID 仅在本地日志中保留，不下发到 Gateway。
   *
   * @param config - 渠道配置
   * @param secrets - 凭据注入（来自 Prisma secrets 表解密后的值）
   */
  async addChannel(config: ChannelConfig, secrets?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    try {
      const token = config.token ?? secrets?.[`${config.channel}_token`] ?? secrets?.OPENCLAW_CHANNEL_TOKEN
      if (!token) {
        return { ok: false, error: `渠道 ${config.channel} 缺少凭据（token）` }
      }
      await this.gateway.addChannel(config.channel, token)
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
   * 通过 `channels list --json` 获取 JSON 输出并解析为 ChannelStatus[]。
   * 解析失败返回单条带 error 的占位记录（不抛出）。
   *
   * P3-1（2026-07-07）：并行查询 `gateway.status()` 获取设备/会话状态，
   * 合并到每个 ChannelStatus 中（status 查询失败不阻断主流程，仅丢失扩展字段）。
   */
  async listChannels(): Promise<ChannelStatus[]> {
    let raw: string
    try {
      raw = await this.gateway.listChannels()
    } catch (err) {
      return [{
        channel: "all",
        health: "unknown",
        error: `查询渠道状态失败: ${err instanceof Error ? err.message : String(err)}`,
      }]
    }

    // 尝试从 CLI 输出中提取 JSON（输出可能包含 ANSI 和日志行）
    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      return [{
        channel: "all",
        health: "unknown",
        error: `无法解析渠道列表 JSON（前 200 字符: ${raw.slice(0, 200)}）`,
      }]
    }

    let parsedChannels: ChannelStatus[]
    try {
      const data = JSON.parse(jsonMatch[0]) as { chat?: Record<string, unknown> }
      const chat = data.chat
      if (!chat || Object.keys(chat).length === 0) {
        return [] // 无已配置渠道
      }

      parsedChannels = []
      for (const [channelKey, detail] of Object.entries(chat)) {
        const detailObj = detail as Record<string, unknown> | null | undefined
        parsedChannels.push({
          channel: channelKey,
          name: typeof detailObj?.name === "string" ? detailObj.name : undefined,
          health: (typeof detailObj?.health === "string" ? detailObj.health : "unknown") as ChannelHealth,
          lastHeartbeat: typeof detailObj?.lastHeartbeat === "string" ? detailObj.lastHeartbeat : undefined,
          connectedSince: typeof detailObj?.connectedSince === "string" ? detailObj.connectedSince : undefined,
        })
      }
    } catch {
      return [{
        channel: "all",
        health: "unknown",
        error: `JSON 解析失败（前 200 字符: ${raw.slice(0, 200)}）`,
      }]
    }

    // ─── P3-1: 合并设备/会话状态 ───────────────────────────────────────
    // 并行查询 Gateway status 获取 channelSummary（设备状态）与 sessions（会话计数）
    // 查询失败不阻断主流程，仅丢失扩展字段（deviceStatus/deviceOnline/activeSessions/lastDeliveryAt）
    try {
      const gwStatus = await this.gateway.status()

      // 1. 合并 channelSummary → deviceStatus / deviceOnline
      const statusMap = new Map(
        (gwStatus.channelSummary ?? []).map((s) => [s.channel, s.status])
      )
      for (const ch of parsedChannels) {
        const devStatus = statusMap.get(ch.channel)
        if (devStatus) {
          ch.deviceStatus = devStatus
          ch.deviceOnline = devStatus === "online" || devStatus === "connected"
        }
      }

      // 2. 聚合 sessions.recent → 每个渠道的 activeSessions 与 lastDeliveryAt
      //    GatewayStatus.sessions.recent 是一个扁平数组，每项可能包含 channel 字段
      const recentSessions = gwStatus.sessions?.recent ?? []
      const sessionByChannel = new Map<string, { count: number; lastAt?: string }>()
      for (const sess of recentSessions) {
        const sessChannel = typeof sess["channel"] === "string" ? sess["channel"] : undefined
        if (!sessChannel) continue
        const entry = sessionByChannel.get(sessChannel) ?? { count: 0 }
        entry.count += 1
        // 尝试从会话项提取时间戳字段（兼容 ts/timestamp/lastActivityAt 多种命名）
        const ts =
          (typeof sess["ts"] === "string" ? sess["ts"] : undefined) ??
          (typeof sess["timestamp"] === "string" ? sess["timestamp"] : undefined) ??
          (typeof sess["lastActivityAt"] === "string" ? sess["lastActivityAt"] : undefined)
        if (ts && (!entry.lastAt || ts > entry.lastAt)) {
          entry.lastAt = ts
        }
        sessionByChannel.set(sessChannel, entry)
      }
      for (const ch of parsedChannels) {
        const entry = sessionByChannel.get(ch.channel)
        if (entry) {
          ch.activeSessions = entry.count
          ch.lastDeliveryAt = entry.lastAt
        }
      }
    } catch {
      // status 查询失败：保留基础字段，扩展字段保持 undefined（故障隔离）
    }

    return parsedChannels
  }

  /**
   * 查询单个渠道的健康状态。
   *
   * @param channel - 渠道名
   */
  async getChannelHealth(channel: ChannelType): Promise<ChannelStatus> {
    try {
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
   * @param _accountId - 账户 ID（CLI 版本暂不支持多账户，仅签名层保留）
   */
  async removeChannel(channel: ChannelType, _accountId?: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.removeChannel(channel)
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
   * 内部委托给 GatewayClient.sendMessage（spawnSync 独立 CLI 子进程）。
   * 凭据（若提供）通过环境变量注入而非 argv，避免进程列表泄露。
   *
   * @param input - 消息发送输入
   * @returns 发送结果
   */
  async sendMessage(input: SendMessageInput): Promise<SendMessageOutput> {
    try {
      const token = input.metadata?.token as string | undefined
      const output = await this.gateway.sendMessage(
        input.channel,
        input.target,
        input.body,
        input.subject,
        token
      )

      // CLI 输出包含 message id（格式：`ok <id>` 或 JSON）。简单解析首段非空 token 作为 messageId。
      const messageId = parseMessageId(output)

      return {
        ok: true,
        messageId,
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

// ============================================================
// 内部辅助
// ============================================================

/**
 * 解析单行 `channels list` 输出。
 *
 * 支持两种格式：
 * 1) JSON 行：`{"channel":"telegram","name":"bot1","health":"healthy"}`
 * 2) 空格分隔：`telegram bot1 healthy`
 *
 * 返回 null 表示该行无法解析（注释、空行）。
 */
function parseChannelListLine(line: string): ChannelListLine | null {
  if (line.startsWith("//") || line.startsWith("#")) return null
  if (line.startsWith("{")) {
    try {
      return JSON.parse(line) as ChannelListLine
    } catch {
      return null
    }
  }
  const parts = line.split(/\s+/)
  if (parts.length < 1) return null
  const [channel, name, health] = parts
  return { channel, name, health }
}

/** 从 `channels send` 输出提取 messageId（粗略解析：取首段非空 token 或 JSON.messageId）。 */
function parseMessageId(output: string): string | undefined {
  const trimmed = output.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as { messageId?: string; id?: string }
      return obj.messageId ?? obj.id
    } catch {
      /* fallthrough */
    }
  }
  // 兜底：取首段空白分隔 token
  const first = trimmed.split(/\s+/)[0]
  return first ?? undefined
}
