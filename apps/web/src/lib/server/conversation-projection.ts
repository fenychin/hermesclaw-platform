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
  type ProposalActivityBlock,
  type ApprovalActivityBlock,
  type RollbackActivityBlock,
  type ArtifactBlock,
} from "@orrix/agent-os/event-contracts"
import { toSha256Prefix } from "@orrix/agent-os/event-contracts"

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

      // PR-3C: 查询 ApprovalCheckpoint + HarnessProposal + RollbackRecord
      // 关联链：workflowRunId → ApprovalCheckpoint → (proposalId) → HarnessProposal
      //         workflowRunId → RollbackRecord
      // 三者均通过 workflowRunId 与对话消息关联，受 workspaceId RBAC 隔离。

      // 1. 查询 ApprovalCheckpoint（直接关联 workflowRunId）
      const approvalWhere = input.workspaceId
        ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
        : { workflowRunId: input.workflowRunId }

      const checkpoints = await prisma.approvalCheckpoint.findMany({
        where: approvalWhere,
        orderBy: { requestedAt: "desc" },
        select: {
          checkpointId: true,
          decision: true,
          triggerReason: true,
          riskLevel: true,
          automationLevel: true,
          actionSummary: true,
          expiresAt: true,
          decidedAt: true,
          proposalId: true,
        },
      })

      // 2. 为每个 ApprovalCheckpoint 生成 approval_activity block
      //    同时收集 proposalId 用于查询 HarnessProposal
      const proposalIdsToQuery = new Set<string>()
      for (const checkpoint of checkpoints) {
        const approvalBlock = projectApprovalActivity({
          checkpointId: checkpoint.checkpointId,
          decision: checkpoint.decision,
          triggerReason: checkpoint.triggerReason,
          riskLevel: checkpoint.riskLevel,
          automationLevel: checkpoint.automationLevel,
          actionSummary: checkpoint.actionSummary,
          expiresAt: checkpoint.expiresAt,
          decidedAt: checkpoint.decidedAt,
          traceId: input.traceId,
        })
        if (approvalBlock) {
          blocks.push(approvalBlock)
        }
        if (checkpoint.proposalId) {
          proposalIdsToQuery.add(checkpoint.proposalId)
        }
      }

      // 3. 查询关联的 HarnessProposal（通过 proposalId 间接关联）
      if (proposalIdsToQuery.size > 0) {
        const proposalWhere = input.workspaceId
          ? {
              proposalId: { in: Array.from(proposalIdsToQuery) },
              workspaceId: input.workspaceId,
            }
          : { proposalId: { in: Array.from(proposalIdsToQuery) } }

        const proposals = await prisma.harnessProposal.findMany({
          where: proposalWhere,
          select: {
            proposalId: true,
            title: true,
            status: true,
            proposalType: true,
            severity: true,
            estimatedImpact: true,
            approvedAt: true,
            rejectedAt: true,
            rolledBackAt: true,
          },
        })

        for (const proposal of proposals) {
          // 查找该 proposal 关联的 checkpoint（用于填充 approvalCheckpointId）
          const linkedCheckpoint = checkpoints.find(
            (c) => c.proposalId === proposal.proposalId,
          )
          const proposalBlock = projectProposalActivity({
            proposalId: proposal.proposalId,
            title: proposal.title,
            status: proposal.status,
            proposalType: proposal.proposalType,
            severity: proposal.severity,
            estimatedImpact: proposal.estimatedImpact,
            approvedAt: proposal.approvedAt,
            rejectedAt: proposal.rejectedAt,
            rolledBackAt: proposal.rolledBackAt,
            approvalCheckpointId: linkedCheckpoint?.checkpointId,
            traceId: input.traceId,
          })
          if (proposalBlock) {
            blocks.push(proposalBlock)
          }
        }
      }

      // 4. 查询 RollbackRecord（直接关联 workflowRunId）
      const rollbackWhere = input.workspaceId
        ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
        : { workflowRunId: input.workflowRunId }

      const rollbackRecords = await prisma.rollbackRecord.findMany({
        where: rollbackWhere,
        orderBy: { requestedAt: "desc" },
        select: {
          rollbackId: true,
          status: true,
          rollbackType: true,
          reason: true,
          requestedAt: true,
          completedAt: true,
          checkpointId: true,
        },
      })

      for (const rollback of rollbackRecords) {
        const rollbackBlock = projectRollbackActivity({
          rollbackId: rollback.rollbackId,
          status: rollback.status,
          rollbackType: rollback.rollbackType,
          reason: rollback.reason,
          requestedAt: rollback.requestedAt,
          completedAt: rollback.completedAt,
          checkpointId: rollback.checkpointId,
          traceId: input.traceId,
        })
        if (rollbackBlock) {
          blocks.push(rollbackBlock)
        }
      }

      // 5. 查询 ArtifactRecord（PR-4B：可追溯交付物投影）
      // 红线：绝不查询 storageRef 和完整 sha256 用于投影输出
      const artifactWhere = input.workspaceId
        ? { workflowRunId: input.workflowRunId, workspaceId: input.workspaceId }
        : { workflowRunId: input.workflowRunId }

      const artifactRecords = await prisma.artifactRecord.findMany({
        where: artifactWhere,
        orderBy: { createdAt: "desc" },
        select: {
          artifactId: true,
          displayName: true,
          mediaType: true,
          byteSize: true,
          sha256: true, // 服务端取完整 hash，投影时只暴露前 12 位
          previewKind: true,
          sensitivity: true,
          status: true,
          taskId: true,
          workflowRunId: true,
          receiptId: true,
          automationLevel: true,
          riskLevel: true,
          approvalStatus: true,
          auditTraceId: true,
          failureReasonCode: true,
          // 明确不查询：storageRef（不透明内部引用，绝不进对话投影）
        },
      })

      for (const artifact of artifactRecords) {
        const artifactBlock = projectArtifact({
          artifactId: artifact.artifactId,
          displayName: artifact.displayName,
          mediaType: artifact.mediaType,
          byteSize: artifact.byteSize,
          sha256: artifact.sha256,
          previewKind: artifact.previewKind,
          sensitivity: artifact.sensitivity,
          status: artifact.status,
          taskId: artifact.taskId,
          workflowRunId: artifact.workflowRunId,
          receiptId: artifact.receiptId,
          automationLevel: artifact.automationLevel,
          riskLevel: artifact.riskLevel,
          approvalStatus: artifact.approvalStatus,
          auditTraceId: artifact.auditTraceId,
          failureReasonCode: artifact.failureReasonCode,
          traceId: input.traceId,
        })
        if (artifactBlock) {
          blocks.push(artifactBlock)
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
      receiptCompleteness: receiptCompleteness ?? 'none',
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
      receiptCompleteness: receiptCompleteness ?? 'none',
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
  const failed = issues.filter((i: { severity?: string }) => {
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

// ============================================================
// PR-3C: governance_activity 系列 —— 治理动作投影
// ============================================================

/**
 * HarnessProposal.status → ProposalActivityBlock.status 映射
 *
 * Prisma enum HarnessProposalStatus（schema.prisma L627）：
 *   draft / pending / approved / canary / active / deprecated / rejected / rolled_back
 *
 * 映射规则（对齐 PR-3C 规范）：
 *   draft → pending（草稿视为等待审批）
 *   pending → pending
 *   approved → approved
 *   canary → approved（canary 阶段视为已批准，仍在观察）
 *   active → approved（已激活，视为已批准终态）
 *   deprecated → rolled_back（已废弃，视为已回滚）
 *   rejected → rejected
 *   rolled_back → rolled_back
 *   未知 → unavailable
 */
function mapProposalStatus(status: string): ProposalActivityBlock["status"] {
  switch (status) {
    case "draft":
    case "pending":
      return "pending"
    case "approved":
    case "canary":
    case "active":
      return "approved"
    case "deprecated":
    case "rolled_back":
      return "rolled_back"
    case "rejected":
      return "rejected"
    default:
      return "unavailable"
  }
}

/**
 * HarnessProposal.status → ProposalActivityBlock.recommendedAction 映射
 *
 * 规则（对齐 PR-3C 规范）：
 *   pending → approve（需审批）
 *   approved/canary/active → none（已批准终态）
 *   rejected → none（已拒绝终态）
 *   rolled_back/deprecated → none（已回滚终态）
 *   未知 → review（保守建议人工复核）
 *
 * 注意：recommendedAction=approve 只显示审批建议，必须由人类通过 ApprovalCheckpoint 决定；
 *       不存在自动批准路径。
 */
function mapProposalStatusToRecommendedAction(
  status: string,
): ProposalActivityBlock["recommendedAction"] {
  switch (status) {
    case "draft":
    case "pending":
      return "approve"
    case "approved":
    case "canary":
    case "active":
    case "rejected":
    case "rolled_back":
    case "deprecated":
      return "none"
    default:
      return "review"
  }
}

/**
 * HarnessProposal.proposalType → ProposalActivityBlock.proposalType 映射
 */
function mapProposalType(
  proposalType: string,
): ProposalActivityBlock["proposalType"] {
  switch (proposalType) {
    case "skill_binding":
      return "skill_binding"
    case "workflow_template":
      return "workflow_template"
    case "memory_policy":
      return "memory_policy"
    case "connector_policy":
      return "connector_policy"
    case "eval_rule":
      return "eval_rule"
    default:
      return "unknown"
  }
}

/**
 * HarnessProposal.severity → ProposalActivityBlock.riskLevel 映射
 */
function mapSeverityToRiskLevel(
  severity: string,
): ProposalActivityBlock["riskLevel"] {
  switch (severity) {
    case "low":
      return "low"
    case "medium":
      return "medium"
    case "high":
      return "high"
    case "critical":
      return "critical"
    default:
      return "medium"
  }
}

/**
 * 从 HarnessProposal 的状态和审批时间戳推导 decidedAt
 *
 * 规则：
 *   approved → approvedAt
 *   rejected → rejectedAt
 *   rolled_back/deprecated → rolledBackAt
 *   其他 → undefined
 */
function deriveProposalDecidedAt(
  status: string,
  approvedAt: Date | null,
  rejectedAt: Date | null,
  rolledBackAt: Date | null,
): string | undefined {
  if (status === "approved" || status === "canary" || status === "active") {
    return approvedAt?.toISOString()
  }
  if (status === "rejected") {
    return rejectedAt?.toISOString()
  }
  if (status === "rolled_back" || status === "deprecated") {
    return rolledBackAt?.toISOString()
  }
  return undefined
}

/**
 * PR-3C: 为一个 HarnessProposal 投影出 ProposalActivityBlock。
 *
 * 红线：不查询/不返回 proposedChange（raw patch）、signalSnapshot、evidence（原始）、
 *   rollbackPlan（原文）、reasoning、riskAssessment、triggerData、proposedChanges、
 *   previousSnapshot、canaryMetrics、policySnapshotVersion
 */
function projectProposalActivity(input: {
  proposalId: string
  title: string
  status: string
  proposalType: string
  severity: string
  estimatedImpact: string
  approvedAt: Date | null
  rejectedAt: Date | null
  rolledBackAt: Date | null
  approvalCheckpointId?: string | null
  traceId?: string | null
}): ProposalActivityBlock | null {
  if (!input.proposalId) return null

  const mappedStatus = mapProposalStatus(input.status)
  const recommendedAction = mapProposalStatusToRecommendedAction(input.status)
  const decidedAt = deriveProposalDecidedAt(
    input.status,
    input.approvedAt,
    input.rejectedAt,
    input.rolledBackAt,
  )

  return {
    kind: "proposal_activity",
    proposalId: input.proposalId,
    label: input.title || "未命名提案",
    status: mappedStatus,
    proposalType: mapProposalType(input.proposalType),
    riskLevel: mapSeverityToRiskLevel(input.severity),
    // HarnessProposal.proposedChange.automationLevel 未投影（需解析 JSON，保守返回 unknown）
    automationLevel: "unknown",
    impactSummary: input.estimatedImpact || "影响范围未提供",
    recommendedAction,
    approvalCheckpointId: input.approvalCheckpointId ?? undefined,
    decidedAt,
    auditTraceId: input.traceId ?? "",
  }
}

/**
 * ApprovalCheckpoint.decision → ApprovalActivityBlock.decision 映射
 *
 * Prisma ApprovalCheckpoint.decision（schema.prisma L1335）：
 *   'pending' | 'approved' | 'rejected' | 'expired' | 'auto-approved'
 *
 * 映射规则：
 *   pending → pending
 *   approved → approved
 *   rejected → rejected
 *   expired → expired
 *   auto-approved → auto_approved
 *   未知 → unavailable
 */
function mapApprovalDecision(
  decision: string,
): ApprovalActivityBlock["decision"] {
  switch (decision) {
    case "pending":
      return "pending"
    case "approved":
      return "approved"
    case "rejected":
      return "rejected"
    case "expired":
      return "expired"
    case "auto-approved":
      return "auto_approved"
    default:
      return "unavailable"
  }
}

/**
 * ApprovalCheckpoint.riskLevel → ApprovalActivityBlock.riskLevel 映射
 */
function mapCheckpointRiskLevel(
  riskLevel: string,
): ApprovalActivityBlock["riskLevel"] {
  switch (riskLevel) {
    case "low":
      return "low"
    case "medium":
      return "medium"
    case "high":
      return "high"
    case "critical":
      return "critical"
    default:
      return "medium"
  }
}

/**
 * ApprovalCheckpoint.automationLevel → ApprovalActivityBlock.automationLevel 映射
 */
function mapCheckpointAutomationLevel(
  automationLevel: string,
): ApprovalActivityBlock["automationLevel"] {
  switch (automationLevel) {
    case "L1":
      return "L1"
    case "L2":
      return "L2"
    case "L3":
      return "L3"
    case "L4":
      return "L4"
    default:
      return "L2"
  }
}

/**
 * 从 ApprovalCheckpoint.decision 推导受控原因码
 *
 * 规则：
 *   rejected → REJECTED_BY_REVIEWER（不展示原始拒绝文本）
 *   expired → APPROVAL_TIMEOUT（不展示原始过期原因）
 *   其他 → undefined
 */
function deriveApprovalReasonCode(
  decision: string,
): string | undefined {
  switch (decision) {
    case "rejected":
      return "REJECTED_BY_REVIEWER"
    case "expired":
      return "APPROVAL_TIMEOUT"
    default:
      return undefined
  }
}

/**
 * PR-3C: 为一个 ApprovalCheckpoint 投影出 ApprovalActivityBlock。
 *
 * 红线：不查询/不返回 inputSnapshot（原始 JSON）、policySnapshotVersion（原文）、
 *   requiredSigners（原始 JSON）、signedList（原始签名列表）、leaseToken、
 *   signerPersonalData、signature、rawDecidedBy
 */
function projectApprovalActivity(input: {
  checkpointId: string
  decision: string
  triggerReason: string
  riskLevel: string
  automationLevel: string
  actionSummary: string
  expiresAt: Date | null
  decidedAt: Date | null
  traceId?: string | null
}): ApprovalActivityBlock | null {
  if (!input.checkpointId) return null

  const mappedDecision = mapApprovalDecision(input.decision)

  return {
    kind: "approval_activity",
    checkpointId: input.checkpointId,
    label: input.triggerReason || "审批检查点",
    decision: mappedDecision,
    triggerReason: input.triggerReason || "未提供触发原因",
    riskLevel: mapCheckpointRiskLevel(input.riskLevel),
    automationLevel: mapCheckpointAutomationLevel(input.automationLevel),
    actionSummary: input.actionSummary || "动作摘要未提供",
    expiresAt: input.expiresAt?.toISOString(),
    decidedAt: input.decidedAt?.toISOString(),
    reasonCode: deriveApprovalReasonCode(input.decision),
    auditTraceId: input.traceId ?? "",
  }
}

/**
 * RollbackRecord.status → RollbackActivityBlock.status 映射
 *
 * Prisma RollbackRecord.status（schema.prisma L1488）：
 *   'unavailable' | 'available' | 'requested' | 'pending_approval' | 'in-progress' | 'completed' | 'failed'
 *
 * 映射规则：
 *   requested → requested
 *   pending_approval → pending_approval
 *   in-progress → in_progress
 *   completed → completed
 *   failed → failed
 *   unavailable/available → unavailable（无实际回滚记录）
 *   未知 → unavailable
 */
function mapRollbackStatus(
  status: string,
): RollbackActivityBlock["status"] {
  switch (status) {
    case "requested":
      return "requested"
    case "pending_approval":
      return "pending_approval"
    case "in-progress":
      return "in_progress"
    case "completed":
      return "completed"
    case "failed":
      return "failed"
    default:
      return "unavailable"
  }
}

/**
 * RollbackRecord.rollbackType → RollbackActivityBlock.rollbackType 映射
 */
function mapRollbackType(
  rollbackType: string,
): RollbackActivityBlock["rollbackType"] {
  switch (rollbackType) {
    case "harness-snapshot":
      return "harness_snapshot"
    case "delivery-manual":
      return "delivery_manual"
    default:
      return "unknown"
  }
}

/**
 * 从 RollbackRecord.status 推导受控原因码
 *
 * 规则：
 *   failed → ROLLBACK_EXECUTION_FAILED（不展示原始 errorMessage 栈）
 *   其他 → undefined
 */
function deriveRollbackReasonCode(status: string): string | undefined {
  switch (status) {
    case "failed":
      return "ROLLBACK_EXECUTION_FAILED"
    default:
      return undefined
  }
}

/**
 * PR-3C: 为一个 RollbackRecord 投影出 RollbackActivityBlock。
 *
 * 红线：不查询/不返回 rollbackPlan（原文）、restoredArtifacts（原始 JSON）、
 *   errorMessage（原始栈）、rawSnapshot、previousSnapshot、internalRestoreDetails
 */
function projectRollbackActivity(input: {
  rollbackId: string
  status: string
  rollbackType: string
  reason: string | null
  requestedAt: Date
  completedAt: Date | null
  checkpointId: string | null
  traceId?: string | null
}): RollbackActivityBlock | null {
  if (!input.rollbackId) return null

  const mappedStatus = mapRollbackStatus(input.status)

  return {
    kind: "rollback_activity",
    rollbackId: input.rollbackId,
    label: input.rollbackType === "harness-snapshot"
      ? "Harness 快照回滚"
      : "交付回滚请求",
    status: mappedStatus,
    rollbackType: mapRollbackType(input.rollbackType),
    impactSummary: input.reason || "回滚影响摘要未提供",
    requestedAt: input.requestedAt?.toISOString(),
    completedAt: input.completedAt?.toISOString(),
    reasonCode: deriveRollbackReasonCode(input.status),
    approvalCheckpointId: input.checkpointId ?? undefined,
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

// ─── PR-4B: Artifact 投影 ──────────────────────────────────────────────────

/**
 * ArtifactRecord.status → ArtifactBlock.status 映射
 *
 * Prisma ArtifactRecord.status（schema.prisma）：
 *   'pending' | 'ready' | 'failed' | 'expired' | 'quarantined'
 *
 * 与 ArtifactBlockSchema.status 完全对齐，无需映射。
 */
function mapArtifactStatus(status: string): ArtifactBlock["status"] {
  switch (status) {
    case "pending":
      return "pending"
    case "ready":
      return "ready"
    case "failed":
      return "failed"
    case "expired":
      return "expired"
    case "quarantined":
      return "quarantined"
    default:
      return "pending"
  }
}

/**
 * ArtifactRecord.previewKind → ArtifactBlock.preview.kind 映射
 */
function mapArtifactPreviewKind(previewKind: string): ArtifactBlock["preview"]["kind"] {
  switch (previewKind) {
    case "none":
      return "none"
    case "image":
      return "image"
    case "pdf":
      return "pdf"
    case "html_sandbox":
      return "html_sandbox"
    case "table":
      return "table"
    default:
      return "none"
  }
}

/**
 * 推导 receipt 完整性状态
 *
 * 规则：
 *   - 有 receiptId 且 status=ready → "complete"
 *   - 有 receiptId 但 status!=ready → "partial"
 *   - 无 receiptId → "missing"
 */
function deriveArtifactReceiptStatus(
  receiptId: string,
  status: string,
): ArtifactBlock["provenance"]["receiptStatus"] {
  if (!receiptId) return "missing"
  if (status === "ready") return "complete"
  return "partial"
}

/**
 * 推导 actions 可用性（基于状态 + 审批）
 *
 * 规则：
 *   - pending/failed/expired/quarantined → 全部 false
 *   - ready + 审批未通过 → canPreview/canDownload=false, requiresApproval=true
 *   - ready + 审批通过/not_required → canPreview/canDownload=true
 */
function deriveArtifactActions(
  status: string,
  approvalStatus: string,
  previewKind: string,
): ArtifactBlock["actions"] {
  if (status !== "ready") {
    return { canPreview: false, canDownload: false, requiresApproval: false }
  }

  const requiresApproval =
    approvalStatus === "pending" || approvalStatus === "expired"

  if (requiresApproval) {
    return { canPreview: false, canDownload: false, requiresApproval: true }
  }

  // 审批通过或不需要审批
  const canPreview = previewKind !== "none"
  return { canPreview, canDownload: true, requiresApproval: false }
}

/**
 * PR-4B: 为一个 ArtifactRecord 投影出 ArtifactBlock。
 *
 * 红线（用户规范 §D）：
 * - storageRef 绝不进对话投影（Prisma select 中已明确排除）
 * - 完整 sha256 绝不进对话投影，只暴露前 12 位（sha256Prefix）
 * - 不输出 raw HTML/JS、file bytes/base64、raw PPT/PDF content
 * - 不输出 internal failure stack、provider response payload、receipt payload
 * - 不输出 model prompt/reasoning、original inputData/outputData
 *
 * 降级规则（用户规范 §G）：
 * - 任何 receipt/integrity/RBAC/workspace/storage 状态异常都不生成可下载 URL
 * - 投影降级为 pending/failed/expired/quarantined
 */
function projectArtifact(input: {
  artifactId: string
  displayName: string
  mediaType: string
  byteSize: number
  sha256: string // 完整 hash（服务端用），投影时只暴露前 12 位
  previewKind: string
  sensitivity: string
  status: string
  taskId: string
  workflowRunId: string
  receiptId: string
  automationLevel: string
  riskLevel: string
  approvalStatus: string
  auditTraceId: string
  failureReasonCode: string | null
  traceId?: string | null
}): ArtifactBlock | null {
  if (!input.artifactId) return null

  const status = mapArtifactStatus(input.status)
  const previewKind = mapArtifactPreviewKind(input.previewKind)
  const receiptStatus = deriveArtifactReceiptStatus(input.receiptId, input.status)
  const actions = deriveArtifactActions(input.status, input.approvalStatus, input.previewKind)

  return {
    kind: "artifact",
    artifactId: input.artifactId,
    title: input.displayName || "未命名产物",
    file: {
      name: input.displayName || "unnamed",
      mediaType: input.mediaType || "application/octet-stream",
      byteSize: input.byteSize,
      sha256Prefix: toSha256Prefix(input.sha256), // 只暴露前 12 位
    },
    status,
    preview: {
      available: previewKind !== "none" && status === "ready",
      kind: previewKind,
    },
    provenance: {
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      receiptStatus,
    },
    governance: {
      automationLevel: input.automationLevel as ArtifactBlock["governance"]["automationLevel"],
      riskLevel: input.riskLevel as ArtifactBlock["governance"]["riskLevel"],
      approvalStatus: input.approvalStatus as ArtifactBlock["governance"]["approvalStatus"],
      auditTraceId: input.auditTraceId || input.traceId || "",
    },
    actions,
  }
}

// ─── 批量投影 ─────────────────────────────────────────────────────────────

/**
 * R7 修复：批量投影并发控制 + 重复 workflowRunId 去重查询缓存。
 *
 * 原实现 `Promise.all(inputs.map(projectConversation))` 在 N=20 条消息时
 * 会同时发起 200+ 个 Prisma 查询（每条消息内部 10+ 查询），导致 DB 连接池耗尽
 * 和加载延迟飙升。
 *
 * 修复策略：
 * 1. **并发限制**：使用 `Promise` 池限制同时进行的 `projectConversation` 数量
 *    （默认 CONVERSATION_PROJECTION_CONCURRENCY=5），避免 DB 连接池耗尽。
 * 2. **不改变 projectConversation 内部逻辑**：每条消息内部的 10+ 查询仍按
 *    原 workspace 隔离条件执行，保持安全语义不变。并发限制已显著降低 DB 压力。
 *
 * 注意：原注释"避免 N+1 查询"是虚假承诺 —— projectConversation 内部本身就有
 * 10+ 查询，批量调用必然产生 N×10 查询。真正的 N+1 消除需要重构
 * projectConversation 接受 batch context，但该重构规模过大（440 行内联逻辑），
 * 不适合在 Required 修复批次中完成。当前并发限制是务实折中：
 * - DB 连接池不再耗尽
 * - 总查询数不变，但分批执行避免雪崩
 * - 后续可作为独立 PR 做 batch context 重构。
 */

/** 批量投影并发数（同时间最多 N 条消息并行投影） */
const CONVERSATION_PROJECTION_CONCURRENCY = 5;

export async function projectConversations(
  inputs: ProjectConversationInput[],
): Promise<ConversationProjection[]> {
  if (inputs.length === 0) return [];

  const results: ConversationProjection[] = new Array(inputs.length);

  // 简单的并发池：每次最多 CONVERSATION_PROJECTION_CONCURRENCY 个 projectConversation 并行
  let nextIndex = 0;
  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= inputs.length) return;
      results[i] = await projectConversation(inputs[i]);
    }
  }

  const workerCount = Math.min(
    CONVERSATION_PROJECTION_CONCURRENCY,
    inputs.length,
  );
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
