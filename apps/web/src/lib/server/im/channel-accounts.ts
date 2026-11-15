import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { encryptCredential, decryptCredential } from "@/lib/server/crypto"
import { logger } from "@/lib/logger"
// IM 入站凭据复用自动化（notification-channels）已配置的应用凭据（OAuth env）
import { getFeishuOAuthConfig } from "@/lib/server/notification-channels/feishu-oauth"
import { getWecomOAuthConfig } from "@/lib/server/notification-channels/wecom-oauth"

export const IM_CHANNELS = ["feishu", "wecom", "telegram", "whatsapp", "discord", "slack"] as const

export type ImChannel = (typeof IM_CHANNELS)[number]

export const ImChannelSchema = z.enum(IM_CHANNELS)

export type ImChannelCredentials = Record<string, unknown>

export class ChannelCredentialsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ChannelCredentialsError"
  }
}

/**
 * 渠道用途（2026-11-07 入口隔离）：
 * - personal   ：用户个人入口（定时任务推送 + 个人助手；经 /project 选择后承载单个项目会话）
 * - project_cs ：项目智能客服入口（外部客户；必须独立平台应用，禁止与个人入口复用 appId）
 */
export const CHANNEL_PURPOSES = ["personal", "project_cs"] as const
export type ChannelPurpose = (typeof CHANNEL_PURPOSES)[number]
export const ImChannelPurposeSchema = z.enum(CHANNEL_PURPOSES)
export const DEFAULT_CHANNEL_PURPOSE: ChannelPurpose = "personal"

export class ChannelPurposeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ChannelPurposeError"
  }
}

