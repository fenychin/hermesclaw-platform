/**
 * ExecutionProposal Contract —— Hermes 执行提案契约
 *
 * 落地 HermesClaw V3 第 4 批「ExecutionProposal Contract + Hermes Proposal/Dispatch」。
 * 域：Hermes Runtime Contract（执行提案 / 审批门控 / Dispatch）。
 *
 * 设计原则：
 * - Hermes 是 ExecutionProposal、TaskEnvelope、WorkflowRun 的唯一来源
 * - OpenClaw 是唯一执行层；本契约只定义 Hermes dispatch 接口，不直接调用 connector
 * - Industry Pack 只提供 capability/workflow/connector mapping、风险配置与输入输出 schema
 * - 禁止从 Answer Markdown、URL、按钮文案或模型自由文本推断执行动作
 * - 禁止将审批通过显示或视为执行成功
 * - 所有执行必须绑定 taskId、workflowRunId、proposalId、traceId、idempotencyKey
 *
 * 任何结构化合同变更都必须提升 EXECUTION_PROPOSAL_VERSION 或保持向后兼容。
 */
import { z } from "zod"
import {
  AutomationLevelSchema,
  RiskLevelSchema,
  IdSchema,
  VersionSchema,
  TimestampSchema,
} from "./shared"

/** 执行提案契约语义版本；字段变更时递增。 */
export const EXECUTION_PROPOSAL_VERSION = "1.0.0"

// ─── 状态枚举 ──────────────────────────────────────────────────────────

/**
 * ExecutionProposal 状态机。
 *
 * 状态流转规则：
 * - draft → blocked | approval_required | approved
 * - blocked → (不可 dispatch，需修改后重新提交)
 * - approval_required → approved | rejected(expired 后 blocked)
 * - approved → queued → dispatching → running
 * - running → partial | completed | failed | cancelled | rollback_required
 * - rollback_required → rolled_back
 * - status_pending_confirmation → approved | blocked
 *
 * 强制约束：
 * - completed 只能由后续真实 ExecutionSummary 裁决；本批不得提前写 completed
 * - dispatch 前 taskId、workflowRunId 必须为 null
 * - blocked 必须有 blockedReason
 * - rollback_required 必须有 rollbackReason
 */
export const ExecutionProposalStatusSchema = z.enum([
  "draft",
  "blocked",
  "approval_required",
  "approved",
  "queued",
  "dispatching",
  "running",
  "partial",
  "completed",
  "failed",
  "cancelled",
  "rollback_required",
  "rolled_back",
  "status_pending_confirmation",
])
export type ExecutionProposalStatus = z.infer<
  typeof ExecutionProposalStatusSchema
>

/**
 * 审批状态（与 AnswerGovernance.approvalStatus 对齐，但增加 not_required 默认值）。
 */
export const ProposalApprovalStatusSchema = z.enum([
  "not_required",
  "pending",
  "approved",
  "rejected",
  "expired",
  "blocked",
])
export type ProposalApprovalStatus = z.infer<
  typeof ProposalApprovalStatusSchema
>

// ─── Capability Type ──────────────────────────────────────────────────

/**
 * 能力类型（与 Industry Pack capability type 对齐）。
 * - skill：技能执行
 * - connector：连接器调用（外部副作用）
 * - workflow：工作流编排
 */
export const ProposalCapabilityTypeSchema = z.enum(["skill", "connector", "workflow"])
export type ProposalCapabilityType = z.infer<typeof ProposalCapabilityTypeSchema>

// ─── 补偿策略 ──────────────────────────────────────────────────────────

/**
 * 步骤补偿策略（用于回滚规划）。
 * - none：无需补偿（只读操作）
 * - manual：需人工补偿
 * - automatic：可自动补偿（通过反向操作）
 * - not_applicable：不适用（不可逆操作，须审批阻断）
 */
export const CompensationStrategySchema = z.enum([
  "none",
  "manual",
  "automatic",
  "not_applicable",
])
export type CompensationStrategy = z.infer<typeof CompensationStrategySchema>

// ─── ExecutionProposalStep ─────────────────────────────────────────────

/**
 * 执行提案步骤 —— 单个执行动作的描述。
 *
 * 强制约束：
 * - inputSummary 禁止 credential、token、cookie、原始私密正文
 * - 不可逆步骤（isIrreversible=true）必须 requiresHumanApproval=true
 * - 不允许模型自由填写 connectorId、目标 URL、recipient
 */
