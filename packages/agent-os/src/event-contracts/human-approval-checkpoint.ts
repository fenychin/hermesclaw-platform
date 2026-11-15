import { z } from "zod"
import {
  AutomationLevelSchema,
  RiskLevelSchema,
} from "./shared"

/** HumanApprovalCheckpoint 独立契约版本。 */
export const HUMAN_APPROVAL_CHECKPOINT_VERSION = "1.0.0"

// M4 波扩展：新增 'changes_requested'（退回修订，终态；发布审核场景由审批人发起）
export const ApprovalDecisionSchema = z.enum(['pending', 'approved', 'rejected', 'changes_requested', 'expired', 'auto-approved'])
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>

/**
 * M4：发布前检查清单单项（随审批点快照落库，评审人据此核验）。
 * status 语义：pending=未核验 / passed=已通过 / failed=不通过 / skipped=不适用
 */
export const ApprovalChecklistItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  status: z.enum(['pending', 'passed', 'failed', 'skipped']),
  detail: z.string().optional(),
})
export type ApprovalChecklistItem = z.infer<typeof ApprovalChecklistItemSchema>

/** 审批检查点状态（保持向后兼容）。 */
export const ApprovalStatusSchema = ApprovalDecisionSchema
export type ApprovalStatus = ApprovalDecision

/**
 * ApprovalTriggerReason —— HumanApprovalCheckpoint.triggerReason 字段唯一真相源
 *
 * AGENTS.md §3.5 强契约：triggerReason 必须引用本常量，禁止自由字符串/模板字符串拼接。
 *
 * 使用方式：
 *   import { ApprovalTriggerReason } from "./"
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
  /** 内容工厂创意草案人工裁决（M2-B：保留/驳回，必须人类执行） */
  BRIEF_DECISION_REVIEW: 'brief.decision.review',
  // M4 波扩展（2026-09-17）
  /** 内容工厂发布审核（M4：approved 放行 / changes_requested 退回修订 / rejected 撤销；riskLevel=high 强制自审隔离） */
  PUBLISH_REVIEW: 'publish.review',
  // 空间项目职责重划批次扩展（2026-10-29，Workspace 负责人批准）
  /** 项目负责人（群主）转移审批（W2d：公司管理员审批通过后执行角色互换） */
  PROJECT_OWNER_TRANSFER: 'project.owner.transfer',
  // 配置医生 PR-3（2026-11-11，Workspace 负责人批准，部署形态 B）
  /** 配置医生受控修复（单点审批 + 风险确认，见 AGENTS.md §6.5.1） */
  CONFIG_DOCTOR_REPAIR: 'config.doctor.repair',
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
  ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
  ApprovalTriggerReason.PUBLISH_REVIEW,
  ApprovalTriggerReason.PROJECT_OWNER_TRANSFER,
  ApprovalTriggerReason.CONFIG_DOCTOR_REPAIR,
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
  // ─── M4 波扩展（全 optional，向后兼容；旧数据为空时走 AuditLog 反查回退）───
  /** 审批发起人（发布审核自审隔离依据；旧数据可空） */
  requestedBy: z.string().optional(),
  /** 审批意见（approve/reject/changes_requested 附言，落库为 reviewComment 列） */
  reviewComment: z.string().optional(),
  /** 发布前检查清单快照（[{ key, label, status, detail? }]） */
  checklist: z.array(ApprovalChecklistItemSchema).optional(),
  /** 业务实体类型（brief / script / storyboard / master / publish） */
  entityType: z.string().optional(),
  /** 业务实体 ID（与 entityType 成对，支持按实体检索审批点） */
  entityId: z.string().optional(),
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
