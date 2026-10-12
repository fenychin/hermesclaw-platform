/**
 * Answer Composition Runtime Contract —— Hermes 回答编排结构化契约
 *
 * 落地 HermesClaw V3 第 1 批「回答 Runtime Contract 与 Hermes Answer Composition 控制层」。
 * 域：Hermes（Answer Composition / Answer Mode / Evidence Adjudication / Quality Evaluation）。
 *
 * 设计原则（AGENTS §3.3 契约层 + 第 1 批规范 C 节）：
 * - 所有跨域契约对象以 zod 单源定义，类型一律 z.infer，禁止手写重复 interface
 * - 模型只生成 AnswerCandidate；answerId/governance/quality/evidence/status 由 Hermes 服务端注入
 * - 禁止模型生成 taskId/workflowRunId/traceId/approvalStatus/receiptCompleteness/verified evidence
 *
 * 任何结构化合同变更都必须提升 ANSWER_COMPOSITION_VERSION 或保持向后兼容。
 */
import { z } from "zod"
import { AutomationLevelSchema, RiskLevelSchema } from "./shared"
import {
  ExecutionProposalStatusSchema,
  ProposalApprovalStatusSchema,
} from "./execution-proposal"

/** 回答组合契约语义版本；字段变更时递增。 */
export const ANSWER_COMPOSITION_VERSION = "1.0.0"

// ─── Intent / Mode / Status 枚举 ────────────────────────────────────────

/**
 * 对话意图分类（Hermes 判定）。
 * - chat / analysis：本批允许结构化文本回答
 * - research / code_review / workspace_analysis / task：本批不执行，返回 blocked
 */
export const ConversationIntentSchema = z.enum([
  "chat",
  "analysis",
  "research",
  "code_review",
  "workspace_analysis",
  "task",
])
export type ConversationIntent = z.infer<typeof ConversationIntentSchema>

/**
 * 回答模式（Hermes 判定，可被 Industry Pack 覆盖）。
 * - brief：1-2 条 summary，2 个主章节，单章节 ≤ 1,500 字符
 * - standard：1-3 条 summary，5 个主章节，单章节 ≤ 4,000 字符
 * - deep：1-5 条 summary，8 个主章节，单章节 ≤ 8,000 字符
 */
export const AnswerModeSchema = z.enum(["brief", "standard", "deep"])
export type AnswerMode = z.infer<typeof AnswerModeSchema>

/**
 * 回答状态机。
 * - streaming：流式输出中
 * - completed：质量通过且 schema 校验通过
 * - partial：降级输出（fallback / 强断言无证据 / 阻断场景）
 * - failed：无法安全生成最小回答
 * - blocked：识别为需外部执行但本批不执行
 * - cancelled：用户取消
 */
export const AnswerStatusSchema = z.enum([
  "streaming",
  "completed",
  "partial",
  "failed",
  "blocked",
  "cancelled",
])
export type AnswerStatus = z.infer<typeof AnswerStatusSchema>

// ─── Evidence ──────────────────────────────────────────────────────────

/**
 * Evidence 种类。
 * - workspace_file / search_source / memory / user_attachment：弱证据（本批可用）
 * - execution_event / action_receipt / workflow_summary：强证据（本批不产生，仅预留引用）
 * - model_inference：模型推断（verification 只能是 inference 或 unverified）
 */
export const EvidenceKindSchema = z.enum([
  "workspace_file",
  "search_source",
  "execution_event",
  "action_receipt",
  "workflow_summary",
  "memory",
  "user_attachment",
  "model_inference",
])
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>

/** Evidence 验证状态。 */
export const EvidenceVerificationSchema = z.enum([
  "verified",
  "partial",
  "unverified",
  "inference",
])
export type EvidenceVerification = z.infer<typeof EvidenceVerificationSchema>

/**
 * 单条 Evidence 引用。
 *
 * 补充约束（由 EvidenceRefSchema.superRefine 强制）：
 * - model_inference 的 verification 只能是 inference 或 unverified
 * - action_receipt 必须携带 receiptId
 * - execution_event 必须携带 eventId
 * - workspace_file 必须携带 uri 或 sourceHash
 */