export const ExecutionProposalStepSchema = z
  .object({
    stepId: IdSchema,
    /** 能力标识（映射到 Industry Pack capability entry id） */
    capabilityKey: IdSchema,
    capabilityType: ProposalCapabilityTypeSchema,
    label: z.string().min(1).max(200),
    description: z.string().min(1).max(2_000),
    /**
     * 脱敏输入摘要（禁止 credential/token/cookie/原始私密正文）。
     * 仅用于展示和审计，不作为执行输入。
     */
    inputSummary: z.string().min(1).max(4_000),
    /** 期望产生的证据种类（用于后续 ExecutionSummary 裁决） */
    expectedEvidenceKinds: z.array(z.string().min(1)).min(1).max(10),
    /** 是否产生外部副作用（如发邮件、调用外部 API） */
    isExternalAction: z.boolean(),
    /** 是否不可逆（不可逆步骤必须 requiresHumanApproval=true） */
    isIrreversible: z.boolean(),
    /** 补偿策略（回滚规划） */
    compensationStrategy: CompensationStrategySchema,
    /** 所属 Industry Pack ID */
    industryPackId: IdSchema,
    /** 步骤风险等级（proposal 风险取所有步骤最高） */
    riskLevel: RiskLevelSchema,
  })
  .superRefine((step, ctx) => {
    // 不可逆步骤必须 requiresHumanApproval
    // (requiresHumanApproval 在 proposal 层级判定，但步骤级别的不可逆性必须标记)
    if (step.isIrreversible && step.compensationStrategy === "none") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "不可逆步骤的补偿策略不能为 none（应至少为 manual 或 not_applicable）",
        path: ["compensationStrategy"],
      })
    }
    // inputSummary 禁止包含敏感关键词（基础防护，深层脱敏在服务端）
    const sensitivePatterns = [
      /credential/i,
      /password\s*[:=]/i,
      /token\s*[:=]/i,
      /cookie\s*[:=]/i,
      /api[_-]?key\s*[:=]/i,
      /secret\s*[:=]/i,
    ]
    for (const pattern of sensitivePatterns) {
      if (pattern.test(step.inputSummary)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `inputSummary 疑似包含敏感信息（匹配 ${pattern}），禁止携带 credential/token/cookie/原始私密正文`,
          path: ["inputSummary"],
        })
      }
    }
  })
export type ExecutionProposalStep = z.infer<typeof ExecutionProposalStepSchema>

// ─── ExecutionProposal ─────────────────────────────────────────────────

/**
 * 执行提案 —— Hermes 控制面的核心契约。
 *
 * 由 createExecutionProposal 创建，经过审批门控后由 dispatchExecutionProposal 调度。
 *
 * 强制约束（由 superRefine 校验）：
 * - dispatch 前（status != queued/dispatching/running/partial/completed）taskId、workflowRunId 必须为 null
 * - blocked 必须有 blockedReason
 * - rollback_required 必须有 rollbackReason
 * - completed 状态的 completedAt 必须存在（但本批不写 completed）
 */
export const ExecutionProposalSchema = z
  .object({
    /** 契约版本 */
    version: z.literal(EXECUTION_PROPOSAL_VERSION),
    /** 提案全局唯一 ID */
    proposalId: IdSchema,
    /** 关联的回答 ID */
    answerId: IdSchema,
    /** 关联的对话 ID */
    conversationId: IdSchema,
    /** 工作区 ID */
    workspaceId: IdSchema,
    /** 发起人 ID */
    requestedBy: IdSchema,
    /** 提案标题 */
    title: z.string().min(1).max(200),
    /** 用户意图摘要 */
    userIntentSummary: z.string().min(1).max(1_000),
    /** 提案理由（Hermes 生成，解释为什么选择这些步骤） */
    rationale: z.string().min(1).max(4_000),
    /** 提案状态 */
    status: ExecutionProposalStatusSchema,
    /** 自动化等级 */
    automationLevel: AutomationLevelSchema,
    /** 风险等级（取所有步骤最高风险） */
    riskLevel: RiskLevelSchema,
    /** 是否需要人工审批 */
    requiresHumanApproval: z.boolean(),
    /** 审批状态 */
    approvalStatus: ProposalApprovalStatusSchema,
    /** 审批检查点 ID（approval_required 时存在） */
    approvalCheckpointId: z.string().min(1).nullable(),
    /** 执行步骤 */
    steps: z.array(ExecutionProposalStepSchema).min(1).max(20),
    /** 关联的任务 ID（dispatch 前为 null） */
    taskId: z.string().min(1).nullable(),
    /** 关联的工作流运行 ID（dispatch 前为 null） */
    workflowRunId: z.string().min(1).nullable(),
    /** 关联的工作流定义 ID */
    workflowId: z.string().min(1).nullable(),
    /** 关联的执行摘要 ID（由后续 ExecutionSummary 裁决后填充） */
    executionSummaryId: z.string().min(1).nullable(),
    /** 审计追踪 ID */
    auditTraceId: IdSchema,
    /** 幂等键 */
    idempotencyKey: IdSchema,
    /** 策略快照版本 */
    policySnapshotVersion: VersionSchema,
    /** 阻断原因（status=blocked 时必须存在） */
    blockedReason: z.string().nullable(),
    /** 失败原因（status=failed 时必须存在） */
    failureReason: z.string().nullable(),
    /** 回滚原因（status=rollback_required 时必须存在） */
    rollbackReason: z.string().nullable(),
    /** 创建时间 */
    createdAt: TimestampSchema,
    /** 更新时间 */
    updatedAt: TimestampSchema,
    /** 调度时间（dispatch 后填充） */
    dispatchedAt: z.string().datetime({ offset: true }).nullable(),
    /** 完成时间（由 ExecutionSummary 裁决后填充，本批不写） */
    completedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .superRefine((proposal, ctx) => {
    // dispatch 前 taskId、workflowRunId 必须为 null
    const preDispatchStatuses: ExecutionProposalStatus[] = [
      "draft",
      "blocked",
      "approval_required",
      "approved",
      "status_pending_confirmation",
    ]
    if (preDispatchStatuses.includes(proposal.status)) {
      if (proposal.taskId !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `dispatch 前状态 ${proposal.status} 的 taskId 必须为 null`,
          path: ["taskId"],
        })
      }
      if (proposal.workflowRunId !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `dispatch 前状态 ${proposal.status} 的 workflowRunId 必须为 null`,
          path: ["workflowRunId"],
        })
      }
    }

    // blocked 必须有 blockedReason
    if (proposal.status === "blocked" && !proposal.blockedReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "blocked 状态必须有 blockedReason",
        path: ["blockedReason"],
      })
    }

    // rollback_required 必须有 rollbackReason
    if (
      proposal.status === "rollback_required" &&
      !proposal.rollbackReason
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "rollback_required 状态必须有 rollbackReason",
        path: ["rollbackReason"],
      })
    }

    // failed 必须有 failureReason
    if (proposal.status === "failed" && !proposal.failureReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "failed 状态必须有 failureReason",
        path: ["failureReason"],
      })
    }

    // 不可逆步骤必须 requiresHumanApproval=true
    if (proposal.requiresHumanApproval === false) {
      for (const step of proposal.steps) {
        if (step.isIrreversible) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `步骤 ${step.stepId} 不可逆，proposal 必须要求人工审批`,
            path: ["requiresHumanApproval"],
          })
        }
      }
    }

    // completed 必须有 completedAt（本批不写 completed，但校验规则保留）
    if (proposal.status === "completed" && !proposal.completedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "completed 状态必须有 completedAt",
        path: ["completedAt"],
      })
    }
  })
