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

import crypto from "crypto"
import { ApprovalTriggerReason, type TaskEnvelope } from "@orrix/agent-os/event-contracts"
import type { GatewayClient } from "./gateway-client"
import { getGatewayWsClient } from "./gateway-ws-client"
import type { Prisma } from "@/generated/prisma-v3/client"
import { createExecutionEvent } from "@orrix/agent-os/adapter"
import { logger } from "@/lib/logger"
// P1-7 收口（2026-11-11）：审批租约 DB 校验抽为中立原语，与配置医生共用同一实现
import { ApprovalLeaseValidationError, verifyApprovalLease } from "@/lib/server/approval-lease"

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

// ============================================================
// Connector Channel 注册契约（v3.44 — 统一 channel registry 与 connector executor）
// 对齐 AGENTS.md §12.2.3 统一方向：A 套（channel-config）作为 registry，
// B 套（email/http/openclaw-gateway connector）作为 executor，
// 通过 ConnectorLease 桥接（§3.1.1 CapabilityRegistration）。
// ============================================================

/**
 * Connector Channel 类型枚举（与 chat channel 区分）。
 *
 * - http: HTTP 出站连接器（http-connector.ts）
 * - email: SMTP 出站连接器（email-connector.ts）
 * - openclaw-gateway: OpenClaw Gateway 桥接执行器（channel-bridge.ts 经 CLI gateway-client 路由）
 */
export type ConnectorChannelType = "http" | "email" | "openclaw-gateway"

/**
 * Channel 注册输入契约。
 *
 * v3.44.03-dev 修正：taskId / workflowRunId / traceId / idempotencyKey / agentId
 * 改为必填（复审要求：所有执行操作必须绑定 workflowRunId/taskId）。
 */
export interface ChannelConfigInput {
  /** 渠道 ID（通常等于 Connector.id）。 */
  channelId: string
  /** Connector channel 类型（http/email/openclaw-gateway）。 */
  channelType: ConnectorChannelType
  /** 渠道配置（SMTP host/port、HTTP baseURL、Gateway endpoint 等）。 */
  config: Record<string, unknown>
  /** 工作空间 ID（RBAC 租户隔离）。 */
  workspaceId: string
  /** 发起该动作的 Agent ID（§3.3 TaskEnvelope 必备字段）。 */
  agentId: string
  /** 行业包 ID（§3.3 TaskEnvelope 必备字段，缺省为 "default"）。 */
  industryId?: string
  /** 关联任务 ID（§3.3 必备字段，贯穿四层日志链）。 */
  taskId: string
  /** 关联工作流运行 ID（§v3.28 四层日志链顶层关联）。 */
  workflowRunId: string
  /** 端到端追踪 ID（贯穿 ConnectorLease → AuditLog → ActionReceipt）。 */
  traceId: string
  /** 幂等键（§3.4：所有动作必须具备）。 */
  idempotencyKey: string
  /** 请求发起人（用于审计 actor）。 */
  actor?: string
}

/**
 * Channel 注册结果契约。
 *
 * v3.44.03-dev：扩展为包含闭环证据（taskId/workflowRunId/traceId/eventId/receiptId）。
 */