export interface ChannelAccountSummary {
  id: string
  workspaceId: string
  channel: ImChannel
  /** personal | project_cs（入口隔离维度） */
  purpose: ChannelPurpose
  displayName: string | null
  ingressMode: string
  enabled: boolean
  credentialHint: string | null
  /** 2026-10-18 M3：项目空间绑定（外部客户直路由目标） */
  projectId: string | null
  /** 接待 Agent */
  agentId: string | null
  lastEventAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface ImChannelAccountRow {
  id: string
  workspaceId: string
  channel: string
  purpose: string
  displayName: string | null
  ingressMode: string
  enabled: boolean
  encryptedCredentials: string
  credentialHint: string | null
  projectId: string | null
  agentId: string | null
  lastEventAt: Date | null
  createdAt: Date
  updatedAt: Date
}

const FeishuCredentialsSchema = z.object({
  appId: z.string().min(1),
  appSecret: z.string().min(1),
  // 2026-11-11 安全加固：Verification Token 必填。原「留空 → 首次握手学习」
  // 属 TOFU（appId 非机密，攻击者可抢注 token 后伪造明文事件）；新保存必须
  // 显式提供，已有学习行仍可在 webhook 侧兼容。
  verificationToken: z.string().min(1, "请填写飞书 Verification Token（事件订阅页）"),
  /** 可选：启用「加密事件」时填写（AES-256-CBC 解密用） */
  encryptKey: z.string().optional(),
})

const WecomCredentialsSchema = z.object({
  corpId: z.string().min(1),
  corpSecret: z.string().min(1),
  agentId: z.string().min(1),
  // 2026-11-11：真实企微回调是 AES 加密 XML，Token + EncodingAESKey 是验签/解密
  // 必需项；缺失时 webhook fail-closed（不再接受明文 JSON 伪回调）。
  token: z.string().min(1, "请填写企微回调 Token（接收消息服务器配置）"),
  encodingAESKey: z
    .string()
    .length(43, "EncodingAESKey 必须为 43 位字符")
    .regex(/^[A-Za-z0-9+/]+$/, "EncodingAESKey 只能是 base64 字符"),
})

const TelegramCredentialsSchema = z.object({
  botToken: z.string().min(1),
  // setWebhook(secret_token) 防伪造密钥：保存时由服务端自动生成并加密落库
  // （verifyWebhook 为 fail-closed 设计，缺失时拒绝一切真实投递 —— 不可留空）
  secretToken: z.string().min(1).optional(),
})

const DiscordCredentialsSchema = z.object({
  botToken: z.string().min(1),
  // P4：Interactions Endpoint 验签公钥（保存时经 /applications/@me 自动获取）
  publicKey: z.string().min(1),
  /** 保存时自动解析的 Application ID（用于斜杠命令注册与串用校验） */
  applicationId: z.string().optional(),
  /** Interactions Endpoint URL（自动写入失败时供 UI 复制到 Developer Portal） */
  endpointUrl: z.string().optional(),
  endpointSet: z.boolean().optional(),
  commandCount: z.number().optional(),
})

/**
 * WhatsApp 个人号（OpenClaw Gateway Web 会话）。
 *
 * 凭据不承载连接能力：真正的 WhatsApp 凭据由网关 openclaw_state 卷持有，
 * 扫码/解绑走 `web.login.*` RPC（见 im/whatsapp-qr-login.ts）。本行只记录
 * 展示性与归属信息，两个字段均可缺省（扫码成功后 phone 自动回填）。
 */
const WhatsappCredentialsSchema = z.object({
  /** @deprecated 2026-11-10：网关 sessionKey 由插件生成，此字段不再参与路由；保留兼容旧行 */
  sessionName: z.string().min(1).optional(),
  /** 已绑定的 E.164 手机号（扫码成功后自动回填，用于展示与入口唯一性校验） */
  phone: z.string().min(1).optional(),
})

/**
 * Slack（2026-11-10 官方办公应用接入）：Bot Token（xoxb-…）必填。
 *
 * 2026-11-15：Signing Secret 改为可选。官方办公应用（MCP）只做出站工具调用，
 * 仅需 Bot Token 即可安装；Events API 入站验签在缺失 Signing Secret 时
 * fail-closed（webhook 路由仍强制要求），补齐后才接受入站事件。
 */
const SlackCredentialsSchema = z.object({
  botToken: z.string().min(1),
  // 空串归一化为 undefined：表单可留空，落库不保存空字段
  signingSecret: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(1).optional(),
  ),
  /** auth.test 自动回填 */
  teamId: z.string().optional(),
  botUserId: z.string().optional(),
  teamName: z.string().optional(),
})

const CREDENTIAL_SCHEMAS: Record<ImChannel, z.ZodType<ImChannelCredentials>> = {
  feishu: FeishuCredentialsSchema,
  wecom: WecomCredentialsSchema,
  telegram: TelegramCredentialsSchema,
  whatsapp: WhatsappCredentialsSchema,
  discord: DiscordCredentialsSchema,
  slack: SlackCredentialsSchema,
}

export type CredentialValidationResult =
  | { ok: true; data: ImChannelCredentials }
  | { ok: false; message: string }

export function validateChannelCredentials(
  channel: ImChannel,
  credentials: unknown
): CredentialValidationResult {
  const schema = CREDENTIAL_SCHEMAS[channel]
  const result = schema.safeParse(credentials)
  if (!result.success) {
    const issue = result.error.issues[0]
    return {
      ok: false,
      message: issue
        ? `${issue.path.join(".") || "credentials"}: ${issue.message}`
        : "凭据校验失败",
    }
  }
  return { ok: true, data: result.data as ImChannelCredentials }
}

function maskSecret(value: string): string {
  if (value.length <= 6) return "****"
  return `${value.slice(0, 3)}****${value.slice(-2)}`
}

export function buildCredentialHint(credentials: ImChannelCredentials): string {
  return Object.entries(credentials)
    .filter(([, value]) => typeof value === "string" && value.length > 0)
    .map(([key, value]) => `${key}=${maskSecret(value as string)}`)
    .join(", ")
}

