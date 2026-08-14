import { z } from "zod"
import {
  AutomationLevelSchema,
  RiskLevelSchema,
} from "./shared"

/** HumanApprovalCheckpoint 独立契约版本。 */
export const HUMAN_APPROVAL_CHECKPOINT_VERSION = "1.0.0"

export const ApprovalDecisionSchema = z.enum(['pending', 'approved', 'rejected', 'expired', 'auto-approved'])
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>

/** 审批检查点状态（保持向后兼容）。 */
export const ApprovalStatusSchema = ApprovalDecisionSchema
export type ApprovalStatus = ApprovalDecision

/**
 * ApprovalTriggerReason —— HumanApprovalCheckpoint.triggerReason 字段唯一真相源
 *
 * AGENTS.md §3.5 强契约：triggerReason 必须引用本常量，禁止自由字符串/模板字符串拼接。
 *
 * 使用方式：
 *   import { ApprovalTriggerReason } from "@hermesclaw/event-contracts"
 *   await createApprovalCheckpoint({ triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH, ... })
 *
 * 与 zod enum schema 同源：本常量键值与 ApprovalTriggerReasonSchema 枚举值一一对应。
 */
export const ApprovalTriggerReason = {
  /** high 风险动作触发审批 */
  RISK_LEVEL_HIGH: 'risk.level.high',
  /** critical 风险动作触发审批 */
  RISK_LEVEL_CRITICAL: 'risk.level.critical',
  /** L3/L4 自动化等级触发审批 */
  AUTOMATION_LEVEL_L3_L4: 'automation.level.l3_l4',
  /** 不可逆动作触发审批（预留） */
  IRREVERSIBLE_ACTION: 'irreversible.action',
  /** 评估提案生成触发审批 */
  EVAL_PROPOSAL_GENERATED: 'eval.proposal.generated',
  /** Canary 灰度激活触发审批（预留） */
  CANARY_ACTIVATION: 'canary.activation',
  /** 人工升级接管触发审批 */
  MANUAL_ESCALATION: 'manual.escalation',
  /** 交付计划提案触发审批 */
  PLAN_DELIVERY_PROPOSED: 'plan.delivery.proposed',
  // P2-5 波扩展（2026-07-25 v3.44.07-dev）
  /** L4 Skill 绑定审批（agent 级 + project 级统一） */
  SKILL_BINDING_L4_APPROVAL: 'skill.binding.l4_approval',
  /** Skill 自学习草稿评审 */
  SKILL_DRAFT_REVIEW: 'skill.draft.review',
  /** MemoryPolicy topK 变更审批 */
  MEMORY_POLICY_CHANGE: 'memory.policy.change',
  /** 评估窗口指标触发自适应优化规则审批 */
  EVAL_WINDOW_ADAPTIVE: 'eval.window.adaptive',
  /** 能力晋升（scorecard 门禁通过后请求生命周期晋升） */
  CAPABILITY_PROMOTION: 'capability.promotion',
} as const

export type ApprovalTriggerReason = (typeof ApprovalTriggerReason)[keyof typeof ApprovalTriggerReason]

/** Zod 校验 schema（与 ApprovalTriggerReason 常量同源） */
export const ApprovalTriggerReasonSchema = z.enum([
  ApprovalTriggerReason.RISK_LEVEL_HIGH,
  ApprovalTriggerReason.RISK_LEVEL_CRITICAL,
  ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
  ApprovalTriggerReason.IRREVERSIBLE_ACTION,
  ApprovalTriggerReason.EVAL_PROPOSAL_GENERATED,
  ApprovalTriggerReason.CANARY_ACTIVATION,
  ApprovalTriggerReason.MANUAL_ESCALATION,
  ApprovalTriggerReason.PLAN_DELIVERY_PROPOSED,
  ApprovalTriggerReason.SKILL_BINDING_L4_APPROVAL,
  ApprovalTriggerReason.SKILL_DRAFT_REVIEW,
  ApprovalTriggerReason.MEMORY_POLICY_CHANGE,
  ApprovalTriggerReason.EVAL_WINDOW_ADAPTIVE,
  ApprovalTriggerReason.CAPABILITY_PROMOTION,
])

/**
 * HumanApprovalCheckpoint —— 人工审批检查点。
 *
 * 高危动作 / 无回执写操作 / L3 高风险 / L4 默认禁止场景必须走审批流（AGENTS §3.4 / §5.2 / §6）。
 * 审批状态由 Hermes 作为 Source of Truth 持有（CLAUDE §4.2）。
 */
export const HumanApprovalCheckpointSchema = z.object({
  /** 检查点唯一 ID。 */
  checkpointId: z.string(),
  /** 关联任务 ID。 */
  taskId: z.string().optional(),
  /** 关联工作流运行 ID。 */
  workflowRunId: z.string().optional(),
  /** 关联提案 ID。 */
  proposalId: z.string().optional(),
  /** 工作区 ID */
  workspaceId: z.string(),
  /** 审批决策 */
  decision: ApprovalDecisionSchema,
  /** 状态（兼容老字段，映射至 decision） */
  status: ApprovalStatusSchema.optional(),
  /** 触发原因 */
  triggerReason: ApprovalTriggerReasonSchema,
  /** 发起请求时刻（ISO-8601）。 */
  requestedAt: z.coerce.date(),
  /** 裁决时刻（ISO-8601，已裁决时提供）。 */
  decidedAt: z.coerce.date().optional(),
  /** 审批人 ID（已裁决时提供）。 */
  decidedBy: z.string().optional(),
  /** 超时过期时刻 */
  expiresAt: z.coerce.date(),
  /** 触发审批的动作风险等级。 */
  riskLevel: RiskLevelSchema,
  /** 触发审批的自动化等级。 */
  automationLevel: AutomationLevelSchema,
  /** 给审批人的人类可读摘要 */
  actionSummary: z.string(),
  /** 审批时的完整输入快照 */
  inputSnapshot: z.record(z.string(), z.unknown()),
  /** 快照版本 */
  policySnapshotVersion: z.string(),
  /** 要求的签字人 */
  requiredSigners: z.array(z.string()).optional(),
  /** 已签字人列表 */
  signedList: z.array(z.string()).optional(),
  /** 契约版本 */
  version: z.string().optional(),
})

export type HumanApprovalCheckpoint = z.infer<
  typeof HumanApprovalCheckpointSchema
>

// 超时判断（expiresAt 已过且仍为 pending 则视为 expired）
export function isCheckpointExpired(checkpoint: HumanApprovalCheckpoint): boolean {
  return checkpoint.decision === 'pending' && new Date() > new Date(checkpoint.expiresAt);
}
