import { z } from "zod"

/**
 * MemoryRevision Schema —— 记忆修订版本化契约（子任务2）
 *
 * 将 MemoryRevision 从 Prisma-only 模型升级为 event-contracts 正式契约,
 * 明确修订的创建/查询/回滚接口,支撑 KCL(Knowledge Consistency Layer)机制。
 *
 * - 100% zod 单源定义,禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 MEMORY_REVISION_VERSION 常量配套使用,演进时仅追加字段
 *
 * 落地 CLAUDE.md §2.2 Contract-First:契约先行。
 * 依据:AGENTS.md §2.1 Memory 管理权 + §4.1 Harness 可进化对象边界。
 */
export const MEMORY_REVISION_VERSION = "0.1.0"

/** 修订来源(谁触发的修订) */
export const MemoryRevisionEditedBySchema = z.enum(["user", "agent", "system"])

/**
 * MemoryRevisionCreateInput —— 创建修订的输入契约
 *
 * 必填:memoryId / workspaceId / version / content / summary / editedBy
 * 可选:confidence / reason / previousContent
 */
export const MemoryRevisionCreateInputSchema = z.object({
  /** 被修订的记忆 ID */
  memoryId: z.string().min(1),
  /** 多租户空间隔离 */
  workspaceId: z.string().min(1),
  /** 修订版本号(从 1 开始,每次递增) */
  version: z.number().int().min(1),
  /** 修订后的内容 */
  content: z.string().min(1),
  /** 修订后的摘要 */
  summary: z.string().min(1),
  /** 置信度(0-1) */
  confidence: z.number().min(0).max(1).optional(),
  /** 修订原因 */
  reason: z.string().optional(),
  /** 修订前内容(用于回滚) */
  previousContent: z.string().optional(),
  /** 修订触发者 */
  editedBy: MemoryRevisionEditedBySchema,
})

/**
 * MemoryRevision —— 修订记录完整契约
 *
 * 在 CreateInput 基础上增加:id / createdAt / status
 */
export const MemoryRevisionSchema = MemoryRevisionCreateInputSchema.extend({
  /** 修订记录全局唯一 ID */
  id: z.string().min(1),
  /** 创建时间(ISO8601) */
  createdAt: z.string().datetime(),
  /** 修订状态 */
  status: z.enum(["active", "rolled-back"]),
  /** 契约版本号 */
  contractVersion: z.string().min(1),
})

/**
 * MemoryRevisionRollbackInput —— 回滚修订的输入契约
 *
 * 回滚操作需指定目标修订 ID,系统会恢复到该修订的内容。
 * 回滚操作需 ADMIN 审批(复用 ApprovalCheckpoint)。
 */
export const MemoryRevisionRollbackInputSchema = z.object({
  /** 目标修订 ID */
  revisionId: z.string().min(1),
  /** 被回滚的记忆 ID */
  memoryId: z.string().min(1),
  /** 多租户空间隔离 */
  workspaceId: z.string().min(1),
  /** 回滚操作者 */
  rolledBackBy: z.string().min(1),
  /** 回滚原因 */
  reason: z.string().min(1),
  /** 审批检查点 ID(acp- 前缀,复用 §6.6 模式) */
  approvalCheckpointId: z.string().regex(/^acp-/),
})

export type MemoryRevision = z.infer<typeof MemoryRevisionSchema>
export type MemoryRevisionCreateInput = z.infer<typeof MemoryRevisionCreateInputSchema>
export type MemoryRevisionRollbackInput = z.infer<typeof MemoryRevisionRollbackInputSchema>
export type MemoryRevisionEditedBy = z.infer<typeof MemoryRevisionEditedBySchema>
