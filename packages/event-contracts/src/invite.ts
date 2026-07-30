/**
 * @hermesclaw/event-contracts — invite governance contracts
 *
 * 三域归属：Hermes / Governance
 *
 * 涉及对象（Stage 1 P0）：
 *   - BudgetPolicy
 *   - InviteCampaign
 *   - InviteToken
 *   - TesterWorkspaceBinding
 *   - InviteOnboardingOutbox
 *
 * 涉及输入 action：
 *   - CreateBudgetPolicyRequest
 *   - CreateInviteCampaignRequest
 *   - RedeemInviteTokenRequest（仅含 token；用 .strict() 拒绝 email / userId）
 *                                       ↓ 身份严格由 session.email 推导
 *                                       ↓ raw token 仅短时存在；DB 仅存 sha256
 *
 * 关键安全约束：
 *   - raw token 不进入 Zod schema 边界（DB 存 sha256，raw token 仅在请求体短暂存在）
 *   - email 在持久化层存储规范化的 email + emailFingerprint；AuditLog 仅写 emailFingerprint
 *   - InviteCampaign.status 状态机：DRAFT -> PENDING_APPROVAL -> ACTIVE -> CLOSED
 *                                                  \-> REJECTED
 *                                       ACTIVE -> EXPIRED | CLOSED
 *                                       业务终态（CLOSED/EXPIRED/REJECTED）可被 admin 归档
 *                                       归档由 archivedAt 字段独立标记，status 不参与
 *   - InviteToken.status 状态机：ISSUED -> REDEEMED | EXPIRED | REVOKED
 *   - OnboardingOutbox.status 状态机：PENDING -> DISPATCHING -> DISPATCHED -> COMPLETED | FAILED
 *
 * 详见 plan 文件 §C.1 与 §G 项核对。
 */

import { z } from "zod"

// ─── 枚举 ────────────────────────────────────────────────────────

/** WorkspaceKind：STANDARD = 生产 / 客户租户；TESTER = 邀约受邀测试专用隔离 workspace */
export const WorkspaceKindSchema = z.enum(["STANDARD", "TESTER"])
export type WorkspaceKind = z.infer<typeof WorkspaceKindSchema>

/** InviteCampaign 业务状态机
 *  注意：归档（archivedAt 非空）独立于业务状态，不增加 ARCHIVED 枚举值。
 *  归档仅是「列表过滤态」，业务终态保持不变（CLOSED/EXPIRED/REJECTED），
 *  恢复时直接清空 archivedAt 即可。
 */
export const InviteCampaignStatusSchema = z.enum([
  "DRAFT",
  "PENDING_APPROVAL",
  "ACTIVE",
  "REJECTED",
  "EXPIRED",
  "CLOSED",
])
export type InviteCampaignStatus = z.infer<typeof InviteCampaignStatusSchema>

/** InviteToken 状态机 */
export const InviteTokenStatusSchema = z.enum([
  "ISSUED",
  "REDEEMED",
  "EXPIRED",
  "REVOKED",
])
export type InviteTokenStatus = z.infer<typeof InviteTokenStatusSchema>

/** OnboardingOutbox 状态机（5 态，含 DISPATCHING 抢占态） */
export const OnboardingOutboxStatusSchema = z.enum([
  "PENDING",
  "DISPATCHING",
  "DISPATCHED",
  "COMPLETED",
  "FAILED",
])
export type OnboardingOutboxStatus = z.infer<typeof OnboardingOutboxStatusSchema>

/** TesterBinding 状态机 */
export const TesterBindingStatusSchema = z.enum(["ACTIVE", "REVOKED"])
export type TesterBindingStatus = z.infer<typeof TesterBindingStatusSchema>

/** EmailOutbox 状态机（P1 新增；与 OnboardingOutbox 一致但作用于 InviteEmailOutbox） */
export const EmailOutboxStatusSchema = z.enum([
  "PENDING",
  "DISPATCHING",
  "DISPATCHED",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
])
export type EmailOutboxStatus = z.infer<typeof EmailOutboxStatusSchema>