function toSummary(row: ImChannelAccountRow): ChannelAccountSummary {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    channel: row.channel as ImChannel,
    purpose: (CHANNEL_PURPOSES as readonly string[]).includes(row.purpose)
      ? (row.purpose as ChannelPurpose)
      : DEFAULT_CHANNEL_PURPOSE,
    displayName: row.displayName,
    ingressMode: row.ingressMode,
    enabled: row.enabled,
    credentialHint: row.credentialHint,
    projectId: row.projectId,
    agentId: row.agentId,
    lastEventAt: row.lastEventAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listChannelAccounts(
  workspaceId: string,
  purpose?: ChannelPurpose,
): Promise<ChannelAccountSummary[]> {
  const rows = await prisma.imChannelAccount.findMany({
    where: { workspaceId, ...(purpose ? { purpose } : {}) },
    orderBy: [{ purpose: "asc" }, { createdAt: "asc" }],
  })
  return rows.map(toSummary)
}

export async function getChannelAccount(
  workspaceId: string,
  channel: ImChannel,
  purpose: ChannelPurpose = DEFAULT_CHANNEL_PURPOSE,
): Promise<ChannelAccountSummary | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel_purpose: { workspaceId, channel, purpose } },
  })
  return row ? toSummary(row) : null
}

/**
 * 取含密文的原始行（仅限删除渠道后解密凭据做副作用清理等服务器内部场景，
 * 禁止将返回值透出 API 响应 —— encryptedCredentials 绝不下发前端）
 */
export async function getChannelAccountWithCredentials(
  workspaceId: string,
  channel: ImChannel,
  purpose: ChannelPurpose = DEFAULT_CHANNEL_PURPOSE,
): Promise<{ id: string; channel: ImChannel; purpose: ChannelPurpose; encryptedCredentials: string } | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel_purpose: { workspaceId, channel, purpose } },
    select: { id: true, channel: true, purpose: true, encryptedCredentials: true },
  })
  if (!row) return null
  return {
    id: row.id,
    channel: row.channel as ImChannel,
    purpose: (CHANNEL_PURPOSES as readonly string[]).includes(row.purpose)
      ? (row.purpose as ChannelPurpose)
      : DEFAULT_CHANNEL_PURPOSE,
    encryptedCredentials: row.encryptedCredentials,
  }
}

/**
 * 跨用途的应用凭据唯一性校验（2026-11-07 入口隔离）。
 *
 * 个人入口与项目客服入口必须使用**不同平台应用**：若两者复用同一 appId，
 * 飞书入站按 app_id 消歧时会同时命中两条账号 → 无法判定该消息属于个人还是客服
 * （这正是 2026-11-06 生产 409 事故的同型根因）。保存时直接拒绝。
 */
async function assertDistinctAppIdentity(input: {
  workspaceId: string
  channel: ImChannel
  purpose: ChannelPurpose
  credentials: ImChannelCredentials
}): Promise<void> {
  const others = await prisma.imChannelAccount.findMany({
    where: { workspaceId: input.workspaceId, channel: input.channel, purpose: { not: input.purpose } },
    select: { id: true, purpose: true, encryptedCredentials: true },
    take: 10,
  })
  if (others.length === 0) return
  const pick = (creds: ImChannelCredentials): string | null => {
    if (input.channel === "feishu") return typeof creds.appId === "string" ? creds.appId : null
    if (input.channel === "wecom") return typeof creds.corpId === "string" ? creds.corpId : null
    if (input.channel === "telegram" || input.channel === "discord") {
      return typeof creds.botToken === "string" ? creds.botToken : null
    }
    return typeof creds.phone === "string" ? creds.phone : null
  }
  const mine = pick(input.credentials)
  if (!mine) return
  for (const other of others) {
    const creds = await decryptChannelCredentials(other)
    if (!creds) continue
    if (pick(creds) === mine) {
      throw new ChannelPurposeError(
        `该应用凭据已被${other.purpose === "project_cs" ? "项目客服入口" : "个人入口"}使用；` +
          "个人入口与项目客服入口必须使用不同的平台应用（独立 App ID）",
      )
    }
  }
}

