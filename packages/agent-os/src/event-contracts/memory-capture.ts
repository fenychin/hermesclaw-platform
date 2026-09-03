import { z } from "zod"
import { IdSchema, PayloadSchema } from "./shared"
import { SupermemoryTierSchema } from "./supermemory"

/**
 * MemoryCapture Schema —— 记忆捕获契约（M11 Phase 1）
 *
 * 对应 upstream-decisions.md #018 引入范围③的写入半边。收敛对象：
 * memory-adapter.writeMemory 占位翻转（B2）+ Supermemory.Ingest。
 *
 * v0.21.0 翻转点：当前 writeMemory 返回 partial_capability（上游未暴露 memory
 * MCP 工具），调用方按 degradedTo 降级到 hermes.kernel.memory（Prisma
 * MemoryService 兜底）；沙盒验证 v0.21.0 后（B2）翻转为 remote-call。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 MEMORY_CAPTURE_VERSION 常量配套使用，演进时仅追加字段
 *
 * 隐私边界：source 溯源必填，来源决定保留策略，user-explicit 记录不可被
 * distillation 自动裁剪（§4 规则2）；sensitivity 三级分级（§4 规则1）；
 * 写入即建 MemoryRevision 修订链，可回滚（§4 规则3）。
 *
 * 依据：docs/m11-phase1-contract-1.1.0-design.md §2.1 ｜ AGENTS.md §12.9
 */
export const MEMORY_CAPTURE_VERSION = "1.0.0"

/** 捕获来源（溯源必填：来源决定保留策略，§4 规则2） */
export const MemoryCaptureSourceSchema = z.enum([
  "task-receipt",
  "conversation",
  "distillation",
  "user-explicit",
  "cron-continuity",
])

/** 隐私分级（§4 规则1：standard / sensitive / restricted） */
export const SensitivitySchema = z.enum(["standard", "sensitive", "restricted"])

/**
 * MemoryCaptureInput —— 捕获输入契约
 */
export const MemoryCaptureInputSchema = z.object({
  workspaceId: IdSchema,
  sessionId: IdSchema.optional(),
  sourceTaskId: IdSchema.optional(),
  source: MemoryCaptureSourceSchema,
  /** 单源复用：session | agent | project | org */
  tier: SupermemoryTierSchema,
  content: z.string().trim().min(1).max(8000),
  summary: z.string().trim().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  confidence: z.number().min(0).max(1).default(0.8),
  retention: z.enum(["ephemeral", "persistent"]).default("persistent"),
  /** 对齐 MemoryEntry.ttl（≤ 1 年） */
  ttlSeconds: z.number().int().positive().max(31536000).optional(),
  sensitivity: SensitivitySchema.default("standard"),
  /** payload 最小化：禁 PII 走旁路字段（§4） */
  payload: PayloadSchema.optional(),
})

/**
 * MemoryCaptureResult —— 捕获结果契约
 */
export const MemoryCaptureResultSchema = z
  .object({
    contractVersion: z.string().min(1),
    status: z.enum(["captured", "deduplicated", "rejected"]),
    memoryId: IdSchema.optional(),
    /** 写入即建 MemoryRevision 修订链，v1 起步 */
    revision: z.number().int().positive().optional(),
    reason: z.string().max(500).optional(),
    degradedTo: z.array(z.string().min(1)).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.status === "captured" && (!v.memoryId || !v.revision)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "captured 状态必须携带 memoryId 与 revision（写入即建修订链）",
      })
    }
    if (v.status === "rejected" && !v.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "rejected 状态必须携带 reason",
      })
    }
  })

export type MemoryCaptureSource = z.infer<typeof MemoryCaptureSourceSchema>
export type Sensitivity = z.infer<typeof SensitivitySchema>
export type MemoryCaptureInput = z.infer<typeof MemoryCaptureInputSchema>
export type MemoryCaptureResult = z.infer<typeof MemoryCaptureResultSchema>
