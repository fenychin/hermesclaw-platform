import { z } from "zod"
import { IdSchema } from "./shared"
import { SupermemoryTierSchema } from "./supermemory"
import { SkillForgeInputSchema } from "./skill-forge"

/**
 * MemoryDistill Schema —— 梦境提炼契约（M11 Phase 1）
 *
 * 对应 upstream-decisions.md #018 引入范围①的提炼半边（Agent-curated memory +
 * 周期性记忆提炼）。全新设计面，无实现 → 0.1.0。
 *
 * 联动点：trigger = "cron" 的提炼任务跨重启连续性由 CronContinuity 快照承载
 * （cron-continuity.ts）；kind = "skill-candidate" 的发现携带 SkillForgeInput
 * 进入锻造流程（skill-forge.ts）。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 MEMORY_DISTILL_VERSION 常量配套使用，演进时仅追加字段
 *
 * 隐私边界：user-explicit 记录不可被 distillation 自动裁剪或改写（§4 规则2）；
 * evidenceMemoryIds 引用 restricted 记录时 finding 降密处理（§4 规则5）。
 *
 * 依据：docs/m11-phase1-contract-1.1.0-design.md §2.3 ｜ AGENTS.md §12.9
 */
export const MEMORY_DISTILL_VERSION = "0.1.0"

/** 提炼触发方式 */
export const MemoryDistillTriggerSchema = z.enum([
  "manual",
  "cron",
  "session-end",
  "token-budget",
])

/** 发现类型 */
export const MemoryDistillKindSchema = z.enum([
  "insight",
  "pattern",
  "contradiction",
  "skill-candidate",
])

/**
 * MemoryDistillJob —— 提炼任务契约
 */
export const MemoryDistillJobSchema = z.object({
  jobId: IdSchema,
  workspaceId: IdSchema,
  trigger: MemoryDistillTriggerSchema,
  window: z.object({ from: z.string().datetime(), to: z.string().datetime() }),
  tierScope: z.array(SupermemoryTierSchema).min(1).max(4),
  maxTokens: z.number().int().positive().optional(),
})

/**
 * MemoryDistillFinding —— 提炼发现契约
 */
export const MemoryDistillFindingSchema = z
  .object({
    findingId: IdSchema,
    kind: MemoryDistillKindSchema,
    statement: z.string().trim().min(1).max(500),
    evidenceMemoryIds: z.array(IdSchema).min(1).max(50),
    confidence: z.number().min(0).max(1),
    /** 单源引用 skill-forge.ts：skill-candidate 类发现必带 */
    skillProposal: SkillForgeInputSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "skill-candidate" && !v.skillProposal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "skill-candidate 类发现必须携带 skillProposal",
      })
    }
  })

/**
 * MemoryDistillResult —— 提炼结果契约
 */
export const MemoryDistillResultSchema = z.object({
  contractVersion: z.string().min(1),
  jobId: IdSchema,
  status: z.enum(["completed", "partial", "failed"]),
  findings: z.array(MemoryDistillFindingSchema).max(50).default([]),
  /** 提炼晋升 = 新建 MemoryRevision */
  promotedMemoryIds: z.array(IdSchema).default([]),
  tokensConsumed: z.number().int().nonnegative().default(0),
  degradedTo: z.array(z.string().min(1)).default([]),
})

export type MemoryDistillTrigger = z.infer<typeof MemoryDistillTriggerSchema>
export type MemoryDistillKind = z.infer<typeof MemoryDistillKindSchema>
export type MemoryDistillJob = z.infer<typeof MemoryDistillJobSchema>
export type MemoryDistillFinding = z.infer<typeof MemoryDistillFindingSchema>
export type MemoryDistillResult = z.infer<typeof MemoryDistillResultSchema>