export interface UpsertChannelAccountInput {
  workspaceId: string
  channel: ImChannel
  /** 默认 personal（个人入口）；project_cs 为项目客服入口 */
  purpose?: ChannelPurpose
  displayName?: string | null
  credentials: ImChannelCredentials
  enabled?: boolean
  /**
   * 入站接入模式（Prisma 默认 webhook）。
   * WhatsApp 个人号必须写 `gateway`：入站由 Gateway WS 的 session.message 推送，
   * 写成 webhook 会让管理页误显示「Webhook 入站」（2026-11-10 审查发现）。
   */
  ingressMode?: "webhook" | "gateway" | "gateway_ws"
}

export async function upsertChannelAccount(
  input: UpsertChannelAccountInput
): Promise<ChannelAccountSummary> {
  const purpose = input.purpose ?? DEFAULT_CHANNEL_PURPOSE
  const validated = validateChannelCredentials(input.channel, input.credentials)
  if (!validated.ok) {
    throw new ChannelCredentialsError(`渠道凭据不合法: ${validated.message}`)
  }
  await assertDistinctAppIdentity({
    workspaceId: input.workspaceId,
    channel: input.channel,
    purpose,
    credentials: validated.data,
  })
  const encrypted = await encryptCredential(JSON.stringify(validated.data))
  const hint = buildCredentialHint(validated.data)
  const row = await prisma.imChannelAccount.upsert({
    where: {
      workspaceId_channel_purpose: { workspaceId: input.workspaceId, channel: input.channel, purpose },
    },
    create: {
      workspaceId: input.workspaceId,
      channel: input.channel,
      purpose,
      displayName: input.displayName ?? null,
      encryptedCredentials: encrypted,
      credentialHint: hint,
      enabled: input.enabled ?? true,
      ...(input.ingressMode ? { ingressMode: input.ingressMode } : {}),
    },
    update: {
      displayName: input.displayName !== undefined ? input.displayName : undefined,
      encryptedCredentials: encrypted,
      credentialHint: hint,
      enabled: input.enabled,
      ...(input.ingressMode ? { ingressMode: input.ingressMode } : {}),
    },
  })
  return toSummary(row)
}

export interface UpdateChannelAccountInput {
  displayName?: string | null
  enabled?: boolean
  /**
   * 项目绑定（仅 project_cs 允许）：外部客户消息直路由进该项目客服会话。
   * personal 用途传入任何非 null 值都会被拒绝（个人入口不得进入任何项目沙盒）。
   */
  projectId?: string | null
  /** 接待 Agent（null 回退项目第一个 AGENT 成员解析） */
  agentId?: string | null
}

