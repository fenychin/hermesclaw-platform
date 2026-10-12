import { z } from "zod"

/**
 * Supermemory Contract —— 第三方 Supermemory 集成契约（§L.12 批次 C P2.3）
 *
 * 状态：M11.2 阶段 0% 实现（仅设计契约，未集成 SDK）。
 * 依据：AGENTS.md §3.1 核心契约对象 + hermesclaw_capability_session_runtime_contract.md §10.3
 *
 * ## 设计动机
 *
 * Supermemory 是 HermesClaw Memory 体系的**远端备份与跨会话同步层**。
 * 区别于本地 Memory（MemoryService + MemoryRevision），Supermemory：
 * - 提供跨 workspace 共享的企业级长期记忆
 * - 持久化 session-level 上下文（M11 缺失：当前 session 结束即丢失）
 * - 提供向量化检索（pgvector 之外的备份路径）
 *
 * ## 三域归属
 *
 * - Hermes 控制域：负责 ingest 决策（哪些 memory 推到 Supermemory）
 * - OpenClaw 执行域：负责实际 ingest/retrieve HTTP 调用
 * - Industry Pack：可注入"行业级 memory 优先级"策略
 *
 * ## M11.2 状态
 *
 * - 当前实现：仅契约定义（无 SDK 集成）
 * - 调用方必须通过 `SupermemoryAdapter.getStatus()` 检查 available
 * - available=false 时降级到本地 MemoryService（不抛异常）
 *
 * @module event-contracts
 */

// M11 Phase 1 定面：去 -draft 后缀，schema 冻结承诺（docs/m11-phase1-contract-1.1.0-design.md §3.2）
export const SUPERMEMORY_VERSION = "0.1.0"

/**
 * Supermemory Ingest 状态
 */
export const SupermemoryIngestStatusSchema = z.enum([
  "pending",
  "ingested",
  "failed",
  "rejected",
])
export type SupermemoryIngestStatus = z.infer<typeof SupermemoryIngestStatusSchema>

/**
 * Supermemory 记忆分类
 */
export const SupermemoryTierSchema = z.enum([
  "session",  // session-level 上下文
  "agent",    // agent-level 经验
  "project",  // project-level 沉淀
  "org",      // org-level SOP
])
export type SupermemoryTier = z.infer<typeof SupermemoryTierSchema>

/**
 * Supermemory 运行模式（单源枚举：memory-search.ts 等下游契约跨文件复用）
 */
export const SupermemoryModeSchema = z.enum(["remote", "local-fallback", "unavailable"])
export type SupermemoryMode = z.infer<typeof SupermemoryModeSchema>

/**
 * Supermemory 摄入请求
 */
export const SupermemoryIngestInputSchema = z.object({
  /** 业务 ID（traceId / memoryId / taskId 任一） */
  sourceId: z.string().min(1).max(200),
  /** 租户 ID（强制隔离） */
  workspaceId: z.string().min(1).max(100),
  /** 记忆层级 */
  tier: SupermemoryTierSchema,
  /** 记忆内容（≤ 8KB，与 MemoryService 上限对齐） */
  content: z.string().min(1).max(8000),
  /** 摘要（≤ 200 字符） */
  summary: z.string().max(200).optional(),
  /** 标签（用于检索） */
  tags: z.array(z.string()).max(20).default([]),
  /** 关联项目/客户/Agent ID */
  relatedProject: z.string().optional(),
  relatedAgent: z.string().optional(),
  /** 置信度（0-1） */
  confidence: z.number().min(0).max(1).default(0.8),
  /** 来源任务 ID（Hermes TaskEnvelope.taskId，用于溯源） */
  sourceTaskId: z.string().optional(),
  sourceWorkflowRunId: z.string().optional(),
})
export type SupermemoryIngestInput = z.infer<typeof SupermemoryIngestInputSchema>

/**
 * Supermemory 摄入结果
 */
export const SupermemoryIngestResultSchema = z.object({
  /** 状态 */
  status: z.enum(["success", "degraded", "error"]),
  /** 远端 Supermemory ID（success 时有值） */
  remoteId: z.string().optional(),
  /** 错误码 */
  errorCode: z.enum([
    "SDK_NOT_INSTALLED",
    "API_KEY_MISSING",
    "RATE_LIMITED",
    "NETWORK_ERROR",
    "PAYLOAD_TOO_LARGE",
    "VALIDATION_ERROR",
    "UNKNOWN",
  ]).optional(),
  /** 可读原因 */
  reason: z.string().optional(),
  /** 下一步建议 */
  nextStep: z.string().optional(),
  /** 是否已降级到本地 MemoryService */
  degradedToLocal: z.boolean().default(false),
})
export type SupermemoryIngestResult = z.infer<typeof SupermemoryIngestResultSchema>

/**
 * Supermemory 检索请求
 */
export const SupermemoryRetrieveInputSchema = z.object({
  workspaceId: z.string().min(1),
  query: z.string().min(1).max(500),
  topK: z.number().int().min(1).max(50).default(10),
  tier: SupermemoryTierSchema.optional(),
  minConfidence: z.number().min(0).max(1).default(0),
})
export type SupermemoryRetrieveInput = z.infer<typeof SupermemoryRetrieveInputSchema>

/**
 * Supermemory 检索结果条目
 */
export const SupermemoryMemoryEntrySchema = z.object({
  remoteId: z.string(),
  tier: SupermemoryTierSchema,
  content: z.string(),
  summary: z.string().optional(),
  tags: z.array(z.string()),
  confidence: z.number(),
  relevanceScore: z.number().min(0).max(1),
  relatedProject: z.string().optional(),
  relatedAgent: z.string().optional(),
  sourceTaskId: z.string().optional(),
  ingestedAt: z.string(),
})
export type SupermemoryMemoryEntry = z.infer<typeof SupermemoryMemoryEntrySchema>

/**
 * Supermemory 检索响应
 */
export const SupermemoryRetrieveResultSchema = z.object({
  status: z.enum(["success", "degraded", "error"]),
  entries: z.array(SupermemoryMemoryEntrySchema).default([]),
  mode: SupermemoryModeSchema,
  reason: z.string().optional(),
  nextStep: z.string().optional(),
})
export type SupermemoryRetrieveResult = z.infer<typeof SupermemoryRetrieveResultSchema>

/**
 * Supermemory Adapter 状态
 */
export const SupermemoryAdapterStatusSchema = z.object({
  available: z.boolean(),
  sdkInstalled: z.boolean(),
  apiKeyConfigured: z.boolean(),
  version: z.string(),
  implementationStage: z.enum(["design-only", "sdk-stub", "remote-call", "production"]),
})
export type SupermemoryAdapterStatus = z.infer<typeof SupermemoryAdapterStatusSchema>
