/**
 * @hermesclaw/event-contracts — Governance 治理层常量
 *
 * 三域归属：Hermes / Governance
 *
 * 这些常量在编译期被 event-contracts / apps/web / hermes-kernel 共同引用，
 * 不得内联到业务代码中。
 *
 * Stage 1 P0 新增：
 *   - INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD
 *   - INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE（用于 ApprovalCheckpoint.inputSnapshot.type 判别）
 */

/**
 * 创建 InviteCampaign 时，若 emailRecipients.length >= 此阈值，
 * 则要求 OWNER 审批（无论 BudgetPolicy 是否为默认）。
 *
 * 阈值口径由业务侧决策；放为常量便于后续调整时只改一处。
 */
export const INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD = 10

/**
 * 标识"该 ApprovalCheckpoint 是为 InviteCampaign 创建触发的"。
 *
 * 用于 apps/web/src/app/api/approvals/[id]/decide/route.ts 的小范围 patch：
 *   inputSnapshot?.type === INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE
 *   → 调用 activateInviteCampaign(campaignId)
 *
 * 严禁魔法字符串散落；该常量是单一真相源。
 */
export const INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE =
  "invite.campaign.create" as const

/**
 * Outbox consumer lease 超时（consumer 抢占后必须在该时间内推进状态，
 * 否则下一个 tick 可接管）。
 */
export const OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS = 60_000

/**
 * Outbox retry backoff（毫秒）。
 * nextRetryAt = now + OUTBOX_RETRY_BACKOFF_MS * 2^(attemptCount-1)（指数退避）。
 */
export const OUTBOX_RETRY_BACKOFF_MS = 30_000

/**
 * Outbox 最大重试次数；超出后保持 FAILED，需人工介入。
 */
export const OUTBOX_MAX_ATTEMPTS = 3

/**
 * Cron 单次 tick 处理上限（防止 tick 自身超时）。
 */
export const OUTBOX_CRON_BATCH_LIMIT = 10

/**
 * Onboarding WorkflowRun 等待终态超时（毫秒）。
 * 超过此时间 Outbox 标 FAILED 等待下一 tick 重试。
 */
export const ONBOARDING_RUN_TERMINAL_TIMEOUT_MS = 5 * 60_000

// ─── Stage 1 P1 新增：Email Outbox 治理常量 ─────────────────────────────────

/**
 * Email Outbox consumer 单次 tick 处理上限。
 *
 * 低于 onboarding 的 OUTBOX_CRON_BATCH_LIMIT（10），因为 SMTP 发送速度远慢于
 * 本地 WorkflowRun 派发；每 tick 限制 5 封避免 SMTP 速率限制风暴。
 */
export const EMAIL_OUTBOX_CRON_BATCH_LIMIT = 5

/**
 * Email Outbox 重试退避基数（毫秒）。
 *
 * nextRetryAt = now + EMAIL_OUTBOX_RETRY_BACKOFF_MS * 2^(attemptCount-1)
 * 比 onboarding 退避更长（60s vs 30s），以应对邮件服务端的速率限制窗口。
 */
export const EMAIL_OUTBOX_RETRY_BACKOFF_MS = 60_000

/**
 * Email Outbox 最大重试次数。
 *
 * 与 OUTBOX_MAX_ATTEMPTS 一致（3 次）。超过后保持 FAILED 需人工介入。
 */
export const EMAIL_OUTBOX_MAX_ATTEMPTS = 3