/** Budget quota kind（checkBudget 的 kind 入参） */
export const BudgetKindSchema = z.enum([
  "task",
  "real_llm_call",
  "connector_call",
])
export type BudgetKind = z.infer<typeof BudgetKindSchema>

/** Workspace 角色枚举（受邀测试用户固定为 MEMBER；不新增 TRIAL） */
export const TesterRoleSchema = z.enum(["VIEWER", "MEMBER", "ADMIN", "OWNER"])
export type TesterRole = z.infer<typeof TesterRoleSchema>

// ─── 通用工具 ────────────────────────────────────────────────────

/** ISO-8601 时间戳 */
const TimestampSchema = z.iso.datetime({ offset: true })

/** 非空 cuid/id 字符串 */
const IdSchema = z.string().min(1)

// ─── 5 个对象 schema（DB 行序列化输出校验）─────────────────────────

export const BudgetPolicySchema = z.object({
  policyId: IdSchema,
  workspaceId: IdSchema,
  dailyTaskQuota: z.number().int().nonnegative(),
  dailyRealLlmCallQuota: z.number().int().nonnegative(),
  connectorCallQuota: z.number().int().nonnegative(),
  llmNodeWhitelist: z.array(z.string()).default([]),
  isDefault: z.boolean().default(false),
  createdBy: IdSchema,
  createdAt: TimestampSchema,
})
export type BudgetPolicy = z.infer<typeof BudgetPolicySchema>

export const InviteCampaignSchema = z.object({
  campaignId: IdSchema,
  workspaceId: IdSchema,
  name: z.string().min(1).max(120),
  targetScenarioIds: z.array(z.string()).min(1),
  budgetPolicyId: IdSchema, // 必为真实外键；拒绝 null / "default" 哨兵值
  workspaceTemplateId: z.string().nullable().default(null), // P0 留空；P1 接入 ScenarioPack
  emailRecipients: z.array(z.string().email()).default([]),
  expiresAt: TimestampSchema,
  createdBy: IdSchema,
  status: InviteCampaignStatusSchema,
  archivedAt: TimestampSchema.nullable().default(null), // ARCHIVED 状态归档时间；非 ARCHIVED 时为 null
  archivedBy: IdSchema.nullable().default(null), // 执行归档的 userId；可审计追溯
  createdAt: TimestampSchema,
})
export type InviteCampaign = z.infer<typeof InviteCampaignSchema>

export const InviteTokenSchema = z.object({
  tokenId: IdSchema,
  campaignId: IdSchema,
  email: z.string().email(), // 规范化 email（trim + toLowerCase）
  emailFingerprint: z.string().min(64), // sha256(normalizeEmail)；AuditLog 写此值
  tokenHash: z.string().min(64), // sha256(rawToken)；rawToken 不入 schema
  expiresAt: TimestampSchema,
  singleUse: z.boolean().default(true),
  status: InviteTokenStatusSchema,
  redeemedAt: TimestampSchema.nullable(),
  redeemedByUserId: z.string().nullable(),
  revokedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
})
export type InviteToken = z.infer<typeof InviteTokenSchema>

export const TesterWorkspaceBindingSchema = z.object({
  bindingId: IdSchema,
  userId: IdSchema,
  workspaceId: IdSchema,
  campaignId: IdSchema,
  role: TesterRoleSchema.default("MEMBER"),
  status: TesterBindingStatusSchema.default("ACTIVE"),
  boundAt: TimestampSchema,
  revokedAt: TimestampSchema.nullable(),
})
export type TesterWorkspaceBinding = z.infer<
  typeof TesterWorkspaceBindingSchema
>