export async function updateChannelAccount(
  workspaceId: string,
  channel: ImChannel,
  data: UpdateChannelAccountInput,
  purpose: ChannelPurpose = DEFAULT_CHANNEL_PURPOSE,
): Promise<ChannelAccountSummary | null> {
  // 入口隔离硬约束（2026-11-07）：个人入口禁止绑定项目，防止个人 DM 与项目沙盒混用
  if (purpose === "personal" && data.projectId !== undefined && data.projectId !== null) {
    throw new ChannelPurposeError(
      "个人入口不得绑定项目空间；项目客服请使用独立的「项目客服入口」（project_cs）",
    )
  }
  // 项目绑定校验：项目与 Agent 必须属本 workspace（防跨租户绑定）
  if (data.projectId) {
    const project = await prisma.project.findFirst({
      where: { id: data.projectId, workspaceId, deletedAt: null },
      select: { id: true },
    })
    if (!project) return null
  }
  if (data.agentId) {
    const agent = await prisma.agent.findFirst({
      where: { id: data.agentId, workspaceId },
      select: { id: true },
    })
    if (!agent) return null
    if (data.projectId) {
      // 接待 Agent 应是项目 AGENT 成员（软约束：非成员仅告警不阻断，客服场景允许先绑后拉）
      const member = await prisma.projectMember.findFirst({
        where: { projectId: data.projectId, memberType: "AGENT", agentId: data.agentId },
        select: { id: true },
      })
      if (!member) {
        // 仅记录，不阻断（提示由路由层返回给前端）
        console.warn(
          `[im/channel-accounts] 接待 Agent ${data.agentId} 不是项目 ${data.projectId} 的成员，建议将其拉入项目`,
        )
      }
    }
  }
  const row = await prisma.imChannelAccount
    .update({
      where: { workspaceId_channel_purpose: { workspaceId, channel, purpose } },
      data: {
        displayName: data.displayName !== undefined ? data.displayName : undefined,
        enabled: data.enabled,
        projectId: data.projectId !== undefined ? data.projectId : undefined,
        agentId: data.agentId !== undefined ? data.agentId : undefined,
      },
    })
    .catch(() => null)
  return row ? toSummary(row) : null
}

export async function deleteChannelAccount(
  workspaceId: string,
  channel: ImChannel,
  purpose: ChannelPurpose = DEFAULT_CHANNEL_PURPOSE,
): Promise<boolean> {
  const row = await prisma.imChannelAccount
    .delete({ where: { workspaceId_channel_purpose: { workspaceId, channel, purpose } } })
    .catch(() => null)
  return row !== null
}

export async function decryptChannelCredentials(account: {
  encryptedCredentials: string
}): Promise<ImChannelCredentials | null> {
  try {
    const plain = await decryptCredential(account.encryptedCredentials)
    const parsed: unknown = JSON.parse(plain)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null
    }
    return parsed as ImChannelCredentials
  } catch (err) {
    logger.warn("[im/channel-accounts] 渠道凭据解密失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

export async function resolveChannelCredentials(
  workspaceId: string,
  channel: ImChannel,
  purpose: ChannelPurpose = DEFAULT_CHANNEL_PURPOSE,
): Promise<ImChannelCredentials | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel_purpose: { workspaceId, channel, purpose } },
  })
  if (!row || !row.enabled) return null
  return decryptChannelCredentials(row)
}

export type IngressAccountResolution =
  | { kind: "account"; account: ImChannelAccountRow }
  | {
      kind: "ambiguous"
      enabledCount: number
      /** 冲突工作区（排障用：同一应用凭据被多个工作区重复配置时，直接指明需清理的对象） */
      workspaces?: string[]
    }
  | { kind: "not_found" }

/** 入站 webhook payload 消歧线索（无 workspaceId 提示时按凭据字段匹配） */
export interface IngressAccountHints {
  appId?: string | null
  verificationToken?: string | null
  /**
   * 发送者平台身份（飞书 open_id）。
   *
   * 同一飞书应用被多个工作区重复配置时，appId 线索会同时命中多条渠道账号
   * （2026-11-06 生产事故：用户在自己的工作区新增飞书渠道后，default 工作区的
   * 同应用账号与其并存，appId 无法区分 → 入站全部 409）。此时用发送者已生效的
   * ImUserBinding 反查所属工作区，即可唯一定位应使用的账号。
   */
  senderId?: string | null
}

/**
 * 从 webhook 原始 body 尽力提取消歧线索（不抛错，解析失败返回空对象）。
 * - feishu：url_verification/v1 事件的 body.token、v2 事件的 header.app_id / body.app_id
 * - 其它渠道暂无稳定 payload 消歧字段，返回空对象
 */