export interface ChannelRegistration {
  /** 渠道 ID。 */
  channelId: string
  /** Connector channel 类型。 */
  channelType: ConnectorChannelType
  /** 注册状态：active=已激活，pending_approval=等待审批，error=注册失败。 */
  status: "active" | "pending_approval" | "error"
  /** 签发的 ConnectorLease token（status=active 时可用）。 */
  leaseToken?: string
  /** 关联的 ApprovalCheckpoint ID（status=pending_approval 时返回）。 */
  approvalCheckpointId?: string
  /** 注册时刻（ISO-8601）。 */
  registeredAt: string
  /** 错误信息（status=error 时返回）。 */
  error?: string
  // ─── v3.44.03-dev 闭环证据 ──────────────────────────────────
  /** 关联任务 ID（贯穿四层日志链）。 */
  taskId: string
  /** 关联工作流运行 ID。 */
  workflowRunId: string
  /** 端到端追踪 ID。 */
  traceId: string
  /** 幂等键。 */
  idempotencyKey: string
  /** 注册完成 ExecutionEvent ID。 */
  eventId?: string
  /** 注册完成 ActionReceipt ID（成功/失败均产生）。 */
  receiptId?: string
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

/**
 * 健康探测超时（毫秒）。
 *
 * 目的：本地 dev 环境未安装 `openclaw` CLI 时，`spawnSync` 找不到可执行文件
 * 不会立即 ENOENT 失败（Windows 上会等满 spawnSync.timeout 30s 后才返回）。
 * 若直接走 `listChannels`，渠道页面需等满 30s 才能渲染"Gateway 不可达"占位。
 * 在 adapter 入口先做一次 3s 健康探测，失败立即返回占位，
 * 将页面响应从 ~30s 降到 ~3s。
 */
const HEALTH_PROBE_TIMEOUT_MS = 3000

/**
 * 给 Promise 加超时控制（不修改 GatewayClient 内部接口）。
 *
 * 实现要点：
 * - 用 Promise.race 限定最大等待时间
 * - 超时后清理 timer，避免泄漏
 * - 保留原 Promise 的 reject 路径，让上层 catch 收到
 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout (${ms}ms)`)), ms)
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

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
   * ## SecretRef 机制（数据链闭环）
   *
   * - 调用方传入 `config.token`（明文，仅本次调用生命周期内存在）
   * - 当 `persistSecretRef` 为真时，本方法将 token 加密持久化到 Prisma `Secret` 表，
   *   返回 `secretId` 作为 SecretRef；后续调用方可凭 secretId 解密还原 token
   * - 明文 token 不写日志、不入 argv、不持久化为明文
   * - CLI 子进程通过 env 注入 token，调用结束后 env 即释放
   *
   * 注意：CLI 版本仅支持 `channel + token`，不接受额外的 `name`/`accountId` 参数。
   * 详细名/账户 ID 仅在本地日志中保留，不下发到 Gateway。
   *
   * @param config - 渠道配置（含明文 token）
   * @param options.persistSecretRef - 是否将 token 加密持久化为 SecretRef（默认 true）
   * @param options.userId - SecretRef 归属用户（持久化时必填）
   * @param options.workspaceId - SecretRef 归属工作空间（持久化时必填）
   * @param options.existingSecretId - 复用已有 SecretRef（更新场景，跳过创建）
   * @param secrets - 兜底凭据注入（来自 Prisma secrets 表解密后的值，仅当 config.token 缺失时使用）
   */
  async addChannel(
    config: ChannelConfig,
    options?: {
      persistSecretRef?: boolean
      userId?: string
      workspaceId?: string
      existingSecretId?: string
    },
    secrets?: Record<string, string>,
  ): Promise<{ ok: boolean; error?: string; secretId?: string }> {
    try {
      // ── 1. 解析 token：优先 config.token，其次已存在的 SecretRef，最后兜底 env secrets ──
      let token = config.token
      let secretId: string | undefined = options?.existingSecretId

      // 已有 SecretRef：从 Prisma Secret 表解密还原 token
      if (!token && secretId) {
        const decrypted = await resolveChannelSecret(secretId)
        if (decrypted.ok) {
          token = decrypted.value
        } else {
          return { ok: false, error: `SecretRef 解密失败: ${decrypted.error}` }
        }
      }

      // 兜底：从 env secrets 字典读取（向后兼容）
      if (!token) {
        token = secrets?.[`${config.channel}_token`] ?? secrets?.OPENCLAW_CHANNEL_TOKEN
      }

      if (!token) {
        return { ok: false, error: `渠道 ${config.channel} 缺少凭据（token）` }
      }

      // ── 2. 持久化 SecretRef（默认开启，明文 token 加密入库，不再以明文形态留存）──
      const shouldPersist = options?.persistSecretRef ?? true
      if (shouldPersist && !secretId) {
        if (!options?.userId || !options?.workspaceId) {
          return { ok: false, error: "持久化 SecretRef 需要 userId 和 workspaceId" }
        }
        const persisted = await persistChannelSecret({
          channel: config.channel,
          token,
          userId: options.userId,
          workspaceId: options.workspaceId,
          name: config.name,
        })
        if (!persisted.ok) {
          return { ok: false, error: `SecretRef 持久化失败: ${persisted.error}` }
        }
        secretId = persisted.secretId
      }

      // ── 3. 通过 CLI 注入 token 到子进程 env，配置渠道 ──
      await this.gateway.addChannel(config.channel, token)
      return { ok: true, secretId }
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
    // ─── 快速健康探测：避免 CLI 不可达时 spawnSync 阻塞 30s ───────────────
    // 见 HEALTH_PROBE_TIMEOUT_MS 注释
    try {
      await withTimeout(this.gateway.health(), HEALTH_PROBE_TIMEOUT_MS, "health-probe")
    } catch (err) {
      return [{
        channel: "all",
        health: "unknown",
        error: `查询渠道状态失败: ${err instanceof Error ? err.message : String(err)}`,
      }]
    }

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
        if (!detail || typeof detail !== "object") continue
        const detailObj = detail as Record<string, unknown>
        // 两种 CLI 形状兼容：
        // - ≤2026.6：{ name, health, lastHeartbeat, connectedSince }
        // - ≥2026.11：{ accounts: string[], label, installed, origin }
        //   新版本 channels list 不再输出 health，健康态改由 channels.status
        //   RPC 提供；此处保留 unknown，下方 gateway.status 继续补设备态
        const label =
          typeof detailObj.name === "string"
            ? detailObj.name
            : typeof detailObj.label === "string"
              ? detailObj.label
              : undefined
        parsedChannels.push({
          channel: channelKey,
          name: label,
          health: (typeof detailObj.health === "string" ? detailObj.health : "unknown") as ChannelHealth,
          lastHeartbeat: typeof detailObj.lastHeartbeat === "string" ? detailObj.lastHeartbeat : undefined,
          connectedSince: typeof detailObj.connectedSince === "string" ? detailObj.connectedSince : undefined,
        })
      }
    } catch {
      return [{
        channel: "all",
        health: "unknown",
        error: `JSON 解析失败（前 200 字符: ${raw.slice(0, 200)}）`,
      }]
    }