export const InviteOnboardingOutboxSchema = z.object({
  outboxId: IdSchema,
  workspaceId: IdSchema,
  userId: IdSchema,
  campaignId: IdSchema,
  tokenId: IdSchema,
  taskId: IdSchema, // TaskEnvelope.taskId
  workflowRunId: IdSchema.nullable(), // dispatch 成功后填；未成功前 null
  status: OnboardingOutboxStatusSchema,
  attemptCount: z.number().int().nonnegative().default(0),
  claimedAt: TimestampSchema.nullable(),
  claimedBy: z.string().nullable(),
  dispatchedAt: TimestampSchema.nullable(),
  completedAt: TimestampSchema.nullable(),
  nextRetryAt: TimestampSchema.nullable(),
  failureReason: z.string().nullable(),
  createdAt: TimestampSchema,
})
export type InviteOnboardingOutbox = z.infer<
  typeof InviteOnboardingOutboxSchema
>

// ─── P1 新增：InviteEmailOutbox（邮件投递专用 outbox）────────────────────

/**
 * 邮件投递 Outbox（Stage 1 P1）
 *
 * 状态机：与 OnboardingOutbox 一致（PENDING → DISPATCHING → DISPATCHED →
 *         COMPLETED / FAILED）。
 *
 * 一条记录对应一封邮件；由 Campaign 激活后批量写入。
 * 与 InviteOnboardingOutbox 不同，本 outbox 专用于外部邮件投递，
 * 必须关联 emailSendId 和 receiptId 以形成 ActionReceipt 证据链。
 */
/**
 * 邮件投递 Outbox（Stage 1 P1 / PII 整改）
 *
 * 状态机：PENDING → DISPATCHING → DISPATCHED → COMPLETED | FAILED | CANCELLED
 *
 * PII 整改：原始 email 不得持久化，仅以 AES-GCM 加密 blob + fingerprint 形式存储
 * - recipientEncrypted：base64(IV || authTag || ciphertext)
 * - recipientFingerprint：sha256(normalizeEmail)
 * - decrypt 调用仅在 sendEmail 瞬时发生（apps/web/src/lib/server/invite/recipient-crypto.ts）
 */
export const InviteEmailOutboxSchema = z.object({
  outboxId: IdSchema,
  workspaceId: IdSchema,
  campaignId: IdSchema,
  tokenId: IdSchema,

  /** sha256(normalizeEmail) — AuditLog / 跨实体追溯专用 */
  recipientFingerprint: z.string().min(64),
  /** AES-GCM 加密的规范化 email（base64 字符串） */
  recipientEncrypted: z.string().min(1),

  /** TaskEnvelope.taskId（Hermes 创建的邮件投递任务） */
  taskId: IdSchema,
  /** WorkflowRun.runId；dispatch 成功后填；未成功前 null */
  workflowRunId: IdSchema.nullable(),

  status: EmailOutboxStatusSchema,
  attemptCount: z.number().int().nonnegative().default(0),
  claimedAt: TimestampSchema.nullable(),
  claimedBy: z.string().nullable(),
  dispatchedAt: TimestampSchema.nullable(),
  completedAt: TimestampSchema.nullable(),
  nextRetryAt: TimestampSchema.nullable(),
  failureReason: z.string().nullable(),

  /** EmailSendLog.sendId — 邮件发送追踪 */
  emailSendId: z.string().nullable(),
  /** ActionReceipt.receiptId — 邮件投递执行证据 */
  receiptId: z.string().nullable(),

  /** 幂等键：invite-email:${campaignId}:${tokenId}（唯一约束） */
  idempotencyKey: z.string().min(1),

  createdAt: TimestampSchema,
})
export type InviteEmailOutbox = z.infer<typeof InviteEmailOutboxSchema>

// ─── P1 新增：CampaignDetailView（前端聚合视图）───────────────────────────

