import { z } from "zod"
import { IdSchema, PayloadSchema } from "./shared"

/**
 * CronContinuity Schema —— 定时任务记忆连续性契约（M11 Phase 1）
 *
 * 对应 upstream-decisions.md #018 引入范围④。背景：Cron 曾是事实错误重灾区
 * （upstream-decisions 教训表），故契约化显式快照，禁止隐式内存态传递。
 * trigger = "cron" 的提炼任务跨重启连续性由 Snapshot 承载（memory-distill §2.3 联动点）。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 CRON_CONTINUITY_VERSION 常量配套使用，演进时仅追加字段
 *
 * 依据：docs/m11-phase1-contract-1.1.0-design.md §2.5 ｜ AGENTS.md §12.9
 */
export const CRON_CONTINUITY_VERSION = "0.1.0"

/** 快照状态机 */
export const CronContinuityStateSchema = z.enum([
  "scheduled",
  "running",
  "paused",
  "completed",
  "failed",
  "handed-off",
])

/**
 * CronContinuitySnapshot —— 跨重启显式快照契约
 */
export const CronContinuitySnapshotSchema = z.object({
  snapshotId: IdSchema,
  scheduleId: IdSchema,
  workspaceId: IdSchema,
  taskId: IdSchema,
  state: CronContinuityStateSchema,
  cronExpression: z.string().max(100).optional(),
  nextRunAt: z.string().datetime().optional(),
  /** 破坏性操作审批检查点（复用 §6.6 HUMAN_APPROVAL_CHECKPOINT 模式） */
  checkpointId: z.string().regex(/^acp-/).optional(),
  contextPayload: PayloadSchema,
  /** 对齐 ActionReceipt */
  lastReceiptId: IdSchema.optional(),
  continuityNotes: z.string().max(1000).optional(),
  capturedAt: z.string().datetime(),
})

/**
 * CronHandoffRecord —— 实例间交接记录契约
 */
export const CronHandoffRecordSchema = z.object({
  snapshotId: IdSchema,
  fromInstanceId: IdSchema,
  toInstanceId: IdSchema,
  handoffAt: z.string().datetime(),
  reason: z.enum(["restart", "timeout", "migration", "manual"]),
})

export type CronContinuityState = z.infer<typeof CronContinuityStateSchema>
export type CronContinuitySnapshot = z.infer<typeof CronContinuitySnapshotSchema>
export type CronHandoffRecord = z.infer<typeof CronHandoffRecordSchema>