export const EvidenceRefSchema = z
  .object({
    evidenceId: z.string().min(1),
    kind: EvidenceKindSchema,
    label: z.string().min(1).max(240),
    excerpt: z.string().max(800).optional(),
    uri: z.string().max(2048).optional(),
    taskId: z.string().min(1).optional(),
    workflowRunId: z.string().min(1).optional(),
    eventId: z.string().min(1).optional(),
    receiptId: z.string().min(1).optional(),
    sourceHash: z.string().min(1).optional(),
    verification: EvidenceVerificationSchema,
    createdAt: z.iso.datetime({ offset: true }),
  })
  .superRefine((e, ctx) => {
    if (e.kind === "model_inference") {
      if (e.verification !== "inference" && e.verification !== "unverified") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "model_inference evidence 的 verification 只能是 inference 或 unverified",
          path: ["verification"],
        })
      }
    }
    if (e.kind === "action_receipt" && !e.receiptId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "action_receipt evidence 必须携带 receiptId",
        path: ["receiptId"],
      })
    }
    if (e.kind === "execution_event" && !e.eventId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "execution_event evidence 必须携带 eventId",
        path: ["eventId"],
      })
    }
    if (e.kind === "workspace_file" && !e.uri && !e.sourceHash) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "workspace_file evidence 必须携带 uri 或 sourceHash",
        path: ["uri"],
      })
    }
  })
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>

// ─── Section / Table ───────────────────────────────────────────────────

export const AnswerSectionSchema = z.object({
  sectionId: z.string().min(1),
  heading: z.string().min(1).max(100),
  bodyMarkdown: z.string().min(1).max(12_000),
  importance: z.enum(["primary", "secondary"]),
  collapsible: z.boolean().default(false),
  defaultExpanded: z.boolean().default(true),
  evidenceIds: z.array(z.string().min(1)).default([]),
})
export type AnswerSection = z.infer<typeof AnswerSectionSchema>

export const AnswerTableSchema = z.object({
  tableId: z.string().min(1),
  title: z.string().max(120).optional(),
  columns: z.array(z.string().min(1).max(120)).min(1).max(12),
  rows: z.array(z.array(z.string().max(2_000))).max(100),
  evidenceIds: z.array(z.string().min(1)).default([]),
})
export type AnswerTable = z.infer<typeof AnswerTableSchema>

// ─── Governance ────────────────────────────────────────────────────────

/**
 * 回答治理字段（Hermes 服务端注入，禁止模型生成）。
 * 始终可用，前端可据此渲染人工控制点。
 */
export const AnswerGovernanceSchema = z.object({
  automationLevel: AutomationLevelSchema,
  riskLevel: RiskLevelSchema,
  approvalStatus: z.enum([
    "not_required",
    "pending",
    "approved",
    "rejected",
    "expired",
    "blocked",
  ]),
  eventStreamStatus: z.enum([
    "not_started",
    "streaming",
    "completed",
    "partial",
    "failed",
    "cancelled",
  ]),
  receiptCompleteness: z.enum([
    "not_applicable",
    "complete",
    "partial",
    "missing",
  ]),
  auditTraceId: z.string().min(1),
  taskId: z.string().min(1).optional(),
  workflowRunId: z.string().min(1).optional(),
  approvalCheckpointId: z.string().min(1).optional(),
})
export type AnswerGovernance = z.infer<typeof AnswerGovernanceSchema>

// ─── Quality ───────────────────────────────────────────────────────────

/**
 * 回答质量报告（确定性评估器输出）。
 * - formatValid=false 时不得 completed
 * - fallbackApplied=true 时必须 partial
 */
export const AnswerQualitySchema = z.object({
  structureScore: z.number().min(0).max(1),
  readabilityScore: z.number().min(0).max(1),
  evidenceCoverageScore: z.number().min(0).max(1),
  formatValid: z.boolean(),
  fallbackApplied: z.boolean(),
  issues: z.array(z.string().max(300)).max(50),
})
export type AnswerQuality = z.infer<typeof AnswerQualitySchema>

/**
 * 质量评估中间报告（evaluateAnswerCandidate 返回值）。
 * 用于服务端裁决 status，不直接出现在 AnswerViewModel 中。
 */
