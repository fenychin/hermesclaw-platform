import { z } from "zod"

/**
 * SkillDraft Schema —— Skill 自学习产出的草稿契约（M11.2 #10）
 *
 * 当 Agent 基于高频触发 / 失败修复 / 用户反馈 / 评估报告等信号识别到当前
 * Skill 不足时，会生成一份 SkillDraft 提交给用户审批。审批通过后才会真的
 * 升级到 Skill 资产库；审批拒绝则保留为历史记录不再激活。
 *
 * - 100% zod 单源定义，禁止手写重复 interface
 * - 异步消费方必须先 z.parse / safeParse 校验
 * - 与 SKILL_DRAFT_VERSION 常量配套使用，演进时仅追加字段
 *
 * 落地 CLAUDE.md §2.2 Contract-First：契约先行。
 */
export const SKILL_DRAFT_VERSION = "0.1.0"

/** Draft 来源（哪个角色提出的 draft） */
export const SkillDraftProposedBySchema = z.enum(["user", "agent", "system"])

/** Draft 当前状态 */
export const SkillDraftStatusSchema = z.enum(["draft", "approved", "rejected"])

/**
 * SkillDraft 主 Schema
 *
 * 必填：draftId / sourceSkillId / workspaceId / proposedBy / trigger /
 *       proposedContent / rationale / status / createdAt / version
 */
export const SkillDraftSchema = z.object({
  /** Draft 全局唯一 ID（cuid/uuid 均可） */
  draftId: z.string().min(1),
  /** 被升级的源 Skill ID（M11.2 当前未必有真实 Skill，标记"__missing__" 由调用方自行决定） */
  sourceSkillId: z.string().min(1),
  /** 多租户空间隔离 */
  workspaceId: z.string().min(1),
  /** 触发主体 */
  proposedBy: SkillDraftProposedBySchema,
  /** 触发原因描述（如"高频失败 5 次"、"用户拒绝 3 次"） */
  trigger: z.string().min(1),
  /** 提议的 Skill 内容（YAML 或纯文本均可） */
  proposedContent: z.string().min(1),
  /** 提议理由 */
  rationale: z.string().min(1),
  /** 当前状态 */
  status: SkillDraftStatusSchema,
  /** 创建时间（ISO8601） */
  createdAt: z.string().datetime(),
  /** 契约版本号 */
  version: z.string().min(1),
})

export type SkillDraft = z.infer<typeof SkillDraftSchema>
export type SkillDraftProposedBy = z.infer<typeof SkillDraftProposedBySchema>
export type SkillDraftStatus = z.infer<typeof SkillDraftStatusSchema>