export type ExecutionProposal = z.infer<typeof ExecutionProposalSchema>

// ─── API Request Schemas ──────────────────────────────────────────────

/**
 * 创建执行提案请求。
 *
 * selectedActionIds 必须与 AnswerViewModel.executionCandidates 中的 actionId 匹配。
 * 禁止从文本猜动作。
 */
export const ExecutionProposalCreateRequestSchema = z.object({
  answerId: IdSchema,
  conversationId: IdSchema,
  intent: z.object({
    userIntentSummary: z.string().min(1).max(1_000),
    selectedActionIds: z.array(IdSchema).min(1).max(20),
  }),
  clientRequestId: IdSchema,
})
export type ExecutionProposalCreateRequest = z.infer<
  typeof ExecutionProposalCreateRequestSchema
>

/**
 * 调度执行提案请求。
 *
 * 不接受 connectorId、URL、recipient、raw connector payload 覆盖。
 */
export const ExecutionProposalDispatchRequestSchema = z.object({
  clientRequestId: IdSchema,
  /** L3 二次确认令牌（可选） */
  confirmationToken: z.string().min(1).max(500).optional(),
}).strict()
export type ExecutionProposalDispatchRequest = z.infer<
  typeof ExecutionProposalDispatchRequestSchema
>

// ─── Dispatch Result ──────────────────────────────────────────────────

/**
 * Dispatch 结果。
 * - accepted=true 表示已创建 TaskEnvelope + WorkflowRun
 * - accepted=false 表示被拒绝（proposal 转为 failed）
 */
export const ExecutionProposalDispatchResultSchema = z.object({
  proposalId: IdSchema,
  taskId: z.string().min(1).nullable(),
  workflowRunId: z.string().min(1).nullable(),
  status: ExecutionProposalStatusSchema,
  accepted: z.boolean(),
  /** rejected 时的原因 */
  rejectionReason: z.string().nullable(),
})
export type ExecutionProposalDispatchResult = z.infer<
  typeof ExecutionProposalDispatchResultSchema
>

// ─── Internal Callback 请求 Schema（第 4 批-4.2）──────────────────────

/**
 * OpenClaw → Hermes internal callback：ExecutionEvent 接收请求。
 *
 * ExecutionEventSchema 本身不含 workspaceId / proposalId，
 * 通过本包装 schema 携带关联信息供 Hermes 校验。
 */
export const IngestExecutionEventRequestSchema = z.object({
  event: z.any(), // ExecutionEventSchema（延迟引用避免循环依赖）
  workspaceId: IdSchema,
  proposalId: IdSchema,
})
export type IngestExecutionEventRequest = z.infer<
  typeof IngestExecutionEventRequestSchema
>

/**
 * OpenClaw → Hermes internal callback：ActionReceipt 接收请求。
 */
export const IngestActionReceiptRequestSchema = z.object({
  receipt: z.any(), // ActionReceiptSchema（延迟引用避免循环依赖）
  workspaceId: IdSchema,
  proposalId: IdSchema,
})
export type IngestActionReceiptRequest = z.infer<
  typeof IngestActionReceiptRequestSchema
>
