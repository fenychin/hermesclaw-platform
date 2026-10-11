import { z } from "zod"
import {
  AutomationLevelSchema,
  IdSchema,
  RiskLevelSchema,
  VersionSchema,
} from "./shared"

/** HarnessProposal 独立契约版本。 */
export const HARNESS_PROPOSAL_VERSION = "1.0.0"

/** 提案状态（AGENTS.md §3.3：pending → approved/rejected/rolled-back）。 */
export const ProposalStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "rolled-back",
  "draft",
  "canary",
  "active",
  "deprecated",
])
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>

/**
 * Harness 目标组件（AGENTS.md §4.1-§4.6 六大核心组件）。
 * 追加 "harness_config"：整段 Harness 配置变更提案（harness-config-propose 创建），
 * 与 harness-proposal-service.validTargetComponents 白名单保持一致。
 */
export const TargetComponentSchema = z.enum([
  "任务边界",
  "上下文供给",
  "工具接入",
  "反馈闭环",
  "安全护栏",
  "进化调度器",
  "harness_config",
  // 连接器绑定提案（connector-binding-proposal-service 创建；历史值「连接器策略」保留兼容）
  "connector_policy",
  "连接器策略",
])
export type TargetComponent = z.infer<typeof TargetComponentSchema>

/**
 * HarnessProposal —— Harness 升级提案（Hermes 自演化引擎核心产物的契约表示）。
 *
 * Hermes 是 HarnessProposal 的 Source of Truth（AGENTS.md §3.1）。
 * 提案由 Harness 评估引擎自动生成或人工触发，经审批流程后可执行/拒绝/回滚。
 *
 * 字段对齐 Prisma HarnessProposal 模型（单源），与 types/harness.ts 的 UI 兼容层
 * 通过 re-export 消费，禁止手写重复 interface。
 */
/**
 * ProposalTriggerReason —— HarnessProposal.triggerReason 字段唯一真相源
 *
 * AGENTS.md §3.5 ApprovalTriggerReason 枚举强契约对称约束：
 * HarnessProposal.triggerReason 必须引用本枚举常量，禁止自由字符串/模板字符串拼接。
 *
 * 使用方式：
 *   import { ProposalTriggerReason } from "./"
 *   await prisma.harnessProposal.create({ data: { triggerReason: ProposalTriggerReason.CRON_EVALUATION, ... } })
 *
 * 注：HarnessProposalSchema.triggerReason 保持 z.string() 以兼容历史数据，
 * 但代码层面禁止字面量，由 AGENTS.md §3.5 契约约束 + CR review 兜底。
 */
export const ProposalTriggerReason = {
  /** 定时评估生成（cron tick 触发评估引擎，triggeredBy="cron.evaluation"） */
  CRON_EVALUATION: "cron.evaluation",
  /** 评估引擎基于信号生成（triggeredBy="auto"） */
  EVAL_ENGINE_SIGNAL: "eval.engine.signal",
  /** 研究编排器评估生成（triggeredBy="research.evaluator"） */
  RESEARCH_EVALUATOR: "research.evaluator",
  /** 人工提交（预留，triggeredBy="manual"） */
  MANUAL_SUBMIT: "manual.submit",
  /** API 显式创建（预留，外部系统集成） */
  API_EXPLICIT: "api.explicit",
  // P2-5 波扩展（2026-07-25 v3.44.07-dev）
  /** 用户手动调整技能绑定（triggeredBy="manual"） */
  SKILL_BINDING_MANUAL: "skill.binding.manual",
  /** 用户手动调整连接器绑定（triggeredBy="manual"） */
  CONNECTOR_BINDING_MANUAL: "connector.binding.manual",
  /** 评估窗口指标触发自适应优化规则（triggeredBy="auto"） */
  EVAL_WINDOW_ADAPTIVE: "eval.window.adaptive",
} as const

export type ProposalTriggerReason = (typeof ProposalTriggerReason)[keyof typeof ProposalTriggerReason]

/** Zod 校验 schema（用于显式校验场景，HarnessProposalSchema 不强制使用以兼容历史数据） */
export const ProposalTriggerReasonSchema = z.enum([
  ProposalTriggerReason.CRON_EVALUATION,
  ProposalTriggerReason.EVAL_ENGINE_SIGNAL,
  ProposalTriggerReason.RESEARCH_EVALUATOR,
  ProposalTriggerReason.MANUAL_SUBMIT,
  ProposalTriggerReason.API_EXPLICIT,
  ProposalTriggerReason.SKILL_BINDING_MANUAL,
  ProposalTriggerReason.CONNECTOR_BINDING_MANUAL,
  ProposalTriggerReason.EVAL_WINDOW_ADAPTIVE,
])