    // ─── 2026.11 升级补全：channels list 不再输出 health ──────────────
    // 新版本 CLI 只给 {accounts,label,installed,origin}，健康态改由
    // channels.status RPC 提供（linked/connected/lastError）。未连接 WS 时
    // 保持 unknown（不阻塞列表展示）。
    try {
      const ws = getGatewayWsClient()
      if (ws.isConnected()) {
        const status = await ws.request<{
          channelAccounts?: Record<string, unknown>
        }>("channels.status", {}, { timeoutMs: 8_000 })
        const accountsByChannel = status?.channelAccounts
        if (accountsByChannel && typeof accountsByChannel === "object") {
          for (const ch of parsedChannels) {
            const accounts = (accountsByChannel as Record<string, unknown>)[ch.channel]
            if (!Array.isArray(accounts) || accounts.length === 0) continue
            const primary = accounts[0] as Record<string, unknown>
            if (primary.linked === false) ch.health = "down"
            else if (primary.connected === true) ch.health = "healthy"
            else if (primary.linked === true) ch.health = "degraded"
            if (!ch.name && typeof primary.name === "string") ch.name = primary.name
            if (typeof primary.lastError === "string" && primary.lastError) {
              ch.error = primary.lastError
            }
          }
        }
      }
    } catch {
      // 健康态补全失败不影响渠道列表主流程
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
   * ## SecretRef 联动删除
   *
   * 删除渠道时同步删除对应的 SecretRef（Prisma Secret 记录），
   * 防止凭据残留导致数据链断裂或安全风险。
   *
   * @param channel - 渠道名
   * @param options.secretId - 关联的 SecretRef ID（提供时同步删除 Secret 记录）
   * @param options.workspaceId - 工作空间隔离校验
   * @param _accountId - 账户 ID（CLI 版本暂不支持多账户，仅签名层保留）
   */
  async removeChannel(
    channel: ChannelType,
    options?: { secretId?: string; workspaceId?: string },
    _accountId?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.removeChannel(channel)

      // 同步删除关联的 SecretRef（凭据不残留）
      if (options?.secretId) {
        await deleteChannelSecret(options.secretId, options.workspaceId)
      }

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
      // 2026-11-12：优先走 Gateway WS `send` RPC（与 IM 出站同一条链路，
      // 毫秒级、复用运行中的网关）。CLI 桥接仅在 WS 未连接时兜底 —— 旧实现
      // 只走 CLI，且命令本身写错（channels send / --body），自动化通知 100% 失败。
      const ws = getGatewayWsClient()
      if (ws.isConnected()) {
        try {
          const rpc = await ws.request<{ messageId?: unknown; id?: unknown }>(
            "send",
            {
              channel: input.channel,
              to: input.target,
              message: input.body,
              idempotencyKey: crypto.randomUUID(),
            },
            { timeoutMs: 30_000 },
          )
          const messageId =
            typeof rpc?.messageId === "string"
              ? rpc.messageId
              : typeof rpc?.id === "string"
                ? rpc.id
                : undefined
          return {
            ok: true,
            messageId,
            channel: input.channel,
            sentAt: new Date().toISOString(),
          }
        } catch (err) {
          // WS 发送失败（渠道未配置/网关拒绝）→ 继续走 CLI 兜底并保留错误
          logger.warn("[channel-config] WS send 失败，回退 CLI 桥接", {
            channel: input.channel,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      const token = input.metadata?.token as string | undefined
      const output = await this.gateway.sendMessage(
        input.channel,
        input.target,
        input.body,
        input.subject,
        token
      )

      // CLI 输出（--json）形如 {"ok":true,"messageId":"..."} 或纯文本 `ok <id>`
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

  // ============================================================
  // Connector Channel 注册（v3.44 — 统一 channel registry 与 connector executor）
  //
  // 对齐 AGENTS.md §12.2.3：A 套（本类）作为 channel registry，
  // B 套（email/http/openclaw-gateway connector）作为 executor，
  // 通过 ConnectorLease 桥接（§3.1.1 CapabilityRegistration）。
  // ============================================================

  /**
   * 注册一个 connector channel 并签发 ConnectorLease。
   *
   * 流程：
   * 1. 校验 channelId 存在于 Connector 表（若不存在则创建占位记录）
   * 2. 对 openclaw-gateway 类型创建 ApprovalCheckpoint（§6.5 OWNER 审批）
   * 3. 创建 ConnectorLease 记录（status=active 或 pending_approval）
   * 4. 写入 AuditLog action='channel.config.registered'
   * 5. 失败时 deleteMany ChannelConfig + 写 channel.config.rollback
   *
   * @param input - Channel 注册输入
   * @returns ChannelRegistration 结果
   */
  async register(input: ChannelConfigInput): Promise<ChannelRegistration> {
    return registerChannelConfig(input)
  }

  /**
   * 校验 channelId 是否有活跃的 ConnectorLease。
   *
   * 检查项：
   * - ConnectorLease.status === 'active'
   * - ConnectorLease.expiresAt > now
   * - workspaceId 匹配（若提供）
   *
   * @param channelId - 渠道 ID
   * @param workspaceId - 工作空间 ID（可选，用于租户隔离校验）
   * @returns true 表示有活跃租约
   */
  async validate(channelId: string, workspaceId?: string): Promise<boolean> {
    return validateChannelConfig(channelId, workspaceId)
  }
}

// ============================================================
// 独立导出函数（供 connectors/email-connector.ts、http-connector.ts 引用）
//
// 不需要 GatewayClient 实例，直接操作 Prisma + AuditLog + ApprovalCheckpoint。
// ============================================================

/**
 * 默认租约有效期（24 小时，对齐 HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS）。
 */
const DEFAULT_LEASE_DURATION_MS = 24 * 60 * 60 * 1000

/**
 * 注册 connector channel 并签发 ConnectorLease — Hermes 闭环实现。
 *
 * v3.44.03-dev 重构：从 API 直连执行改为 Hermes 控制面闭环。
 *
 * 闭环流程（复审要求）：
 * 1. 构建 TaskEnvelope（13 必备字段，§3.3）
 * 2. 创建 WorkflowRun 记录
 * 3. 执行 validateTaskAutomationLevel 护栏检查（§5.2）
 * 4. 若 GuardrailViolationError → 创建 ApprovalCheckpoint（阻塞式，返回 pending_approval）
 * 5. 审批通过/低风险 → 执行注册（Connector + ConnectorLease）
 * 6. 创建 ExecutionEvent（run.started + run.completed/failed）
 * 7. 创建 ActionReceipt（成功/失败均产生）
 * 8. 写 AuditLog channel.config.registered / channel.config.rollback
 *
 * 治理对齐：
 * - §3.1 核心契约：TaskEnvelope + ExecutionEvent + ActionReceipt
 * - §3.4 幂等与补偿：idempotencyKey + ConnectorLease
 * - §6.2 审计必备：channel.config.registered
 * - §6.5 审批防线：openclaw-gateway 触发审批
 * - §v3.28 四层日志链：workflowRunId + traceId 顶层关联
 */
export async function registerChannelConfig(
  input: ChannelConfigInput,
): Promise<ChannelRegistration> {
  const { prisma } = await import("@/lib/prisma")
  const { writeAuditLog } = await import("@/lib/server/audit")
  const { validateTaskAutomationLevel } = await import("@/lib/server/guardrail")
  const { storeReceipt } = await import("@/lib/server/receipt-store")

  const registeredAt = new Date().toISOString()
  const leaseId = `lease-${crypto.randomUUID()}`
  const { taskId, workflowRunId, traceId, idempotencyKey } = input
  const actor = input.actor ?? "system"
  const industryId = input.industryId ?? "default"

  // openclaw-gateway 类型需要 OWNER 审批（§6.5）
  const requiresApproval = input.channelType === "openclaw-gateway"
  const riskLevel = requiresApproval ? "high" : "medium"
  const automationLevel = requiresApproval ? "L3" : "L2"

  // ─── 1. 构建 TaskEnvelope（§3.3 13 必备字段） ───────────────────────
  const envelope: TaskEnvelope = {
    taskId,
    workflowRunId,
    workspaceId: input.workspaceId,
    industryId,
    agentId: input.agentId,
    actionType: "channel.register",
    input: {
      channelId: input.channelId,
      channelType: input.channelType,
      config: input.config,
    } as Record<string, unknown>,
    automationLevel,
    riskLevel,
    idempotencyKey,
    callbackTarget: "workflow-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0",
  }

  // ─── 2. 创建 WorkflowRun 记录 ──────────────────────────────────────
  try {
    // 查找或创建关联 Workflow
    let workflow = await prisma.workflow.findFirst({
      where: { workspaceId: input.workspaceId, name: { contains: "channel-register" } },
    })
    if (!workflow) {
      workflow = await prisma.workflow.create({
        data: {
          id: `wf-chreg-${crypto.randomUUID()}`,
          workspaceId: input.workspaceId,
          name: "channel-register",
          status: "active",
          nodes: JSON.stringify([{ id: "register", type: "data-write" }]),
          edges: "[]",
        },
      })
    }

    await prisma.workflowRun.create({
      data: {
        id: workflowRunId,
        runId: workflowRunId,
        workspaceId: input.workspaceId,
        workflowId: workflow.id,
        status: "running",
        mode: "sequential",
        triggeredBy: actor,
        envelopeSnapshot: envelope as Prisma.InputJsonValue,
        startedAt: new Date(),
      },
    })
  } catch (err) {
    // WorkflowRun 创建失败 → 直接返回 error（不继续执行）
    const errorMessage = err instanceof Error ? err.message : String(err)
    return {
      channelId: input.channelId,
      channelType: input.channelType,
      status: "error",
      registeredAt,
      error: `WorkflowRun 创建失败: ${errorMessage}`,
      taskId,
      workflowRunId,
      traceId,
      idempotencyKey,
    }
  }

  // ─── 3. 执行护栏检查（§5.2 automation gate） ───────────────────────
  try {
    await validateTaskAutomationLevel(envelope, actor)
  } catch (err) {
    // ─── 4. GuardrailViolationError → 创建 ApprovalCheckpoint（阻塞式） ───
    if (
      err instanceof Error &&
      (err.name === "GuardrailViolationError" || err.message.includes("安全护栏拦截"))
    ) {
      const { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } = await import("@/lib/server/approval")
      let checkpointId: string
      try {
        const checkpoint = await createApprovalCheckpoint({
          workspaceId: input.workspaceId,
          taskId,
          workflowRunId,
          triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
          riskLevel,
          automationLevel,
          actionSummary: `Register ${input.channelType} channel ${input.channelId} (需人工审批)`,
          inputSnapshot: envelope.input,
          policySnapshotVersion: "1.0.0",
          expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
          creator: actor,
        })
        checkpointId = checkpoint.checkpointId
      } catch (e) {
        // 审批点创建失败 → 更新 WorkflowRun 为 failed 并返回
        await prisma.workflowRun.update({
          where: { id: workflowRunId },
          data: { status: "failed", completedAt: new Date(), errorMessage: `审批点创建失败: ${e instanceof Error ? e.message : String(e)}` },
        }).catch(() => {})
        return {
          channelId: input.channelId,
          channelType: input.channelType,
          status: "error",
          registeredAt,
          error: `审批点创建失败: ${e instanceof Error ? e.message : String(e)}`,
          taskId,
          workflowRunId,
          traceId,
          idempotencyKey,
        }
      }

      // 阻塞式：返回 pending_approval，不继续执行注册
      // 更新 WorkflowRun 状态为 paused（等待审批）
      await prisma.workflowRun.update({
        where: { id: workflowRunId },
        data: { status: "paused", errorMessage: `等待审批: ${checkpointId}` },
      }).catch(() => {})

      await writeAuditLog({
        actor,
        action: "channel.config.registered",
        targetType: "connector",
        targetId: input.channelId,
        detail: `Channel registration pending approval: ${input.channelType} ${input.channelId} (checkpoint=${checkpointId})`,
        riskLevel,
        workspaceId: input.workspaceId,
        workflowRunId,
        traceId,
      })

      return {
        channelId: input.channelId,
        channelType: input.channelType,
        status: "pending_approval",
        approvalCheckpointId: checkpointId,
        registeredAt,
        taskId,
        workflowRunId,
        traceId,
        idempotencyKey,
      }
    }
    // 非护栏错误 → 抛出
    throw err
  }

  // ─── 5. 审批通过/低风险 → 执行注册 ──────────────────────────────────
  // 创建 ExecutionEvent: run.started
  const startEvent = createExecutionEvent({
    taskId,
    workflowRunId,
    runtimeId: "openclaw-channel-adapter",
    eventType: "run.started",
    status: "started",
    payload: { channelId: input.channelId, channelType: input.channelType },
    connectorId: input.channelId,
  })
  await prisma.executionEvent.create({
    data: {
      eventId: startEvent.eventId,
      taskId,
      workflowRunId,
      runtimeId: "openclaw-channel-adapter",
      eventType: "run.started",
      status: "started",
      timestamp: new Date(),
      payload: startEvent.payload as Prisma.InputJsonValue,
      connectorId: input.channelId,
      version: "1.0",
      workspaceId: input.workspaceId,
    },
  }).catch(() => {})

  let receiptId: string | undefined
  let eventId: string | undefined

  try {
    // 确保 Connector 记录存在
    const existingConn = await prisma.connector.findUnique({
      where: { id: input.channelId },
    })
    if (!existingConn) {
      await prisma.connector.create({
        data: {
          id: input.channelId,
          workspaceId: input.workspaceId,
          name: `${input.channelType}-connector`,
          iconEmoji: input.channelType === "email" ? "📧" : input.channelType === "http" ? "🌐" : "🔌",
          description: `Auto-registered ${input.channelType} connector`,
          status: "available",
          category: input.channelType === "openclaw-gateway" ? "im" : input.channelType,
          permissions: JSON.stringify(["execute"]),
          usedByAgents: JSON.stringify([]),
          config: input.config as import("@/generated/prisma-v3/client").Prisma.InputJsonValue,
        },
      })
    }

    // 创建 ConnectorLease
    await prisma.connectorLease.create({
      data: {
        leaseId,
        workspaceId: input.workspaceId,
        connectorId: input.channelId,
        taskId,
        runtimeId: "openclaw-runtime",
        expiresAt: new Date(Date.now() + DEFAULT_LEASE_DURATION_MS),
        scope: JSON.stringify(["execute"]),
        maxRiskLevel: requiresApproval ? "high" : "medium",
        status: "active",
        traceId,
        approvalSnapshotId: null,
      },
    })

    // ─── 6. 创建 ExecutionEvent: run.completed ──────────────────────
    const completeEvent = createExecutionEvent({
      taskId,
      workflowRunId,
      runtimeId: "openclaw-channel-adapter",
      eventType: "run.completed",
      status: "completed",
      payload: { channelId: input.channelId, leaseId },
      connectorId: input.channelId,
    })
    await prisma.executionEvent.create({
      data: {
        eventId: completeEvent.eventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-channel-adapter",
        eventType: "run.completed",
        status: "completed",
        timestamp: new Date(),
        payload: completeEvent.payload as Prisma.InputJsonValue,
        connectorId: input.channelId,
        version: "1.0",
        workspaceId: input.workspaceId,
      },
    }).catch(() => {})
    eventId = completeEvent.eventId

    // ─── 7. 创建 ActionReceipt（成功） ──────────────────────────────
    receiptId = `rcpt-${crypto.randomUUID()}`
    await storeReceipt({
      receiptId,
      taskId,
      workflowRunId,
      connectorId: input.channelId,
      idempotencyKey,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: { channelId: input.channelId, leaseId, channelType: input.channelType },
      compensationStrategy: "delete_connector_lease",
      workspaceId: input.workspaceId,
      traceId,
    })

    // ─── 8. 写 AuditLog ─────────────────────────────────────────────
    await writeAuditLog({
      actor,
      action: "channel.config.registered",
      targetType: "connector",
      targetId: input.channelId,
      detail: `Registered ${input.channelType} channel ${input.channelId} with lease ${leaseId}`,
      riskLevel,
      workspaceId: input.workspaceId,
      workflowRunId,
      traceId,
    })

    // 更新 WorkflowRun 为 completed
    await prisma.workflowRun.update({
      where: { id: workflowRunId },
      data: { status: "completed", completedAt: new Date() },
    }).catch(() => {})

    return {
      channelId: input.channelId,
      channelType: input.channelType,
      status: "active",
      leaseToken: leaseId,
      registeredAt,
      taskId,
      workflowRunId,
      traceId,
      idempotencyKey,
      eventId,
      receiptId,
    }
  } catch (err) {
    // ─── 注册失败 → 创建失败 Event + Receipt + 回滚 ──────────────────
    const errorMessage = err instanceof Error ? err.message : String(err)

    const failEvent = createExecutionEvent({
      taskId,
      workflowRunId,
      runtimeId: "openclaw-channel-adapter",
      eventType: "run.failed",
      status: "failed",
      payload: { channelId: input.channelId, error: errorMessage },
      connectorId: input.channelId,
      error: errorMessage,
    })
    await prisma.executionEvent.create({
      data: {
        eventId: failEvent.eventId,
        taskId,
        workflowRunId,
        runtimeId: "openclaw-channel-adapter",
        eventType: "run.failed",
        status: "failed",
        timestamp: new Date(),
        payload: failEvent.payload as Prisma.InputJsonValue,
        connectorId: input.channelId,
        version: "1.0",
        workspaceId: input.workspaceId,
      },
    }).catch(() => {})
    eventId = failEvent.eventId

    // 失败 Receipt
    receiptId = `rcpt-${crypto.randomUUID()}`
    await storeReceipt({
      receiptId,
      taskId,
      workflowRunId,
      connectorId: input.channelId,
      idempotencyKey,
      outcome: "failure",
      executedAt: new Date().toISOString(),
      failureReason: errorMessage,
      retryable: true,
      compensationStrategy: "delete_connector_lease",
      workspaceId: input.workspaceId,
      traceId,
    }).catch(() => {})

    // 回滚 ConnectorLease
    try {
      await prisma.connectorLease.deleteMany({
        where: { leaseId, workspaceId: input.workspaceId },
      })
    } catch {
      // 回滚失败不阻断错误传播
    }

    await writeAuditLog({
      actor,
      action: "channel.config.rollback",
      targetType: "connector",
      targetId: input.channelId,
      detail: `Channel registration rollback: ${errorMessage}`,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      workflowRunId,
      traceId,
    }).catch(() => {})

    // 更新 WorkflowRun 为 failed
    await prisma.workflowRun.update({
      where: { id: workflowRunId },
      data: { status: "failed", completedAt: new Date(), errorMessage },
    }).catch(() => {})

    return {
      channelId: input.channelId,
      channelType: input.channelType,
      status: "error",
      registeredAt,
      error: errorMessage,
      taskId,
      workflowRunId,
      traceId,
      idempotencyKey,
      eventId,
      receiptId,
    }
  }
}

/**
 * 校验 channelId 是否有活跃的 ConnectorLease。
 *
 * 供 connectors/email-connector.ts、http-connector.ts 在执行前调用，
 * 确保渠道已注册且有有效租约。
 */
export async function validateChannelConfig(
  channelId: string,
  workspaceId?: string,
): Promise<boolean> {
  const { prisma } = await import("@/lib/prisma")

  const where: Record<string, unknown> = {
    connectorId: channelId,
    status: "active",
    expiresAt: { gt: new Date() },
  }
  if (workspaceId) {
    where.workspaceId = workspaceId
  }

  const count = await prisma.connectorLease.count({ where })
  return count > 0
}

/**
 * 校验 leaseToken 格式与 ApprovalCheckpoint 状态。
 *
 * 供 connectors 中的 acp- 前缀租约校验复用（提取自 email-connector.ts、http-connector.ts）。
 * 对齐 §6.6 物理写连接器租约回校验：必须在调用发送网络 IO 前物理反向查验。
 */
export async function validateLeaseToken(
  leaseToken: string,
  workspaceId: string,
  options?: {
    workflowRunId?: string
    traceId?: string
    actor?: string
  },
): Promise<void> {
  // lease- 前缀：内存临时租约，格式校验放行
  if (leaseToken.startsWith("lease-")) {
    return
  }

  // acp- 前缀：审批检查点授权，查询数据库状态（§6.6）
  //
  // 2026-11-11（P1-7 收口）：DB 校验原语抽到 lib/server/approval-lease.ts，
  // 与配置医生共用同一实现，避免两处各写一遍「存在/已批准/未过期/同租户」判断。
  // 此处只做异常类型翻译，保持对外契约（LeaseTokenValidationError）不变。
  if (leaseToken.startsWith("acp-")) {
    try {
      await verifyApprovalLease(leaseToken, workspaceId, {
        actor: options?.actor,
        traceId: options?.traceId,
        workflowRunId: options?.workflowRunId,
        targetType: "approval",
      })
    } catch (error) {
      if (error instanceof ApprovalLeaseValidationError) {
        throw new LeaseTokenValidationError(error.message)
      }
      throw error
    }
    return
  }

  // 未知前缀
  throw new LeaseTokenValidationError(
    `Invalid leaseToken format: ${leaseToken}`,
  )
}

/**
 * 租约校验失败异常。
 */
export class LeaseTokenValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "LeaseTokenValidationError"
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

// ============================================================
// SecretRef 凭据持久化辅助（数据链闭环）
//
// 将渠道 token 通过 Prisma Secret 表加密持久化，避免明文留存。
// 复用 settings-service.ts 的 AES-256-GCM 加密实现。
// ============================================================

/** SecretRef 命名前缀（与 settings-service 的 Secret 表 type 字段对齐） */
const CHANNEL_SECRET_TYPE = "channel_token"

/**
 * 持久化渠道 token 到 Secret 表（加密存储）。
 *
 * @returns secretId 作为 SecretRef 引用
 */
async function persistChannelSecret(input: {
  channel: string
  token: string
  userId: string
  workspaceId: string
  name?: string
}): Promise<{ ok: true; secretId: string } | { ok: false; error: string }> {
  try {
    const { prisma } = await import("@/lib/prisma")
    // 复用 settings-service.ts 的 AES-256-GCM 加密（直接内联以避免循环依赖）
    const encryptedValue = encryptChannelSecret(input.token)
    const displayName = input.name
      ? `channel:${input.channel}:${input.name}`
      : `channel:${input.channel}`

    const secret = await prisma.secret.create({
      data: {
        userId: input.userId,
        workspaceId: input.workspaceId,
        name: displayName,
        type: CHANNEL_SECRET_TYPE,
        encryptedValue,
        scope: JSON.stringify(["execute"]),
      },
    })
    return { ok: true, secretId: secret.id }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 从 Secret 表解密还原渠道 token。
 */
async function resolveChannelSecret(
  secretId: string,
): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  try {
    const { prisma } = await import("@/lib/prisma")
    const secret = await prisma.secret.findUnique({
      where: { id: secretId },
      select: { encryptedValue: true, type: true },
    })
    if (!secret) {
      return { ok: false, error: `SecretRef ${secretId} 不存在` }
    }
    if (secret.type !== CHANNEL_SECRET_TYPE) {
      return { ok: false, error: `SecretRef ${secretId} 类型不匹配（期望 ${CHANNEL_SECRET_TYPE}）` }
    }
    const value = decryptChannelSecret(secret.encryptedValue)
    return { ok: true, value }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 删除渠道关联的 SecretRef（带 workspaceId 隔离校验）。
 */
async function deleteChannelSecret(secretId: string, workspaceId?: string): Promise<void> {
  try {
    const { prisma } = await import("@/lib/prisma")
    const where: { id: string; type: string; workspaceId?: string } = {
      id: secretId,
      type: CHANNEL_SECRET_TYPE,
    }
    if (workspaceId) {
      where.workspaceId = workspaceId
    }
    await prisma.secret.deleteMany({ where })
  } catch {
    // 删除失败不阻断主流程（渠道已删除，孤儿 Secret 可由后续 GC 清理）
  }
}

// ── AES-256-GCM 加密/解密（与 settings-service.ts 保持算法对齐）──────────
// 内联而非 import 是为避免 channel-config 模块对 settings-service 形成循环依赖。

function encryptChannelSecret(value: string): string {
  const ALGORITHM = "aes-256-gcm"
  const key = Buffer.from(getSecretsEncryptionKey(), "utf-8").subarray(0, 32)
  const iv = crypto.randomBytes(16)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  let encrypted = cipher.update(value, "utf-8", "hex")
  encrypted += cipher.final("hex")
  const authTag = cipher.getAuthTag().toString("hex")
  return `${iv.toString("hex")}.${authTag}.${encrypted}`
}

function decryptChannelSecret(encrypted: string): string {
  const ALGORITHM = "aes-256-gcm"
  const key = Buffer.from(getSecretsEncryptionKey(), "utf-8").subarray(0, 32)
  const [ivHex, authTagHex, data] = encrypted.split(".")
  const iv = Buffer.from(ivHex, "hex")
  const authTag = Buffer.from(authTagHex, "hex")
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(data, "hex", "utf-8")
  decrypted += decipher.final("utf-8")
  return decrypted
}

function getSecretsEncryptionKey(): string {
  const key = process.env.SECRETS_ENCRYPTION_KEY
  if (!key || key.length < 32) {
    throw new Error("SECRETS_ENCRYPTION_KEY must be at least 32 characters")
  }
  return key
}