/** Campaign Detail 页面的聚合视图 schema */
export const CampaignDetailViewSchema = z.object({
  campaign: InviteCampaignSchema,
  scenarioStatuses: z.array(
    z.object({
      scenarioRef: z.string(),
      resolved: z.boolean(),
      displayName: z.string().nullable(),
      errors: z.array(z.string()),
    }),
  ),
  emailDelivery: z.object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    dispatched: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    lastDispatchedAt: z.string().nullable(),
  }),
  onboarding: z.object({
    total: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    avgCompletionMs: z.number().nullable(),
  }),
})
export type CampaignDetailView = z.infer<typeof CampaignDetailViewSchema>

// ─── 3 个 input action schema（Route Handler 入口校验）───────────

/** CreateBudgetPolicyRequest —— OWNER only */
export const CreateBudgetPolicyRequestSchema = z.object({
  dailyTaskQuota: z.number().int().nonnegative(),
  dailyRealLlmCallQuota: z.number().int().nonnegative(),
  connectorCallQuota: z.number().int().nonnegative(),
  llmNodeWhitelist: z.array(z.string()).default([]),
  isDefault: z.boolean().default(false), // OWNER 可设为默认
})
export type CreateBudgetPolicyRequest = z.infer<
  typeof CreateBudgetPolicyRequestSchema
>

/** CreateInviteCampaignRequest —— ADMIN+
 *  注意：emailRecipients 长度 + budgetPolicy.isDefault 共同决定是否需要 OWNER 审批
 *
 *  简化邀约闭环：emailRecipients 支持邮箱或手机号（手机号作为账号标识）
 *  后期落地真实手机验证码登录后，可再分离 phone 字段
 */