export const AnswerQualityReportSchema = AnswerQualitySchema.extend({
  shouldBePartial: z.boolean(),
})
export type AnswerQualityReport = z.infer<typeof AnswerQualityReportSchema>

// ─── Execution Candidate（第 4 批新增）────────────────────────────────

/**
 * 执行候选动作 —— Hermes 在 AnswerViewModel 中显式公开的可执行动作。
 *
 * 仅由 Hermes 服务端注入，禁止模型生成。
 * createExecutionProposal 仅从此字段读取候选动作，禁止从文本猜动作。
 */
export const ExecutionCandidateSchema = z.object({
  /** 候选动作唯一标识 */
  actionId: z.string().min(1),
  /** 动作类型（与 CapabilityRegistration.actionTypes 对应） */
  actionType: z.string().min(1),
  /** 能力标识（映射到 Industry Pack capability entry id） */
  capabilityKey: z.string().min(1),
  /** 能力类型 */
  capabilityType: z.enum(["skill", "connector", "workflow"]),
  /** 用户可读标签 */
  label: z.string().min(1).max(200),
  /** 用户可读描述 */
  description: z.string().min(1).max(2_000),
  /** 脱敏输入摘要（禁止 credential/token/cookie） */
  inputSummary: z.string().min(1).max(4_000),
  /** 是否产生外部副作用 */
  isExternalAction: z.boolean(),
  /** 是否不可逆 */
  isIrreversible: z.boolean(),
  /** 所属 Industry Pack ID */
  industryPackId: z.string().min(1),
  /** 步骤风险等级 */
  riskLevel: RiskLevelSchema,
})
export type ExecutionCandidate = z.infer<typeof ExecutionCandidateSchema>

// ─── Execution Proposal UI Projection（第 4 批-4.3 新增）──────────────

/**
 * 执行提案 UI 投影 —— AnswerViewModel.execution 中的只读投影。
 *
 * 这是 Hermes projection，UI 不得 patch。
 * - explain-only answer 没有 proposal 时不显示执行 CTA。
 * - approval_required / blocked 不得产生"动作回执" evidence。
 * - completed proposal 必须存在真实 ExecutionSummary。
 * - receiptCompleteness 只来自 Hermes 聚合。
 */
export const ExecutionProposalProjectionSchema = z.object({
  proposalId: z.string().min(1),
  title: z.string().min(1).max(200),
  status: ExecutionProposalStatusSchema,
  automationLevel: AutomationLevelSchema,
  riskLevel: RiskLevelSchema,
  approvalStatus: ProposalApprovalStatusSchema,
  requiresHumanApproval: z.boolean(),
  taskId: z.string().min(1).nullable().optional(),
  workflowRunId: z.string().min(1).nullable().optional(),
  executionSummaryId: z.string().min(1).nullable().optional(),
  receiptCompleteness: z.enum([
    "not_applicable",
    "none",
    "partial",
    "complete",
    "pending_confirmation",
  ]),
  updatedAt: z.iso.datetime({ offset: true }),
})
export type ExecutionProposalProjection = z.infer<
  typeof ExecutionProposalProjectionSchema
>

/**
 * AnswerViewModel.execution 投影（第 4 批-4.3 新增）。
 * 可选字段；不存在时表示该回答无执行提案（explain-only）。
 */
export const AnswerExecutionProjectionSchema = z.object({
  proposals: z.array(ExecutionProposalProjectionSchema).max(20).default([]),
})
export type AnswerExecutionProjection = z.infer<
  typeof AnswerExecutionProjectionSchema
>

// ─── AnswerViewModel ───────────────────────────────────────────────────

/**
 * 回答视图模型 —— Hermes 回答通道的最终输出契约。
 *
 * 补充约束（由 AnswerViewModelSchema.superRefine 强制）：
 * - sections/tables 的 evidenceIds 必须全部能在 evidence[] 中找到
 */
