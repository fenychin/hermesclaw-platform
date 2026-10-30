/**
 * 可靠性契约（B2 契约冻结）
 *
 * 三域归属：event-contracts（跨域共享底层）
 *
 * 对应 SPEC.md 第六章「状态同步与失败语义」与 4.3 节新增 model：
 *   - OperationOutbox：事务性外发记录（业务写入 + 副作用投递一致）
 *   - IdempotencyKey：写接口幂等键
 *   - DeadLetterJob：失败任务死信（人工处置）
 *
 * 本文件只定义跨域契约形状；Prisma 物理表在 B4（schema 拆分）落地。
 */

import { z } from "zod"
import { IdSchema } from "./shared"

/** 可靠性契约自身版本。 */
export const RELIABILITY_CONTRACT_VERSION = "1.0.0"

/** Outbox 投递状态。 */
export const OutboxStatusSchema = z.enum(["pending", "sent", "failed", "dead"])
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>

const TimestampString = z.string().min(1)

/**
 * OperationOutbox —— 事务性外发记录。
 *
 * 规则（SPEC §6.3）：
 *   - 外部副作用必须先与业务写入同事务落 outbox；
 *   - 分发器按 `nextRetryAt` 重试，超过上限转 `dead`；
 *   - 消费端按 `eventId` 幂等。
 */
export const OperationOutboxRecordSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  eventType: z.string().min(1),
  aggregateType: z.string().min(1),
  aggregateId: IdSchema,
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatusSchema.default("pending"),
  attempts: z.number().int().nonnegative().default(0),
  nextRetryAt: TimestampString.optional(),
  lastError: z.string().optional(),
  createdAt: TimestampString,
  sentAt: TimestampString.optional(),
})
export type OperationOutboxRecord = z.infer<typeof OperationOutboxRecordSchema>

/** 幂等键状态。 */
export const IdempotencyStatusSchema = z.enum([
  "in_progress",
  "completed",
  "failed",
])
export type IdempotencyStatus = z.infer<typeof IdempotencyStatusSchema>

/**
 * IdempotencyKey —— 写接口幂等键记录。
 *
 * 规则（SPEC §5.8）：
 *   - 同键同请求 24h 内返回首次响应；
 *   - 同键不同请求体返回 `idempotency.conflict`；
 *   - `(workspaceId, scope, key)` 唯一。
 */
export const IdempotencyKeyRecordSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  scope: z.string().min(1),
  key: z.string().min(1),
  requestHash: z.string().min(1),
  status: IdempotencyStatusSchema.default("in_progress"),
  responseRef: z.string().optional(),
  expiresAt: TimestampString,
  createdAt: TimestampString,
})
export type IdempotencyKeyRecord = z.infer<typeof IdempotencyKeyRecordSchema>

/** 死信任务状态。 */
export const DeadLetterStatusSchema = z.enum([
  "open",
  "retrying",
  "resolved",
  "ignored",
])
export type DeadLetterStatus = z.infer<typeof DeadLetterStatusSchema>

/**
 * DeadLetterJob —— 无法自动完成的任务，进入人工处置。
 *
 * 处置动作（重试 / 人工确认 / 关闭）必须写 AuditLog（SPEC §6.6）。
 */
export const DeadLetterJobSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  kind: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  error: z.string().min(1),
  attempts: z.number().int().nonnegative().default(0),
  status: DeadLetterStatusSchema.default("open"),
  createdAt: TimestampString,
  resolvedAt: TimestampString.optional(),
  resolvedBy: z.string().optional(),
})
export type DeadLetterJob = z.infer<typeof DeadLetterJobSchema>