export const emailOrPhoneSchema = z
  .string()
  .min(1)
  .refine(
    (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || /^1[3-9]\d{9}$/.test(v),
    "请输入有效的邮箱或手机号",
  )

export const CreateInviteCampaignRequestSchema = z.object({
  name: z.string().min(1).max(120),
  targetScenarioIds: z.array(z.string()).min(1),
  budgetPolicyId: IdSchema,
  workspaceTemplateId: z.string().optional(), // P0 占位字段
  emailRecipients: z.array(emailOrPhoneSchema).default([]),
  expiresAt: TimestampSchema,
})
export type CreateInviteCampaignRequest = z.infer<
  typeof CreateInviteCampaignRequestSchema
>

/** RedeemInviteTokenRequest —— 严格（.strict）禁止额外字段
 *
 * 严禁接收 body.email / body.userId / body.workspaceId 等身份字段；
 * 身份必须由服务端从 auth() 解析的 session 推导。
 *
 * raw token 在 body 内短暂存在；服务端立即计算 sha256 并查表比对，不会
 * 落库 / 落日志 / 落 AuditLog。
 *
 * .strict() 体现方式：除 `token` 之外的多余字段被 zod 严格拒绝并抛
 * ZodError（区别于默认 strip 行为）；上游 Route Handler 必须先 .parse()
 * 并捕获 ZodError，将错误码统一为 INVITE_INVALID_OR_EXPIRED（防枚举）。
 *
 * 安全保证：
 *   - 仅允许 { token: string } 一组字段
 *   - raw token 通过后立即 hash 处理；DB 仅存 tokenHash
 *   - 所有身份字段（email / userId / workspaceId / role）全部由 session 推导
 */
export const RedeemInviteTokenRequestSchema = z
  .object({
    token: z.string().min(20),
  })
  .strict()
export type RedeemInviteTokenRequest = z.infer<
  typeof RedeemInviteTokenRequestSchema
>

// ─── 辅助 schema ─────────────────────────────────────────────────

/** 兑换响应（POST /invite-tokens/redeem 200） */
export const RedeemInviteTokenResponseSchema = z.object({
  workspaceId: IdSchema,
  bindingId: IdSchema,
  onboardingTaskId: IdSchema,
  role: TesterRoleSchema,
})
export type RedeemInviteTokenResponse = z.infer<
  typeof RedeemInviteTokenResponseSchema
>

/** Campaign 创建响应（含 redeemUrl；rawToken 仅在创建时一次性回显） */
export const CreateInviteCampaignResponseSchema = z.object({
  campaignId: IdSchema,
  status: InviteCampaignStatusSchema,
  approvalCheckpointId: IdSchema.optional(),
  inviteTokens: z
    .array(
      z.object({
        tokenId: IdSchema,
        emailFingerprint: z.string(),
        redeemUrl: z.string(), // 含 rawToken query string；admin 后台复制
      }),
    )
    .default([]),
  // 高风险 Campaign 通过审批后 token 签发不在 P0 范围
  tokenDeliveryStatus: z
    .enum(["AVAILABLE", "TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0"])
    .default("AVAILABLE"),
})
export type CreateInviteCampaignResponse = z.infer<
  typeof CreateInviteCampaignResponseSchema
>

/** ArchiveInviteCampaignRequest —— ADMIN+
 *  仅作用于业务终态（CLOSED / EXPIRED / REJECTED）。
 *  归档通过 archivedAt / archivedBy / archivedPrevStatus 三个字段独立标记，
 *  不修改 status；DB 记录保留，可通过 includeArchived=true 重新列出。
 *  服务端校验当前 status ∈ {CLOSED, EXPIRED, REJECTED} 否则返回 409 CAMPAIGN_NOT_ARCHIVABLE。
 */
export const ArchiveInviteCampaignRequestSchema = z
  .object({
    reason: z.string().max(200).optional(), // 归档原因，仅落 AuditLog，不持久化到 Campaign 行
  })
  .strict()
export type ArchiveInviteCampaignRequest = z.infer<
  typeof ArchiveInviteCampaignRequestSchema
>

/** RestoreArchivedCampaignRequest —— ADMIN+
 *  将已归档 Campaign 恢复：清空 archivedAt / archivedBy / archivedPrevStatus 字段，
 *  status 字段保持不变（归档前已记录在 archivedPrevStatus 上，恢复时 status 已是正确值）。
 *  本契约体为空对象；保留 .strict() 与未来扩展可能。
 */
export const RestoreArchivedCampaignRequestSchema = z
  .object({})
  .strict()
export type RestoreArchivedCampaignRequest = z.infer<
  typeof RestoreArchivedCampaignRequestSchema
>

/** 归档响应 */
export const ArchiveInviteCampaignResponseSchema = z.object({
  campaignId: IdSchema,
  /** 归档时刻的时间戳（同时写入 archivedAt 字段） */
  archivedAt: TimestampSchema,
  /** 归档前的业务终态（status 字段当前值，未改变） */
  status: InviteCampaignStatusSchema,
  archivedBy: IdSchema,
})
export type ArchiveInviteCampaignResponse = z.infer<
  typeof ArchiveInviteCampaignResponseSchema
>

/** 列表查询参数 —— 列表 GET /api/governance/invite-campaigns */
export const ListInviteCampaignsQuerySchema = z.object({
  status: InviteCampaignStatusSchema.optional(),
  includeArchived: z.boolean().default(false), // 默认隐藏已归档（archivedAt IS NOT NULL）
})
export type ListInviteCampaignsQuery = z.infer<
  typeof ListInviteCampaignsQuerySchema
>

// ─── 规范化 email 工具（业务逻辑层调用，不在 schema 内）─────────────

/**
 * 规范化 email：trim + toLowerCase
 * 必须同时持久化规范化 email 与 sha256(email) 两种形式：
 *   - email 用于兑换时与 session.email 比对
 *   - emailFingerprint 仅用于 AuditLog / 跨实体追溯
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** 构造 emailFingerprint：sha256(normalizeEmail(email))
 *  实际 sha256 计算由调用方负责（避免在 contract 层引入 crypto）
 *  本函数仅生成 fingerprint 字面量表达
 */
export function emailFingerprintPrefix(): string {
  return "sha256:"
}