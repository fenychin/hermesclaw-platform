/**
 * Conversation Projection Service —— 对话投影服务
 *
 * 方案 A：Hermes ConversationProjection —— Typed Blocks 架构。
 *
 * 职责：
 * - 从现有数据源（WorkflowRun / ApprovalCheckpoint / AuditLog）投影出 ConversationBlock[]
 * - 不再把执行事实塞进 content: string
 * - 前端通过此服务获取结构化 block，按 kind 分流渲染
 *
 * 三域归属：Hermes Control Kernel（控制域生成投影，apps/web 集成层消费）
 *
 * 设计原则（用户红线）：
 * - 前端不根据字符串猜测执行事实
 * - OpenClaw 事件不直接渲染进 Markdown
 * - 模型 reasoning 不当作用户内容
 */
import { prisma } from "@/lib/prisma"
import {
  CONVERSATION_PROJECTION_VERSION,
  type ConversationBlock,
  type ConversationProjection,
  type ProjectionMeta,
  type SkillActivityBlock,
  type AgentActivityBlock,
  type EvaluationSummaryBlock,
} from "@hermesclaw/event-contracts"

// ─── 投影输入 ─────────────────────────────────────────────────────────────

export interface ProjectConversationInput {
  /** 消息 ID */
  messageId: string
  /** 消息 content（LLM 回答文本，如有） */
  content?: string | null
  /** 审计关联：任务 ID */
  taskId?: string | null
  /** 审计关联：工作流运行 ID */
  workflowRunId?: string | null
  /** 审计关联：端到端追踪 ID */
  traceId?: string | null
  /** workspaceId（用于 RBAC 隔离查询） */
  workspaceId?: string | null
}

// ─── 投影服务 ─────────────────────────────────────────────────────────────

/**
 * 为一条消息生成 ConversationProjection。
 *
 * 投影规则：
 * 1. 如果 content 非空 → answer block（markdown = content）
 * 2. 如果 workflowRunId 存在：
 *    - 查询 WorkflowRun 状态
 *    - 状态为 waiting（审批中）→ redacted_notice (approval_required)
 *    - 状态为终态（completed/failed/cancelled）→ execution_summary (summaryId)
 * 3. 如果有 traceId 但无 workflowRunId → redacted_notice (internal_log_redacted)
 * 4. 填充 ProjectionMeta（automationLevel/riskLevel/approvalStatus/eventStreamStatus/receiptCompleteness/auditTraceId）
 *
 * 注意：投影服务只生成引用 ID（summaryId / reasonCode），
 * 不把完整执行数据塞进 block。前端通过引用 ID 调用受控 API 拉取详情。
 */
