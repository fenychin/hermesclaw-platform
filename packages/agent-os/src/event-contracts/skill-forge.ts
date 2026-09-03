import { z } from "zod"
import { IdSchema } from "./shared"

/**
 * SkillForge Schema —— 技能锻造过程契约（M11 Phase 1）
 *
 * 对应 upstream-decisions.md #018 引入范围②（hermes-agent v0.21.0 自主 skill
 * 生成 + 使用中自我改进）。过程与工件分离：SkillForge 是「锻造过程」契约，
 * SkillDraft（skill-draft.ts）是「锻造产物工件」契约，审批通过才升级入 Skill 资产库。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 SKILL_FORGE_VERSION 常量配套使用，演进时仅追加字段
 *
 * 治理红线：生成的 skill 必须过 UIRR 五层审查；rejected-precheck 仅用于隐私
 * 预检不过（含 restricted 证据）与边界预检不过；capability-registry 写入仅限
 * governance|core（assertCapabilityRegistryWritePath）。
 *
 * 依据：docs/m11-phase1-contract-1.1.0-design.md §2.4 ｜ AGENTS.md §12.9
 */
export const SKILL_FORGE_VERSION = "0.1.0"

/** 锻造触发信号（对齐 skill-draft.ts 四信号触发模型） */
export const SkillForgeSignalSchema = z.enum([
  "high-frequency-failure", // 高频失败
  "repeated-procedure", // 重复流程
  "user-instruction", // 用户指令
  "distill-candidate", // 来自 MemoryDistill kind=skill-candidate 的产物
])

/**
 * SkillForgeInput —— 锻造输入契约
 *
 * proposedContent 承载 agentskills.io SKILL.md 全文（≤16000 字符，§5 映射表）；
 * restricted 证据禁止进入 proposedContent（隐私边界 §4 规则5）。
 */
export const SkillForgeInputSchema = z.object({
  workspaceId: IdSchema,
  sourceSkillId: IdSchema.optional(),
  signals: z.array(SkillForgeSignalSchema).min(1).max(4),
  evidence: z.object({
    sessionIds: z.array(IdSchema).max(100).default([]),
    occurrences: z.number().int().positive().optional(),
    failureRate: z.number().min(0).max(1).optional(),
  }),
  proposedContent: z.string().trim().min(1).max(16000),
  rationale: z.string().trim().min(1).max(1000),
  proposedBy: z.enum(["agent", "user", "system"]),
})

/**
 * SkillForgeResult —— 锻造结果契约
 */
export const SkillForgeResultSchema = z.object({
  contractVersion: z.string().min(1),
  /** 产物 → SkillDraft 资产 */
  draftId: IdSchema,
  reviewPath: z.enum(["uirr-five-layer", "human-approval"]),
  status: z.enum(["submitted", "rejected-precheck"]),
  /** 复用 §6.6 审批模式（acp- 前缀） */
  approvalCheckpointId: z.string().regex(/^acp-/).optional(),
  reason: z.string().max(500).optional(),
})

export type SkillForgeSignal = z.infer<typeof SkillForgeSignalSchema>
export type SkillForgeInput = z.infer<typeof SkillForgeInputSchema>
export type SkillForgeResult = z.infer<typeof SkillForgeResultSchema>