export function extractIngressAccountHints(
  channel: ImChannel,
  rawBody: string
): IngressAccountHints {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const obj = parsed as Record<string, unknown>
    if (channel === "feishu") {
      const header =
        obj.header && typeof obj.header === "object" && !Array.isArray(obj.header)
          ? (obj.header as Record<string, unknown>)
          : null
      const appId =
        typeof header?.app_id === "string"
          ? header.app_id
          : typeof obj.app_id === "string"
            ? obj.app_id
            : null
      // token：v1/url_verification 在 body.token，v2.0 普通事件在 header.token
      const token =
        typeof header?.token === "string"
          ? header.token
          : typeof obj.token === "string"
            ? obj.token
            : null
      // 发送者 open_id：v2.0 事件在 event.sender.sender_id.open_id
      // （url_verification 无 event，返回 null）
      const event =
        obj.event && typeof obj.event === "object" && !Array.isArray(obj.event)
          ? (obj.event as Record<string, unknown>)
          : null
      const sender =
        event?.sender && typeof event.sender === "object" && !Array.isArray(event.sender)
          ? (event.sender as Record<string, unknown>)
          : null
      const senderIdObj =
        sender?.sender_id && typeof sender.sender_id === "object" && !Array.isArray(sender.sender_id)
          ? (sender.sender_id as Record<string, unknown>)
          : null
      const senderId = typeof senderIdObj?.open_id === "string" ? senderIdObj.open_id : null
      return { appId, verificationToken: token, senderId }
    }
    return {}
  } catch {
    return {}
  }
}

async function filterAccountsByHints(
  channel: ImChannel,
  rows: ImChannelAccountRow[],
  hints: IngressAccountHints
): Promise<ImChannelAccountRow[]> {
  if (channel !== "feishu") return []
  const matched: ImChannelAccountRow[] = []
  for (const row of rows) {
    const credentials = await decryptChannelCredentials(row)
    if (!credentials) continue
    const appId = typeof credentials.appId === "string" ? credentials.appId : null
    const token =
      typeof credentials.verificationToken === "string" ? credentials.verificationToken : null
    if (hints.appId) {
      if (appId && hints.appId === appId) matched.push(row)
      continue
    }
    if (hints.verificationToken && token && hints.verificationToken === token) {
      matched.push(row)
    }
  }
  return matched
}

/**
 * 入站账号解析（2026-11-07 入口隔离增强）。
 *
 * 同一工作区同一渠道现在最多两条账号：personal（个人入口）与 project_cs（项目客服入口），
 * 二者必须使用**不同平台应用**，因此正常情况下 webhook 的 app_id 线索即可唯一命中。
 * 兜底顺序：
 *   1. workspaceId 提示（x-workspace-id / ?workspaceId=）精确锁定工作区；
 *   2. appId / verificationToken 线索；
 *   3. 发送者已生效的 ImUserBinding 所属工作区（同一人只在个人入口绑定）；
 *   4. 仍多义 → ambiguous（路由层 409，绝不猜测账号）。
 */