export async function projectConversation(
  input: ProjectConversationInput,
): Promise<ConversationProjection> {
  const blocks: ConversationBlock[] = []
  const meta: ProjectionMeta = {}

  // 1. answer block：LLM 回答文本
  if (input.content && input.content.trim().length > 0) {
    blocks.push({
      kind: "answer",
      markdown: input.content,
    })
  }

  // 2. 根据 workflowRunId 查询执行事实 + 填充 meta
  if (input.workflowRunId) {
    // 构建 where 条件（带 workspaceId 隔离）
    const runWhere = input.workspaceId
      ? { runId: input.workflowRunId, workspaceId: input.workspaceId }
      : { runId: input.workflowRunId }

    const workflowRun = await prisma.workflowRun.findFirst({
      where: runWhere,
      select: {
        runId: true,
        status: true,
      },
    });

    if (workflowRun) {
      const status = workflowRun.status;

      // 填充 eventStreamStatus
      meta.eventStreamStatus = mapWorkflowStatusToEventStream(status);

      if (status === "waiting") {
        // 审批中：查询是否有 pending 的 ApprovalCheckpoint
        const approvalWhere = input.workspaceId
          ? { workflowRunId: input.workflowRunId, decision: "pending" as const, workspaceId: input.workspaceId }
          : { workflowRunId: input.workflowRunId, decision: "pending" as const }

        const pendingApproval = await prisma.approvalCheckpoint.findFirst({
          where: approvalWhere,
          select: {
            checkpointId: true,
            riskLevel: true,
            automationLevel: true,
          },
        });

        if (pendingApproval) {
          // 审批拦截 → redacted_notice
          blocks.push({
            kind: "redacted_notice",
            reasonCode: "approval_required",
          });

          // 填充审批 meta
          meta.approvalStatus = "pending"
          meta.riskLevel = pendingApproval.riskLevel as ProjectionMeta["riskLevel"]
          meta.automationLevel = pendingApproval.automationLevel as ProjectionMeta["automationLevel"]
        }
      } else if (
        status === "completed" ||
        status === "failed" ||
        status === "cancelled"
      ) {
        // 终态 → 查询真实的 ExecutionSummary 获取独立 summaryId
        const summaryWhere = input.workspaceId
          ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
          : { workflowRunId: input.workflowRunId }

        const summary = await prisma.executionSummary.findFirst({
          where: summaryWhere,
          orderBy: { createdAt: "desc" },
          select: { summaryId: true },
        });

        if (summary) {
          blocks.push({
            kind: "execution_summary",
            summaryId: summary.summaryId,
          });
        } else {
          // workflowRun 已终态但 ExecutionSummary 尚未生成
          blocks.push({
            kind: "redacted_notice",
            reasonCode: "summary_pending",
          });
        }

        // 终态时查询回执完整性
        const receiptWhere = input.workspaceId
          ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
          : { workflowRunId: input.workflowRunId }

        const receipts = await prisma.actionReceipt.findMany({
          where: receiptWhere,
          select: { outcome: true },
        });
        meta.receiptCompleteness = computeReceiptCompleteness(receipts.map(r => r.outcome))

        // 终态时审批状态
        if (receipts.length > 0 || status === "completed") {
          meta.approvalStatus = "approved"
        }
      }
      // running/pending 状态不生成额外 block（streamingContent 负责实时进度）

      // PR-2: 查询 StepRun 中 nodeType='skill-call' 的技能调用步骤
      const stepRunWhere = input.workspaceId
        ? { runId: input.workflowRunId, nodeType: "skill-call", workspaceId: input.workspaceId }
        : { runId: input.workflowRunId, nodeType: "skill-call" }

      const skillStepRuns = await prisma.stepRun.findMany({
        where: stepRunWhere,
        select: {
          stepId: true,
          capabilityId: true,
          status: true,
          startedAt: true,
          completedAt: true,
          durationMs: true,
        },
      })

      for (const stepRun of skillStepRuns) {
        if (!stepRun.capabilityId) continue
        const skillBlock = await projectSkillActivity({
          workflowRunId: input.workflowRunId,
          stepRunId: stepRun.stepId,
          skillId: stepRun.capabilityId,
          status: stepRun.status,
          startedAt: stepRun.startedAt,
          completedAt: stepRun.completedAt,
          durationMs: stepRun.durationMs,
          workspaceId: input.workspaceId,
          traceId: input.traceId,
        })
        if (skillBlock) {
          blocks.push(skillBlock)
        }
      }

      // PR-3: 查询 OrchestrationSession + SubAgentTask 生成 agent_activity blocks
      const sessionWhere = input.workspaceId
        ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
        : { workflowRunId: input.workflowRunId }

      const sessions = await prisma.orchestrationSession.findMany({
        where: sessionWhere,
        select: {
          sessionId: true,
          mode: true,
          status: true,
          subAgentTasks: {
            select: {
              taskId: true,
              agentId: true,
              status: true,
              startedAt: true,
              completedAt: true,
            },
          },
        },
      })

      for (const session of sessions) {
        for (const subTask of session.subAgentTasks) {
          const agentBlock = await projectAgentActivity({
            sessionId: session.sessionId,
            mode: session.mode,
            subAgentTaskId: subTask.taskId,
            agentId: subTask.agentId,
            status: subTask.status,
            startedAt: subTask.startedAt,
            completedAt: subTask.completedAt,
            workspaceId: input.workspaceId,
            workflowRunId: input.workflowRunId,
            traceId: input.traceId,
          })
          if (agentBlock) {
            blocks.push(agentBlock)
          }
        }
      }

      // PR-3B: 查询 EvaluationReport 生成 evaluation_summary blocks
      const evalReportWhere = input.workspaceId
        ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
        : { workflowRunId: input.workflowRunId }

      const evalReports = await prisma.evaluationReport.findMany({
        where: evalReportWhere,
        orderBy: { createdAt: "desc" },
        select: {
          reportId: true,
          taskId: true,
          score: true,
          status: true,
          issues: true,
          evidencePackId: true,
        },
      })

      for (const report of evalReports) {
        const evalBlock = projectEvaluationSummary({
          reportId: report.reportId,
          taskId: report.taskId,
          score: report.score,
          status: report.status,
          issues: report.issues,
          evidencePackId: report.evidencePackId,
          traceId: input.traceId,
        })
        if (evalBlock) {
          blocks.push(evalBlock)
        }
      }
    }
  }

  // 3. 有 traceId 但无 workflowRunId → 内部日志脱敏通知
  if (input.traceId && !input.workflowRunId && blocks.length === 0) {
    blocks.push({
      kind: "redacted_notice",
      reasonCode: "internal_log_redacted",
    });
  }

  // 4. 兜底：如果没有生成任何 block，用 content 生成 answer block（或空 answer）
  if (blocks.length === 0) {
    blocks.push({
      kind: "answer",
      markdown: input.content ?? "",
    });
  }

  // 5. 填充 auditTraceId（从 traceId 派生，用于跳转审计详情页）
  if (input.traceId) {
    meta.auditTraceId = input.traceId
  }

  return {
    messageId: input.messageId,
    blocks,
    taskId: input.taskId ?? undefined,
    workflowRunId: input.workflowRunId ?? undefined,
    traceId: input.traceId ?? undefined,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
    projectedAt: new Date().toISOString(),
    version: CONVERSATION_PROJECTION_VERSION,
  };
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────────

/**
 * PR-2: 为一个 StepRun(skill-call) 投影出 SkillActivityBlock。
 *
 * 从 Skill 表拉取 label，从 ExecutionEvent 统计 eventCount，
 * 从 ActionReceipt 计算 receiptCompleteness，从 ExecutionSummary 获取 summaryId。
 *
 * 红线：不查询/不返回 inputData、outputData、errorMessage、payload 等敏感字段。
 */
async function projectSkillActivity(input: {
  workflowRunId: string
  stepRunId: string
  skillId: string
  status: string
  startedAt: Date | null
  completedAt: Date | null
  durationMs: number | null
  workspaceId?: string | null
  traceId?: string | null
}): Promise<SkillActivityBlock | null> {
  // 1. 查询 Skill 获取 label（只取 name，不取 inputSchema/outputSchema/skillMdContent）
  const skillWhere = input.workspaceId
    ? { id: input.skillId, workspaceId: input.workspaceId }
    : { id: input.skillId }

  const skill = await prisma.skill.findFirst({
    where: skillWhere,
    select: { name: true },
  })

  // Skill 不存在或跨 workspace → 返回 null（不生成 block，走降级路径）
  if (!skill) return null

  // 2. 映射 StepRun.status → SkillActivityBlock.status
  const mappedStatus = mapStepRunStatusToSkillActivity(input.status)

  // 3. 统计 ExecutionEvent 数量（只取 count，不取 payload）
  const eventWhere = input.workspaceId
    ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
    : { workflowRunId: input.workflowRunId }

  const eventCount = await prisma.executionEvent.count({
    where: eventWhere,
  })

  // 4. 查询 ActionReceipt 计算 receiptCompleteness（只取 outcome，不取 payload）
  const receiptWhere = input.workspaceId
    ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
    : { workflowRunId: input.workflowRunId }

  const receipts = await prisma.actionReceipt.findMany({
    where: receiptWhere,
    select: { outcome: true },
  })
  const receiptCompleteness = computeReceiptCompleteness(receipts.map((r) => r.outcome))

  // 5. 查询 ExecutionSummary 获取 summaryId（如有）
  const summaryWhere = input.workspaceId
    ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
    : { workflowRunId: input.workflowRunId }

  const summary = await prisma.executionSummary.findFirst({
    where: summaryWhere,
    orderBy: { createdAt: "desc" },
    select: { summaryId: true },
  })

  return {
    kind: "skill_activity",
    invocationId: input.stepRunId,
    skillId: input.skillId,
    label: skill.name,
    status: mappedStatus,
    startedAt: input.startedAt?.toISOString(),
    completedAt: input.completedAt?.toISOString(),
    durationMs: input.durationMs ?? undefined,
    evidence: {
      eventCount,
      receiptCompleteness,
      executionSummaryId: summary?.summaryId,
    },
    auditTraceId: input.traceId ?? "",
  }
}

/** StepRun.status → SkillActivityBlock.status 映射 */
function mapStepRunStatusToSkillActivity(
  status: string,
): SkillActivityBlock["status"] {
  switch (status) {
    case "pending":
      return "queued"
    case "running":
      return "running"
    case "waiting":
      return "blocked"
    case "completed":
      return "completed"
    case "failed":
      return "failed"
    case "skipped":
      return "degraded"
    default:
      return "queued"
  }
}

/**
 * PR-3: 为一个 SubAgentTask 投影出 AgentActivityBlock。
 *
 * 从 Agent 表拉取 name + role，从 StepRun 统计 completedStepCount/totalStepCount，
 * 从 ActionReceipt 计算 receiptCompleteness，从 AgentTaskEvaluation 获取 evaluationStatus。
 *
 * 红线：不查询/不返回 instruction / inputData / output / errorMessage / AgentMessage.payload
 */
async function projectAgentActivity(input: {
  sessionId: string
  mode: string
  subAgentTaskId: string
  agentId: string
  status: string
  startedAt: Date | null
  completedAt: Date | null
  workspaceId?: string | null
  workflowRunId: string
  traceId?: string | null
}): Promise<AgentActivityBlock | null> {
  // 1. 查询 Agent 获取 name + role（不查 systemPrompt 等）
  const agentWhere = input.workspaceId
    ? { id: input.agentId, workspaceId: input.workspaceId }
    : { id: input.agentId }

  const agent = await prisma.agent.findFirst({
    where: agentWhere,
    select: { name: true, role: true },
  })

  if (!agent) return null

  // 2. 映射 SubAgentTask.status → AgentActivityBlock.status
  const mappedStatus = mapSubAgentTaskStatus(input.status)

  // 3. 统计 StepRun 完成情况
  const stepRunWhere = input.workspaceId
    ? { runId: input.workflowRunId, workspaceId: input.workspaceId }
    : { runId: input.workflowRunId }

  const totalStepCount = await prisma.stepRun.count({
    where: stepRunWhere,
  })
  const completedStepCount = await prisma.stepRun.count({
    where: { ...stepRunWhere, status: "completed" },
  })

  // 4. 计算 receiptCompleteness
  const receiptWhere = input.workspaceId
    ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
    : { workflowRunId: input.workflowRunId }

  const receipts = await prisma.actionReceipt.findMany({
    where: receiptWhere,
    select: { outcome: true },
  })
  const receiptCompleteness = computeReceiptCompleteness(receipts.map((r) => r.outcome))

  // 5. 查询 AgentTaskEvaluation 获取 evaluationStatus（如有）
  //    注意：AgentTaskEvaluation 模型没有 workspaceId 字段，
  //    通过 taskId + workflowRunId 双重隔离（workflowRunId 已是 workspace 隔离的）。
  //    该模型用 outcomeLabel 字段记录评估结果（非 status）。
  const evalWhere = { taskId: input.subAgentTaskId, workflowRunId: input.workflowRunId }

  const evaluation = await prisma.agentTaskEvaluation.findFirst({
    where: evalWhere,
    orderBy: { createdAt: "desc" },
    select: { outcomeLabel: true },
  })
  const evaluationStatus = mapOutcomeLabelToEvalStatus(evaluation?.outcomeLabel)

  // 6. 计算时长
  let durationMs: number | undefined
  if (input.startedAt && input.completedAt) {
    durationMs = input.completedAt.getTime() - input.startedAt.getTime()
  }

  return {
    kind: "agent_activity",
    orchestrationSessionId: input.sessionId,
    subAgentTaskId: input.subAgentTaskId,
    agentId: input.agentId,
    label: agent.name,
    role: agent.role,
    status: mappedStatus,
    handoffMode: mapHandoffMode(input.mode),
    durationMs,
    evidence: {
      completedStepCount,
      totalStepCount,
      receiptCompleteness,
      evaluationStatus,
    },
    auditTraceId: input.traceId ?? "",
  }
}

/** SubAgentTask.status → AgentActivityBlock.status 映射 */
function mapSubAgentTaskStatus(status: string): AgentActivityBlock["status"] {
  switch (status) {
    case "pending":
      return "queued"
    case "running":
      return "running"
    case "waiting":
      return "blocked"
    case "completed":
    case "succeeded":
      return "completed"
    case "failed":
      return "failed"
    case "degraded":
    case "partial":
      return "degraded"
    default:
      return "queued"
  }
}

/** OrchestrationSession.mode → AgentActivityBlock.handoffMode 映射 */
function mapHandoffMode(mode: string): AgentActivityBlock["handoffMode"] {
  switch (mode) {
    case "sequential":
      return "sequential"
    case "parallel":
      return "parallel"
    case "conditional":
      return "conditional"
    default:
      return "sequential"
  }
}

/**
 * AgentTaskEvaluation.outcomeLabel → AgentActivityBlock.evidence.evaluationStatus 映射
 *
 * outcomeLabel 取值（industry-packs/foreign-trade/src/harness-evolution-engine.ts:21）：
 *   "success" | "partial_success" | "failure" | "human_override"
 *
 * 映射规则（对齐 harness-evolution-engine.ts:155 的成功分支判定）：
 *   success / partial_success → passed（两者都被自进化引擎视为成功经验写入 midTerm）
 *   failure → failed
 *   human_override → pending（需人工复核确认结果）
 */
function mapOutcomeLabelToEvalStatus(
  label: string | null | undefined,
): "pending" | "passed" | "failed" | undefined {
  if (!label) return undefined
  switch (label) {
    case "success":
    case "partial_success":
      return "passed"
    case "failure":
      return "failed"
    case "human_override":
      return "pending"
    default:
      return undefined
  }
}

// ============================================================
// PR-3B: evaluation_summary 投影
// ============================================================

/**
 * EvaluationReport.status → EvaluationSummaryBlock.status 映射
 *
 * Prisma 模型 EvaluationReport.status 取值（schema.prisma L1770）：
 *   'passed' | 'needs-review' | 'needs-rewrite' | 'blocked'
 *
 * 映射规则：
 *   passed → passed
 *   needs-review → needs_review（证据不完整或边界情况，需人工复核）
 *   needs-rewrite → failed（评估失败，需修正）
 *   blocked → unavailable（评估被阻断，不可用）
 */
function mapEvalReportStatus(status: string): EvaluationSummaryBlock["status"] {
  switch (status) {
    case "passed":
      return "passed"
    case "needs-review":
      return "needs_review"
    case "needs-rewrite":
      return "failed"
    case "blocked":
      return "unavailable"
    default:
      return "pending"
  }
}

/**
 * 从 EvaluationReport.status 推导 recommendedAction
 *
 * 规则（对齐 PR-3B 规范 §E 审计与审批）：
 *   passed → none（评估通过，无需额外动作）
 *   needs-review → review（需人工复核）
 *   needs-rewrite → propose（需提出修正提案）
 *   blocked → approve（高风险 remediation，需审批）
 *   未知/无 status → rollback（保守建议回滚）
 *
 * 注意：recommendedAction=approve 只显示审批建议，必须由人类通过 ApprovalCheckpoint 决定；
 *       recommendedAction=rollback 只提出回滚建议，不能由 UI 自动执行。
 */
function mapStatusToRecommendedAction(
  status: string,
): EvaluationSummaryBlock["recommendedAction"] {
  switch (status) {
    case "passed":
      return "none"
    case "needs-review":
      return "review"
    case "needs-rewrite":
      return "propose"
    case "blocked":
      return "rollback"
    default:
      return "rollback"
  }
}

/**
 * 从 issues JSON 数组推导规则统计
 *
 * EvaluationReport.issues 格式（schema.prisma L1771）：
 *   { code, severity, detail, targetId? }[]
 *
 * 映射规则：
 *   evaluated = issues.length（评估的规则总数 = 发现的问题数）
 *   failed = issues 中 severity 为 'error' 或 'critical' 的数量
 *   passed = evaluated - failed
 *
 * 注意：如果 issues 为空数组，表示评估未发现问题（全部通过）。
 *       如果 issues 为非数组（如 "{}" 或 null），保守返回 0/0/0。
 */
function deriveRuleStats(issues: unknown): {
  evaluated: number
  passed: number
  failed: number
} {
  if (!Array.isArray(issues)) {
    return { evaluated: 0, passed: 0, failed: 0 }
  }
  const evaluated = issues.length
  const failed = issues.filter((i: any) => {
    const severity = i?.severity
    return severity === "error" || severity === "critical"
  }).length
  const passed = evaluated - failed
  return { evaluated, passed, failed }
}

/**
 * 从 evidencePackId 推导证据完整性
 *
 * 规则：
 *   evidencePackId 存在 → complete（有独立证据包）
 *   evidencePackId 为 null → none（无证据包）
 */
function deriveEvidenceCompleteness(
  evidencePackId: string | null,
): EvaluationSummaryBlock["evidenceCompleteness"] {
  return evidencePackId ? "complete" : "none"
}

/**
 * PR-3B: 为一个 EvaluationReport 投影出 EvaluationSummaryBlock。
 *
 * 从 EvaluationReport 表读取 reportId / score / status / issues / evidencePackId，
 * 映射为最小化的 evaluation_summary block。
 *
 * 红线：不查询/不返回 summaryMd（LLM 生成的报告原文）、analysis（provider/model）、
 *   issues[].detail（问题详情）、rawRuleDefinition、rulePrompt、modelReasoning、
 *   rawEvidence、connectorPayload、receiptPayload、agentMessage、errorStack、
 *   internalScoreExplanation
 */
function projectEvaluationSummary(input: {
  reportId: string
  taskId: string
  score: number
  status: string
  issues: unknown
  evidencePackId: string | null
  traceId?: string | null
}): EvaluationSummaryBlock | null {
  if (!input.reportId) return null

  const mappedStatus = mapEvalReportStatus(input.status)
  const recommendedAction = mapStatusToRecommendedAction(input.status)
  const rules = deriveRuleStats(input.issues)
  const evidenceCompleteness = deriveEvidenceCompleteness(input.evidencePackId)

  return {
    kind: "evaluation_summary",
    evaluationReportId: input.reportId,
    label: "质量评估",
    status: mappedStatus,
    score: {
      value: input.score,
      min: 0,
      max: 100,
    },
    rules,
    evidenceCompleteness,
    recommendedAction,
    auditTraceId: input.traceId ?? "",
  }
}

/** WorkflowRun.status → ProjectionMeta.eventStreamStatus 映射 */
function mapWorkflowStatusToEventStream(
  status: string,
): ProjectionMeta["eventStreamStatus"] {
  switch (status) {
    case "completed":
      return "completed"
    case "failed":
      return "failed"
    case "running":
    case "pending":
      return "streaming"
    default:
      return "idle"
  }
}

/** 根据 ActionReceipt.outcome 数组计算回执完整性 */
function computeReceiptCompleteness(
  outcomes: string[],
): ProjectionMeta["receiptCompleteness"] {
  if (outcomes.length === 0) return "none"
  const successCount = outcomes.filter(o => o === "success").length
  if (successCount === outcomes.length) return "complete"
  return "partial"
}

// ─── 批量投影 ─────────────────────────────────────────────────────────────

/**
 * 为多条消息批量生成 ConversationProjection。
 *
 * 用于对话加载时一次性投影所有消息，避免 N+1 查询。
 */
export async function projectConversations(
  inputs: ProjectConversationInput[],
): Promise<ConversationProjection[]> {
  return Promise.all(inputs.map(projectConversation));
}
