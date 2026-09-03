import { z } from "zod"
import { IdSchema } from "./shared"
import { SupermemoryTierSchema, SupermemoryModeSchema } from "./supermemory"

/**
 * MemorySearch Schema —— 记忆检索契约（M11 Phase 1）
 *
 * 对应 upstream-decisions.md #018 引入范围③（FTS5 跨会话检索 + LLM 摘要，
 * 含 native/fts5_cjk 中文 bigram 索引）。收敛对象：memory-adapter.queryMemory
 * 占位翻转（B2）+ Supermemory.Retrieve。
 *
 * 中文检索注记：FTS5 CJK bigram 由实现层承担，契约不引入分词预处理字段
 * （局部性：调用方无需知道索引方式）。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 MEMORY_SEARCH_VERSION 常量配套使用，演进时仅追加字段
 *
 * 隐私边界：org tier 不进默认 tier 集，跨 workspace 检索仅经 Supermemory
 * org tier 显式授权路径（§4 规则4）。
 *
 * 依据：docs/m11-phase1-contract-1.1.0-design.md §2.2 ｜ AGENTS.md §12.9
 */
export const MEMORY_SEARCH_VERSION = "1.0.0"

/**
 * MemorySearchInput —— 检索输入契约
 */
export const MemorySearchInputSchema = z.object({
  workspaceId: IdSchema,
  query: z.string().trim().min(1).max(500),
  /** org tier 不进默认集（§4 规则4 域隔离） */
  tiers: z
    .array(SupermemoryTierSchema)
    .min(1)
    .max(4)
    .default(["session", "agent", "project"]),
  topK: z.number().int().min(1).max(50).default(8),
  minConfidence: z.number().min(0).max(1).default(0.5),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  timeRange: z
    .object({ from: z.string().datetime(), to: z.string().datetime() })
    .optional(),
})

/**
 * MemorySearchHit —— 检索命中条目契约
 */
export const MemorySearchHitSchema = z.object({
  memoryId: IdSchema,
  tier: SupermemoryTierSchema,
  score: z.number().min(0).max(1),
  snippet: z.string().max(500),
  revision: z.number().int().positive(),
  capturedAt: z.string().datetime(),
  tags: z.array(z.string().max(40)).max(20).default([]),
})

/**
 * MemorySearchResult —— 检索结果契约
 */
export const MemorySearchResultSchema = z.object({
  contractVersion: z.string().min(1),
  /** 单源复用 supermemory.ts：remote | local-fallback | unavailable */
  mode: SupermemoryModeSchema,
  hits: z.array(MemorySearchHitSchema).max(50).default([]),
  degradedTo: z.array(z.string().min(1)).default([]),
})

export type MemorySearchInput = z.infer<typeof MemorySearchInputSchema>
export type MemorySearchHit = z.infer<typeof MemorySearchHitSchema>
export type MemorySearchResult = z.infer<typeof MemorySearchResultSchema>