export async function findAccountForIngress(
  channel: ImChannel,
  workspaceIdHint?: string | null,
  hints?: IngressAccountHints | null
): Promise<IngressAccountResolution> {
  if (workspaceIdHint) {
    const rows = await prisma.imChannelAccount.findMany({
      where: { workspaceId: workspaceIdHint, channel, enabled: true },
      take: 10,
    })
    if (rows.length === 0) return { kind: "not_found" }
    if (rows.length === 1) return { kind: "account", account: rows[0] }
    if (hints) {
      const matched = await filterAccountsByHints(channel, rows, hints)
      if (matched.length === 1) return { kind: "account", account: matched[0] }
      if (matched.length > 1 && hints.senderId) {
        const binding = await prisma.imUserBinding
          .findUnique({
            where: { channel_platformUserId: { channel, platformUserId: hints.senderId } },
            select: { status: true, workspaceId: true },
          })
          .catch(() => null)
        if (binding?.status === "active" && binding.workspaceId === workspaceIdHint) {
          // 已绑定用户 → 个人入口（绑定只存在于 personal 账号语义下）
          const personal = matched.find((row) => row.purpose === "personal")
          if (personal) return { kind: "account", account: personal }
        }
        const cs = matched.find((row) => row.purpose === "project_cs")
        if (cs) return { kind: "account", account: cs }
      }
    }
    return {
      kind: "ambiguous",
      enabledCount: rows.length,
      workspaces: [workspaceIdHint],
    }
  }

  const rows = await prisma.imChannelAccount.findMany({
    where: { channel, enabled: true },
    take: 10,
  })
  if (rows.length === 0) return { kind: "not_found" }
  if (rows.length === 1) return { kind: "account", account: rows[0] }
  if (hints) {
    const matched = await filterAccountsByHints(channel, rows, hints)
    if (matched.length === 1) return { kind: "account", account: matched[0] }
    if (matched.length > 1 && hints.senderId) {
      const binding = await prisma.imUserBinding
        .findUnique({
          where: { channel_platformUserId: { channel, platformUserId: hints.senderId } },
          select: { workspaceId: true, status: true },
        })
        .catch(() => null)
      if (binding?.status === "active") {
        const inWorkspace = matched.filter((row) => row.workspaceId === binding.workspaceId)
        const personal = inWorkspace.find((row) => row.purpose === "personal")
        if (personal) return { kind: "account", account: personal }
        if (inWorkspace.length === 1) return { kind: "account", account: inWorkspace[0] }
      }
    }
  }
  return {
    kind: "ambiguous",
    enabledCount: rows.length,
    workspaces: rows.map((row) => row.workspaceId),
  }
}

export async function touchChannelAccount(accountId: string): Promise<void> {
  await prisma.imChannelAccount
    .update({ where: { id: accountId }, data: { lastEventAt: new Date() } })
    .catch(() => undefined)
}

// ============================================================
// 复用自动化 OAuth 应用凭据（飞书 / 企微）
// ============================================================
// 自动化（notification-channels）扫码推送依赖 env 应用凭据：飞书 FEISHU_APP_ID/
// FEISHU_APP_SECRET、企微 WECOM_CORP_ID/WECOM_AGENT_ID/WECOM_SECRET。IM webhook 入站
// 需要的应用级凭据与之高度重合，故实现「一键沿用」：后端从 env 补齐，用户只补
// 飞书 verificationToken（webhook 验签用），避免同一套应用密钥配置两遍。

export interface ImOAuthMeta {
  feishu: { oauthConfigured: boolean; appId: string | null }
  wecom: { oauthConfigured: boolean; corpId: string | null; agentId: string | null }
}

/** 读取自动化 OAuth env 元信息（仅返回非密钥字段，供前端提示"可一键沿用"） */
export function getImOAuthMeta(): ImOAuthMeta {
  const fe = getFeishuOAuthConfig()
  const we = getWecomOAuthConfig()
  return {
    feishu: { oauthConfigured: fe !== null, appId: fe?.appId ?? null },
    wecom: {
      oauthConfigured: we !== null,
      corpId: we?.corpId ?? null,
      agentId: we?.agentId ?? null,
    },
  }
}

/**
 * 若自动化 OAuth 已配置且凭据缺少应用级字段，从 env 补齐。
 * - 飞书：补齐 appId/appSecret（保留用户提供的 verificationToken）
 * - 企微：补齐 corpId/corpSecret/agentId（corpSecret←WECOM_SECRET；保留用户 token/encodingAESKey）
 * - 其它渠道原样返回
 */