export const AnswerViewModelSchema = z
  .object({
    version: z.literal(ANSWER_COMPOSITION_VERSION),
    answerId: z.string().min(1),
    conversationId: z.string().min(1),
    messageId: z.string().min(1),
    title: z.string().max(160).optional(),
    status: AnswerStatusSchema,
    executiveSummary: z.array(z.string().min(1).max(500)).max(5),
    sections: z.array(AnswerSectionSchema).max(20),
    tables: z.array(AnswerTableSchema).max(10).default([]),
    evidence: z.array(EvidenceRefSchema).max(100).default([]),
    unverifiedClaims: z.array(z.string().max(500)).max(30).default([]),
    governance: AnswerGovernanceSchema,
    quality: AnswerQualitySchema,
    /**
     * 执行候选动作列表（第 4 批新增）。
     * 仅由 Hermes 服务端注入，禁止模型生成。
     * 为空或不存在时表示该回答不产生可执行动作。
     */
    executionCandidates: z.array(ExecutionCandidateSchema).max(20).default([]),
    /**
     * 执行提案 UI 投影（第 4 批-4.3 新增）。
     * 可选字段；不存在时表示该回答无执行提案（explain-only）。
     * 仅由 Hermes 服务端注入，禁止模型生成，UI 不得 patch。
     */
    execution: AnswerExecutionProjectionSchema.optional(),
    createdAt: z.iso.datetime({ offset: true }),
    completedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((vm, ctx) => {
    const known = new Set(vm.evidence.map((e) => e.evidenceId))
    for (const s of vm.sections) {
      for (const id of s.evidenceIds) {
        if (!known.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `section ${s.sectionId} 引用了不存在的 evidenceId: ${id}`,
            path: ["sections"],
          })
        }
      }
    }
    for (const t of vm.tables) {
      for (const id of t.evidenceIds) {
        if (!known.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `table ${t.tableId} 引用了不存在的 evidenceId: ${id}`,
            path: ["tables"],
          })
        }
      }
    }
  })
export type AnswerViewModel = z.infer<typeof AnswerViewModelSchema>

// ─── LLM Candidate Schema（模型唯一允许生成的结构） ─────────────────────

/**
 * 模型候选内容 schema —— 模型只能生成此结构。
 *
 * Hermes 服务端负责生成：answerId/conversationId/messageId/sectionId/tableId/
 * governance/quality/evidence/status/createdAt/completedAt。
 *
 * 禁止模型生成：taskId/workflowRunId/traceId/approvalStatus/receiptCompleteness/
 * verified evidence/ActionReceipt/ExecutionEvent/riskLevel/automationLevel。
 */
export const AnswerCandidateSchema = z.object({
  title: z.string().max(160).optional(),
  executiveSummary: z.array(z.string().min(1).max(500)).min(1).max(5),
  sections: z
    .array(
      z.object({
        heading: z.string().min(1).max(100),
        bodyMarkdown: z.string().min(1).max(12_000),
        importance: z.enum(["primary", "secondary"]),
      }),
    )
    .min(1)
    .max(8),
  tables: z
    .array(
      z.object({
        title: z.string().max(120).optional(),
        columns: z.array(z.string().min(1).max(120)).min(1).max(12),
        rows: z.array(z.array(z.string().max(2_000))).max(100),
      }),
    )
    .max(10)
    .default([]),
  unverifiedClaims: z.array(z.string().max(500)).max(30).default([]),
})
export type AnswerCandidate = z.infer<typeof AnswerCandidateSchema>

// ─── AnswerTemplateResolver 接口（Industry Pack 预留） ──────────────────

/**
 * 行业包回答模板解析器接口。
 *
 * Hermes 不硬编码行业文案；Industry Pack 可实现此接口，
 * 根据 industryId/intent/answerMode 返回行业特定模板。
 * 本批仅提供 NoOp 默认实现（返回 null）。
 */
export interface AnswerTemplateResolver {
  resolve(input: {
    industryId?: string
    intent: ConversationIntent
    answerMode: AnswerMode
  }): Promise<AnswerTemplate | null>
}

/** 行业回答模板（预留，本批未使用具体字段）。 */
export interface AnswerTemplate {
  templateId: string
  industryId?: string
  intent: ConversationIntent
  answerMode: AnswerMode
  /** 模板提示词片段（注入到 LLM 候选调用中）。 */
  promptFragment?: string
  /** 推荐章节数上限。 */
  maxSections?: number
  /** 推荐单章节最大字符数。 */
  maxSectionChars?: number
}
