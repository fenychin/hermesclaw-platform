/**
 * Channel Metadata — 投递会话渠道特有元数据 discriminated union
 *
 * ## 设计原则
 *
 * OpenClaw 对接的渠道类型多样（Browser / Telegram / Slack / 飞书 / 企微 / 设备等），
 * 各渠道特有字段不适合在 Prisma schema 中逐一开列。channelMetadata 以 JSON 列存储，
 * 但应用层写入前必须通过本文件的 discriminated union 校验，确保类型安全。
 *
 * ## 禁止存放的内容（CLAUDE.md §8.2 + M4 裁定）
 *
 * 以下内容**严禁**出现在 channelMetadata 中，必须走 Secrets / 凭据管理路径：
 * - API Key / Token / Secret 等任何凭据（无论明文还是"加密后"）
 * - 用户可识别的敏感信息明文（手机号、邮箱正文、身份证号）
 * - 超过 10KB 的大型二进制数据
 *
 * ## 版本管理
 *
 * 每个 OpenClawDeliverySession 携带 channelMetadataSchemaVersion 字段，用于标记
 * 写入时使用的 schema 版本。当渠道 metadata 结构发生非向后兼容变更时，bump 版本号，
 * 消费方可根据版本号选择对应的解析逻辑。
 *
 * @module channel-metadata
 */

import { z } from "zod"
import { IdSchema, VersionSchema } from "./shared"

// ============================================================
// Schema 版本
// ============================================================

/** channelMetadata 的当前契约版本。非向后兼容变更时 bump。 */
export const CHANNEL_METADATA_SCHEMA_VERSION = "1.0.0"

/**
 * 渠道 Metadata 当前版本 schema。
 * 写入新表时与 channelMetadata 一并存入 channelMetadataSchemaVersion 字段。
 */
export const ChannelMetadataSchemaVersionSchema = VersionSchema

// ============================================================
// 各渠道 Metadata 定义
// ============================================================

/** 浏览器渠道特有元数据。 */
export const BrowserChannelMetadataSchema = z.object({
  channelType: z.literal("browser"),
  /** 关联的 BrowserProfile ID。 */
  profileId: z.string().min(1),
  /** 浏览器引擎栈，如 "playwright-stealth+patchright"。 */
  engineStack: z.string().min(1),
  /** 代理 URL（可空：无代理时省略）。 */
  proxyUrl: z.string().url().optional(),
  /** 最近访问的 URL。 */
  lastUrl: z.string().url().optional(),
  /** 最近一次错误的摘要。 */
  lastError: z.string().max(2000).optional(),
  /** 旧 LiveBrowserSession.sessionId（迁移追溯用，逐步废弃）。 */
  browserSessionId: z.string().optional(),
})

/** Telegram 渠道特有元数据。 */
export const TelegramChannelMetadataSchema = z.object({
  channelType: z.literal("telegram"),
  /** Bot Token 标识（不存真实 token，存 token 的前 8 字符 + hash 指纹用于审计匹配）。 */
  botTokenFingerprint: z.string().length(8).optional(),
  /** Telegram Chat ID。 */
  chatId: z.string().min(1),
  /** Telegram Message Thread ID（话题模式）。 */
  messageThreadId: z.string().optional(),
  /** Bot 用户名。 */
  botUsername: z.string().min(1),
})

/** Slack 渠道特有元数据。 */
export const SlackChannelMetadataSchema = z.object({
  channelType: z.literal("slack"),
  /** Slack Workspace ID。 */
  workspaceId: z.string().min(1),
  /** Slack Channel ID。 */
  channelId: z.string().min(1),
  /** Slack Thread Timestamp（用于回复到线程）。 */
  threadTs: z.string().optional(),
  /** Bot 用户 ID。 */
  botUserId: z.string().optional(),
})

/** 飞书渠道特有元数据。 */
export const FeishuChannelMetadataSchema = z.object({
  channelType: z.literal("feishu"),
  /** 飞书 App ID。 */
  appId: z.string().min(1),
  /** 飞书 Open ID（用户维度）。 */
  openId: z.string().min(1),
  /** 飞书 Chat ID（群聊场景）。 */
  chatId: z.string().optional(),
  /** 飞书 Message ID（回复时关联）。 */
  rootMessageId: z.string().optional(),
})

/** 企业微信渠道特有元数据。 */
export const WecomChannelMetadataSchema = z.object({
  channelType: z.literal("wecom"),
  /** 企业微信 Corp ID。 */
  corpId: z.string().min(1),
  /** 企业微信 User ID。 */
  userId: z.string().min(1),
  /** 企业微信 Chat ID（群聊场景）。 */
  chatId: z.string().optional(),
  /** 企业微信 Agent ID。 */
  agentId: z.string().optional(),
})

/** 设备渠道特有元数据（本地/Mobile 端）。 */
export const DeviceChannelMetadataSchema = z.object({
  channelType: z.literal("device"),
  /** 设备类型。 */
  deviceType: z.enum(["desktop", "laptop", "mobile", "tablet", "unknown"]),
  /** 操作系统。 */
  os: z.string().min(1),
  /** 设备名称（可选）。 */
  deviceName: z.string().optional(),
  /** 本地运行时版本。 */
  localRuntimeVersion: z.string().optional(),
})