export function mergeOAuthCredentials(
  channel: ImChannel,
  credentials: ImChannelCredentials,
): ImChannelCredentials {
  if (channel === "feishu") {
    const cfg = getFeishuOAuthConfig()
    if (cfg && (!credentials.appId || !credentials.appSecret)) {
      return {
        appId: cfg.appId,
        appSecret: cfg.appSecret,
        verificationToken:
          typeof credentials.verificationToken === "string"
            ? credentials.verificationToken
            : "",
        encryptKey:
          typeof credentials.encryptKey === "string" ? credentials.encryptKey : undefined,
      }
    }
    return credentials
  }
  if (channel === "wecom") {
    const cfg = getWecomOAuthConfig()
    if (cfg && (!credentials.corpId || !credentials.corpSecret || !credentials.agentId)) {
      return {
        corpId: cfg.corpId,
        corpSecret: cfg.secret,
        agentId: cfg.agentId,
        token: typeof credentials.token === "string" ? credentials.token : undefined,
        encodingAESKey: typeof credentials.encodingAESKey === "string" ? credentials.encodingAESKey : undefined,
      }
    }
    return credentials
  }
  return credentials
}

/**
 * 从入站 payload 中提取飞书 Verification Token（仅在学习窗口内使用）。
 * - url_verification：body.token（URL 保存握手）
 * - v2.0 普通事件：header.token（事件订阅已保存但 url_verification 不再重发时，
 *   普通消息事件可在此引导捕获，避免存库 token 永久为空导致验签失败）
 * - 旧版 schema 普通事件：body 顶层 token（与 verifyPlainTextEvent 的旧版回退一致）
 */
function extractVerificationToken(obj: Record<string, unknown>): string {
  if (obj.type === "url_verification") {
    return typeof obj.token === "string" ? obj.token.trim() : ""
  }
  const header = obj.header
  if (header && typeof header === "object" && !Array.isArray(header)) {
    const token = (header as Record<string, unknown>).token
    if (typeof token === "string") return token.trim()
  }
  return typeof obj.token === "string" ? obj.token.trim() : ""
}

/**
 * Verification Token 学习模式：存库凭据 token 为空时，从 url_verification 握手
 * 或首次普通事件 payload 中自动捕获该应用的 Verification Token 并加密落库，用户
 * 无需在飞书开放平台手动查找复制。捕获成功后返回更新后的完整凭据（调用方用其
 * 替换本次请求的凭据以通过验签）；不适用/已学习/失败均返回 null（fail-closed
 * 不变）。捕获来源优先 url_verification；若平台已保存回调地址不再重发握手，则回退
 * 到普通事件 header.token 引导捕获。
 *
 * 安全语义：仅在「token 尚未学习」这一窗口期信任 payload 中的 token，一次捕获
 * 后即固化——后续 token 不匹配的请求一律拒绝，无法被反复篡改。window 期内若
 * 攻击者已知 appId 可抢先投毒（appId 非机密），概率与影响可控（仅影响首次保存
 * 回调地址前的窗口），生产环境默认接受该权衡。
 */
export async function learnVerificationToken(
  account: { id: string; workspaceId?: string; encryptedCredentials: string },
  rawBody: string
): Promise<ImChannelCredentials | null> {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    const incoming = extractVerificationToken(obj)
    if (!incoming) return null
    const credentials = await decryptChannelCredentials(account)
    if (!credentials) return null
    const stored =
      typeof credentials.verificationToken === "string" ? credentials.verificationToken.trim() : ""
    if (stored) return null
    const merged: ImChannelCredentials = { ...credentials, verificationToken: incoming }
    const validated = validateChannelCredentials("feishu", merged)
    if (!validated.ok) return null
    const encrypted = await encryptCredential(JSON.stringify(validated.data))
    const hint = buildCredentialHint(validated.data)
    await prisma.imChannelAccount.update({
      where: { id: account.id },
      data: { encryptedCredentials: encrypted, credentialHint: hint },
    })
    logger.info("[im/channel-accounts] 自动捕获 Verification Token", {
      accountId: account.id,
      workspaceId: account.workspaceId ?? null,
      source: obj.type === "url_verification" ? "url_verification" : "header_token",
    })
    return validated.data
  } catch (err) {
    logger.warn("[im/channel-accounts] Verification Token 自动捕获失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}