export const HarnessProposalSchema = z.object({
  /** 提案唯一 ID (UUID/cuid) */
  id: IdSchema,
  /** 租户 / 工作区 ID（RBAC 隔离，§4.11；必填，缺失即拒，禁止静默归属共享 workspace） */
  workspaceId: IdSchema,
  /** 人类可读提案编号（HEP-{timestamp}） */
  proposalId: IdSchema,
  /**
   * 触发方式（与 Prisma schema 注释一致，P2-5 波扩展）
   * - auto：评估引擎自动生成
   * - manual：人工触发
   * - cron.evaluation：cron tick 触发评估引擎
   * - research.evaluator：研究编排器评估生成
   * - system：系统自动（审计降级路径）
   */
  triggeredBy: z.enum(["auto", "manual", "cron.evaluation", "research.evaluator", "system"]),
  /** 触发原因（必须引用 ProposalTriggerReason 枚举常量，禁止自由字符串） */
  triggerReason: z.string().default(""),
  /** 问题描述（中文） */
  problemStatement: z.string().min(1),
  /** 支撑证据 */
  evidence: z.array(z.string()).default([]),
  /** 升级提案详细变更内容 */
  proposedChange: z.object({
    targetComponent: TargetComponentSchema,
    description: z.string(),
    riskLevel: RiskLevelSchema,
    automationLevel: AutomationLevelSchema,
  }),
  /** 关联的具体 Skill ID（L3 审批门禁据此匹配；非 skill 类提案为 null/缺省） */
  targetSkillId: z.string().nullable().optional(),
  /** 是否需要人工审批（§3.1） */
  requiresHumanApproval: z.boolean().default(true),
  /** 预期影响描述（中文） */
  estimatedImpact: z.string(),
  /** 关联/受影响的 Agent */
  affectedAgents: z.array(z.string()).default([]),
  /** 回滚方案说明 */
  rollbackPlan: z.string().default(""),
  /** 提案状态 */
  status: ProposalStatusSchema,
  /** 审批人 */
  reviewedBy: z.string().nullable().optional(),
  /** 审批时间 */
  reviewedAt: z.union([z.string(), z.date()]).nullable().optional(),
  /** 回滚前快照（JSON） */
  previousSnapshot: z.unknown().nullable().optional(),
  /** 创建时间 */
  createdAt: z.union([z.string(), z.date()]),
  /** 更新时间 */
  updatedAt: z.union([z.string(), z.date()]),
  /** 契约版本 */
  version: VersionSchema.default(HARNESS_PROPOSAL_VERSION),
})

export type HarnessProposal = z.infer<typeof HarnessProposalSchema>

// ==============================
// Harness 评估 / 提案 API 输入校验 Schema（契约层）
// ==============================

export const HarnessEvaluateSchema = z.object({
  triggeredBy: z.enum(["auto", "manual"]).optional().default("manual"),
});

export const HarnessProposalCreateSchema = z.object({
  proposalId: z.string().max(50).optional(),
  triggeredBy: z.enum(["auto", "manual"]).optional().default("auto"),
  problemStatement: z.string().min(1).max(2000),
  evidence: z.array(z.unknown()).optional().default([]),
  targetComponent: z.string().min(1).max(100),
  proposedChange: z.string().min(1).max(2000),
  riskLevel: z.enum(["low", "medium", "high"]).optional().default("low"),
  automationLevel: z.enum(["L1", "L2", "L3", "L4"]).optional(),
  status: z.enum(["pending", "approved", "rejected", "implemented"]).optional().default("pending"),
  estimatedImpact: z.string().max(500).optional().default(""),
  reviewedBy: z.string().max(50).nullable().optional().default(null),
  reviewedAt: z.string().nullable().optional().default(null),
});

export const HarnessProposalUpdateSchema = z.object({
  action: z.enum(["approve", "reject"]).optional(),
  reviewedBy: z.string().max(50).optional().default("system"),
  confirm: z.boolean().optional(),
  status: z.string().max(20).optional(),
  reviewedAt: z.string().optional(),
});

export const HarnessSpecGenerateSchema = z.object({
  businessIntent: z.string().min(1).max(1000),
  industry: z.string().min(1).max(100),
  agentRole: z.string().min(1).max(100),
});