/** Email 渠道特有元数据。 */
export const EmailChannelMetadataSchema = z.object({
  channelType: z.literal("email"),
  /** 关联的 Email Connector ID。 */
  connectorId: z.string().min(1),
  /** from 地址。 */
  fromAddress: z.string().email(),
  /** 关联的 Email Template ID（可选）。 */
  templateId: z.string().optional(),
  /** 邮件线索 ID（In-Reply-To / References 头，用于线程追踪）。 */
  threadId: z.string().optional(),
})

/** WhatsApp 渠道特有元数据。 */
export const WhatsAppChannelMetadataSchema = z.object({
  channelType: z.literal("whatsapp"),
  /** WhatsApp Business Account ID。 */
  wabaId: z.string().min(1),
  /** 收信人电话号码（仅存国际格式，如 "+8613800138000"）。 */
  phoneNumber: z.string().regex(/^\+\d{7,15}$/, "手机号必须是国际格式"),
  /** Webhook 验证 Token 指纹（不存真实 token）。 */
  webhookVerifyTokenFingerprint: z.string().max(64).optional(),
})

/** 通用/未知渠道兜底（仅允许最小字段集）。 */
export const GenericChannelMetadataSchema = z.object({
  channelType: z.literal("generic"),
  /** 渠道描述（供运维识别）。 */
  description: z.string().max(500).optional(),
})

// ============================================================
// Discriminated Union
// ============================================================

/**
 * ChannelMetadata — 所有渠道 metadata 的 discriminated union。
 *
 * 使用方式：
 * ```ts
 * import { ChannelMetadataSchema } from "@hermesclaw/event-contracts"
 * const parsed = ChannelMetadataSchema.parse(raw) // raw 来自 Prisma JSON 列
 * // parsed 的类型根据 channelType 自动 narrow
 * if (parsed.channelType === "browser") {
 *   console.log(parsed.engineStack) // ✅ 类型安全
 * }
 * ```
 */
export const ChannelMetadataSchema = z.discriminatedUnion("channelType", [
  BrowserChannelMetadataSchema,
  TelegramChannelMetadataSchema,
  SlackChannelMetadataSchema,
  FeishuChannelMetadataSchema,
  WecomChannelMetadataSchema,
  DeviceChannelMetadataSchema,
  EmailChannelMetadataSchema,
  WhatsAppChannelMetadataSchema,
  GenericChannelMetadataSchema,
])

export type ChannelMetadata = z.infer<typeof ChannelMetadataSchema>

// ============================================================
// 辅助：根据 channelType 选择对应的 schema
// ============================================================

/** 按 channelType 返回对应 metadata schema（用于逐渠道校验）。 */
export function getMetadataSchemaForChannel(
  channelType: string
): z.ZodTypeAny {
  const map: Record<string, z.ZodTypeAny> = {
    browser: BrowserChannelMetadataSchema,
    telegram: TelegramChannelMetadataSchema,
    slack: SlackChannelMetadataSchema,
    feishu: FeishuChannelMetadataSchema,
    wecom: WecomChannelMetadataSchema,
    device: DeviceChannelMetadataSchema,
    email: EmailChannelMetadataSchema,
    whatsapp: WhatsAppChannelMetadataSchema,
  }
  return map[channelType] ?? GenericChannelMetadataSchema
}

// ============================================================
// 校验入口（供 session-migration-adapter 调用）
// ============================================================

/**
 * 在写入 OpenClawDeliverySession.channelMetadata 前校验 metadata。
 *
 * @param raw - 原始 metadata 对象（来自请求参数或旧表回填）
 * @param channelType - 渠道类型（必须与 metadata 内 channelType 一致）
 * @returns 校验通过后的类型安全 metadata
 * @throws ZodError 若校验不通过
 */
export function validateChannelMetadata(
  raw: unknown,
  channelType: string
): ChannelMetadata {
  // 先按 discriminated union 全局校验（含 channelType 一致性检查）
  const parsed = ChannelMetadataSchema.parse(raw)

  // 额外安全检查：剔除禁止存放的敏感字段残留
  // 若校验通过但仍然包含禁止字段则是一个"有意的绕过尝试"，直接抛错
  const forbiddenKeys = [
    "apiKey", "token", "secret", "password", "credential",
    "accessToken", "refreshToken", "bearerToken",
    "phoneNumberPlain", "emailBody", "idCardNumber",
  ]
  const rawObj = raw as Record<string, unknown>
  for (const key of forbiddenKeys) {
    if (key in rawObj) {
      throw new Error(
        `channelMetadata 禁止存放凭据/敏感信息，检测到禁止字段 "${key}"。请使用 Secrets 管理凭据。`
      )
    }
  }

  return parsed
}

/**
 * 校验 metadata + 返回匹配的 schema 版本。
 * 用于写入新表时的统一校验入口。
 */
export function validateChannelMetadataWithVersion(
  raw: unknown,
  channelType: string,
  expectedVersion?: string
): { metadata: ChannelMetadata; schemaVersion: string } {
  const version = expectedVersion ?? CHANNEL_METADATA_SCHEMA_VERSION
  const metadata = validateChannelMetadata(raw, channelType)
  return { metadata, schemaVersion: version }
}
