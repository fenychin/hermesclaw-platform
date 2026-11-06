import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { encryptCredential, decryptCredential } from "@/lib/server/crypto"
import { logger } from "@/lib/logger"
// IM 入站凭据复用自动化（notification-channels）已配置的应用凭据（OAuth env）
import { getFeishuOAuthConfig } from "@/lib/server/notification-channels/feishu-oauth"
import { getWecomOAuthConfig } from "@/lib/server/notification-channels/wecom-oauth"

export const IM_CHANNELS = ["feishu", "wecom", "telegram", "whatsapp", "discord"] as const

export type ImChannel = (typeof IM_CHANNELS)[number]

export const ImChannelSchema = z.enum(IM_CHANNELS)

export type ImChannelCredentials = Record<string, unknown>

export class ChannelCredentialsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ChannelCredentialsError"
  }
}

export interface ChannelAccountSummary {
  id: string
  workspaceId: string
  channel: ImChannel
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

interface ImChannelAccountRow {
  id: string
  workspaceId: string
  channel: string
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
  // 可选：空串视为未填写（待学习模式从 url_verification 自动捕获）
  verificationToken: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().min(1).optional()
  ),
})

const WecomCredentialsSchema = z.object({
  corpId: z.string().min(1),
  corpSecret: z.string().min(1),
  agentId: z.string().min(1),
  token: z.string().optional(),
  encodingAESKey: z.string().optional(),
})

const TelegramCredentialsSchema = z.object({
  botToken: z.string().min(1),
  // setWebhook(secret_token) 防伪造密钥：保存时由服务端自动生成并加密落库
  // （verifyWebhook 为 fail-closed 设计，缺失时拒绝一切真实投递 —— 不可留空）
  secretToken: z.string().min(1).optional(),
})

const DiscordCredentialsSchema = z.object({
  botToken: z.string().min(1),
  // P4：Interactions Endpoint 验签公钥（Developer Portal 的 Ed25519 Public Key）
  publicKey: z.string().min(1),
})

const WhatsappCredentialsSchema = z.object({
  sessionName: z.string().min(1).optional(),
  phone: z.string().min(1).optional(),
})

const CREDENTIAL_SCHEMAS: Record<ImChannel, z.ZodType<ImChannelCredentials>> = {
  feishu: FeishuCredentialsSchema,
  wecom: WecomCredentialsSchema,
  telegram: TelegramCredentialsSchema,
  whatsapp: WhatsappCredentialsSchema,
  discord: DiscordCredentialsSchema,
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

export async function listChannelAccounts(workspaceId: string): Promise<ChannelAccountSummary[]> {
  const rows = await prisma.imChannelAccount.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  })
  return rows.map(toSummary)
}

export async function getChannelAccount(
  workspaceId: string,
  channel: ImChannel
): Promise<ChannelAccountSummary | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel: { workspaceId, channel } },
  })
  return row ? toSummary(row) : null
}

/**
 * 取含密文的原始行（仅限删除渠道后解密凭据做副作用清理等服务器内部场景，
 * 禁止将返回值透出 API 响应 —— encryptedCredentials 绝不下发前端）
 */
export async function getChannelAccountWithCredentials(
  workspaceId: string,
  channel: ImChannel
): Promise<{ id: string; channel: ImChannel; encryptedCredentials: string } | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel: { workspaceId, channel } },
    select: { id: true, channel: true, encryptedCredentials: true },
  })
  if (!row) return null
  return {
    id: row.id,
    channel: row.channel as ImChannel,
    encryptedCredentials: row.encryptedCredentials,
  }
}

export interface UpsertChannelAccountInput {
  workspaceId: string
  channel: ImChannel
  displayName?: string | null
  credentials: ImChannelCredentials
  enabled?: boolean
}

export async function upsertChannelAccount(
  input: UpsertChannelAccountInput
): Promise<ChannelAccountSummary> {
  const validated = validateChannelCredentials(input.channel, input.credentials)
  if (!validated.ok) {
    throw new ChannelCredentialsError(`渠道凭据不合法: ${validated.message}`)
  }
  const encrypted = await encryptCredential(JSON.stringify(validated.data))
  const hint = buildCredentialHint(validated.data)
  const row = await prisma.imChannelAccount.upsert({
    where: {
      workspaceId_channel: { workspaceId: input.workspaceId, channel: input.channel },
    },
    create: {
      workspaceId: input.workspaceId,
      channel: input.channel,
      displayName: input.displayName ?? null,
      encryptedCredentials: encrypted,
      credentialHint: hint,
      enabled: input.enabled ?? true,
    },
    update: {
      displayName: input.displayName !== undefined ? input.displayName : undefined,
      encryptedCredentials: encrypted,
      credentialHint: hint,
      enabled: input.enabled,
    },
  })
  return toSummary(row)
}

export interface UpdateChannelAccountInput {
  displayName?: string | null
  enabled?: boolean
  /** 2026-10-18 M3：绑定项目空间（null 解绑）——外部客户消息直路由进项目客服会话 */
  projectId?: string | null
  /** 接待 Agent（null 回退项目第一个 AGENT 成员解析） */
  agentId?: string | null
}

export async function updateChannelAccount(
  workspaceId: string,
  channel: ImChannel,
  data: UpdateChannelAccountInput
): Promise<ChannelAccountSummary | null> {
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
      where: { workspaceId_channel: { workspaceId, channel } },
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
  channel: ImChannel
): Promise<boolean> {
  const row = await prisma.imChannelAccount
    .delete({ where: { workspaceId_channel: { workspaceId, channel } } })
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
  channel: ImChannel
): Promise<ImChannelCredentials | null> {
  const row = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel: { workspaceId, channel } },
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

export async function findAccountForIngress(
  channel: ImChannel,
  workspaceIdHint?: string | null,
  hints?: IngressAccountHints | null
): Promise<IngressAccountResolution> {
  if (workspaceIdHint) {
    const row = await prisma.imChannelAccount.findUnique({
      where: { workspaceId_channel: { workspaceId: workspaceIdHint, channel } },
    })
    if (!row || !row.enabled) return { kind: "not_found" }
    return { kind: "account", account: row }
  }
  const rows = await prisma.imChannelAccount.findMany({
    where: { channel, enabled: true },
    take: 10,
  })
  if (rows.length === 0) return { kind: "not_found" }
  if (rows.length > 1) {
    // 未指定工作区时，优先用 webhook payload 内的凭据线索（appId/verificationToken）消歧；
    // 线索缺失或匹配到多个（如多工作区重复配置同一应用）时，再用发送者身份反查其
    // 已生效的 ImUserBinding 所属工作区。仍无法唯一确定时返回 ambiguous（路由层 409）。
    if (hints) {
      const matched = await filterAccountsByHints(channel, rows, hints)
      if (matched.length === 1) return { kind: "account", account: matched[0] }
      if (matched.length > 1 && hints.senderId) {
        const binding = await prisma.imUserBinding
          .findUnique({
            where: {
              channel_platformUserId: {
                channel,
                platformUserId: hints.senderId,
              },
            },
            select: { workspaceId: true, status: true },
          })
          .catch(() => null)
        if (binding?.status === "active") {
          const byWorkspace = matched.find((row) => row.workspaceId === binding.workspaceId)
          if (byWorkspace) return { kind: "account", account: byWorkspace }
        }
      }
    }
    return {
      kind: "ambiguous",
      enabledCount: rows.length,
      workspaces: rows.map((row) => row.workspaceId),
    }
  }
  return { kind: "account", account: rows[0] }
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
        verificationToken: typeof credentials.verificationToken === "string" ? credentials.verificationToken : "",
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
