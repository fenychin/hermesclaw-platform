/**
 * ExecutionEvent Ingest Service
 *
 * 接收 OpenClaw 回传的 ExecutionEvent，校验、幂等持久化、审计、投影。
 *
 * 三域归属：Hermes（控制面 / 事件接收边界）
 *
 * 职责：
 * - Zod 校验 ExecutionEvent 契约
 * - 校验 workspaceId / taskId / workflowRunId / proposalId 关联一致性
 * - 幂等检查（eventId 唯一）+ 持久化 ExecutionEvent
 * - 写 AuditLog: OPENCLAW_EVENT_INGESTED / OPENCLAW_EVENT_INGEST_FAILED
 * - 写 ExecutionProposalEvent（生命周期留痕）
 * - 更新 Proposal 状态投影（run.started → running 等）
 * - 更新 Answer execution projection（eventStreamStatus）
 * - 终态事件触发 ExecutionSummary 生成
 *
 * 强制约束（落地 AGENTS.md §3.2 / §3.3 与 V3 第 4 批-4.2）：
 * - OpenClaw 不得直接写 AnswerRun / ConversationMessage / AnswerViewModel
 * - 无效、越权、关联不匹配 payload 返回 ok=false（不写脏数据）
 * - 幂等写入 event（重复 eventId 直接返回 ok=true 视为已接收）
 * - event 与 task/run/proposal 不匹配拒绝
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import {
  ExecutionEventSchema,
  AuditAction,
  type ExecutionEvent,
} from "@orrix/agent-os/event-contracts"
import { updateAnswerExecutionProjection } from "@/lib/server/answer-execution-projection-service"

// ─── 输入 ────────────────────────────────────────────────────────────────

export interface IngestExecutionEventInput {
  /** OpenClaw 回传的原始 ExecutionEvent */
  event: ExecutionEvent
  /** 工作空间 ID（来自 callback URL 上下文） */
  workspaceId: string
  /** 关联的执行提案 ID */
  proposalId: string
}

export interface IngestExecutionEventResult {
  ok: boolean
  reason?: string
}

// ─── 终态事件类型（用于触发 ExecutionSummary 生成） ────────────────────────

const TERMINAL_EVENT_TYPES = new Set([
  "run.completed",
  "run.failed",
  "run.cancelled",
])

// ─── 事件状态 → proposal 状态映射 ─────────────────────────────────────────

/**
 * 将 ExecutionEvent 的状态投影到 ExecutionProposal.status。
 *
 * 严格遵循契约：
 * - completed 状态只能由 ExecutionSummary 裁决，不在此处直接写 completed
 * - run.started/run.progress → running
 * - run.cancelled → cancelled（明确终态）
 * - run.completed/run.failed → 保留 running，由 summary 裁决（避免与最终裁决冲突）
 * - 非 run.* 事件 → null（不修改 proposal 状态）
 */
function mapEventToProposalStatus(
  eventType: string,
): string | null {
  if (eventType === "run.started" || eventType === "run.progress") {
    return "running"
  }
  if (eventType === "run.cancelled") {
    return "cancelled"
  }
  // run.completed / run.failed 由 ExecutionSummary 裁决，不在此覆盖
  // session.* / tool.* / approval.* / artifact.* 不影响 proposal 主状态
  return null
}

/**
 * 将 ExecutionEvent 状态投影到 AnswerGovernance.eventStreamStatus。
 */
function mapEventToStreamStatus(
  eventType: string,
  eventStatus: string,
):
  | "not_started"
  | "streaming"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled" {
  if (eventType === "run.started" || eventType === "run.progress") {
    return "streaming"
  }
  if (eventType === "run.completed") {
    return "completed"
  }
  if (eventType === "run.failed") {
    return "failed"
  }
  if (eventType === "run.cancelled") {
    return "cancelled"
  }
  // tool/approval/session/artifact 事件流仍视为 streaming（run 还在执行）
  if (eventStatus === "failed") return "failed"
  if (eventStatus === "cancelled") return "cancelled"
  return "streaming"
}

// ─── 主服务 ──────────────────────────────────────────────────────────────

/**
 * 接收并持久化 ExecutionEvent。
 *
 * 流程详见文件头注释。
 * 失败策略：
 * - 校验失败 / 关联不匹配 → 直接返回 ok=false（不写脏数据）
 * - 持久化失败 → 写 OPENCLAW_EVENT_INGEST_FAILED 审计，返回 ok=false
 * - 终态事件触发 summary 生成失败 → 不影响本次 ingest 结果（已写入 event）
 */
export async function ingestExecutionEvent(
  input: IngestExecutionEventInput,
): Promise<IngestExecutionEventResult> {
  const { event, workspaceId, proposalId } = input

  // 1. Zod 校验 ExecutionEvent 契约
  const parseResult = ExecutionEventSchema.safeParse(event)
  if (!parseResult.success) {
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_EVENT_INGEST_FAILED,
      targetType: "ExecutionEvent",
      targetId: event?.eventId ?? "unknown",
      detail: `ExecutionEvent 校验失败：${parseResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        eventId: event?.eventId,
        error: "schema_validation_failed",
      },
    })
    return { ok: false, reason: "schema_validation_failed" }
  }
  const validated = parseResult.data
  const traceId = (validated.payload?.traceId as string | undefined) ?? proposalId

  // 2. 校验 workspaceId / taskId / workflowRunId / proposalId 关联一致性
  const relationCheck = await verifyProposalRelation({
    workspaceId,
    proposalId,
    taskId: validated.taskId,
    workflowRunId: validated.workflowRunId,
  })
  if (!relationCheck.ok) {
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_EVENT_INGEST_FAILED,
      targetType: "ExecutionEvent",
      targetId: validated.eventId,
      detail: `关联校验失败：${relationCheck.reason}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        taskId: validated.taskId,
        workflowRunId: validated.workflowRunId,
        eventId: validated.eventId,
        error: relationCheck.reason,
      },
      workflowRunId: validated.workflowRunId,
      traceId,
    })
    return { ok: false, reason: relationCheck.reason }
  }

  // 3. 幂等检查（eventId 唯一）
  const existing = await prisma.executionEvent.findUnique({
    where: { eventId: validated.eventId },
    select: { id: true },
  })
  if (existing) {
    // 幂等：重复 eventId 视为已接收，返回 ok=true（避免误报失败）
    logger.info(
      "[execution-event-ingest] 幂等命中，eventId 已存在，视为已接收",
      { eventId: validated.eventId, workspaceId, proposalId },
    )
    return { ok: true }
  }

  // 4. 持久化 ExecutionEvent
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: validated.eventId,
        taskId: validated.taskId,
        workflowRunId: validated.workflowRunId,
        runtimeId: validated.runtimeId,
        eventType: validated.eventType,
        status: validated.status,
        timestamp: new Date(validated.timestamp),
        payload: validated.payload as object,
        version: validated.version,
        workspaceId,
        connectorId: validated.connectorId ?? null,
        deviceId: validated.deviceId ?? null,
        receiptHash: validated.receiptHash ?? null,
        parentWorkflowRunId: validated.parentWorkflowRunId ?? null,
      },
    })
  } catch (error) {
    logger.error(
      "[execution-event-ingest] ExecutionEvent 持久化失败",
      { eventId: validated.eventId, workspaceId, proposalId, error },
    )
    await writeAuditLog({
      actor: "system",
      action: AuditAction.OPENCLAW_EVENT_INGEST_FAILED,
      targetType: "ExecutionEvent",
      targetId: validated.eventId,
      detail: `持久化失败：${error instanceof Error ? error.message : String(error)}`,
      riskLevel: "high",
      workspaceId,
      contextSnapshot: {
        proposalId,
        taskId: validated.taskId,
        workflowRunId: validated.workflowRunId,
        eventId: validated.eventId,
        error: "persist_failed",
      },
      workflowRunId: validated.workflowRunId,
      traceId,
    })
    return { ok: false, reason: "persist_failed" }
  }

  // 5. 写 AuditLog: OPENCLAW_EVENT_INGESTED
  await writeAuditLog({
    actor: "system",
    action: AuditAction.OPENCLAW_EVENT_INGESTED,
    targetType: "ExecutionEvent",
    targetId: validated.eventId,
    detail: `ExecutionEvent 已接收：eventType=${validated.eventType}, status=${validated.status}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: {
      proposalId,
      taskId: validated.taskId,
      workflowRunId: validated.workflowRunId,
      runtimeId: validated.runtimeId,
      eventType: validated.eventType,
      eventStatus: validated.status,
      connectorId: validated.connectorId,
      receiptHash: validated.receiptHash,
    },
    workflowRunId: validated.workflowRunId,
    traceId,
  })

  // 6. 写 ExecutionProposalEvent（生命周期留痕，失败不阻断）
  try {
    await prisma.executionProposalEvent.create({
      data: {
        proposalId,
        workspaceId,
        eventType: `event.ingested.${validated.eventType}`,
        eventPayload: {
          eventId: validated.eventId,
          taskId: validated.taskId,
          workflowRunId: validated.workflowRunId,
          runtimeId: validated.runtimeId,
          eventType: validated.eventType,
          status: validated.status,
          timestamp: validated.timestamp,
          connectorId: validated.connectorId ?? null,
          receiptHash: validated.receiptHash ?? null,
        } as object,
        traceId,
        actor: "openclaw",
      },
    })
  } catch (error) {
    logger.warn(
      "[execution-event-ingest] ExecutionProposalEvent 写入失败（不阻断）",
      { eventId: validated.eventId, proposalId, error },
    )
  }

  // 7. 更新 Proposal 状态投影（根据 event.status）
  const nextProposalStatus = mapEventToProposalStatus(validated.eventType)
  if (nextProposalStatus !== null) {
    try {
      await prisma.executionProposal.updateMany({
        where: {
          proposalId,
          workspaceId,
          // 仅在当前状态允许迁移时更新（避免回退）
          // 例如：completed 不能回退到 running
          status: { notIn: ["completed", "cancelled", "rolled_back"] },
        },
        data: { status: nextProposalStatus },
      })
    } catch (error) {
      logger.warn(
        "[execution-event-ingest] Proposal 状态投影失败（不阻断）",
        { proposalId, nextProposalStatus, error },
      )
    }
  }

  // 8. 更新 Answer execution projection（eventStreamStatus）
  const eventStreamStatus = mapEventToStreamStatus(
    validated.eventType,
    validated.status,
  )
  await updateAnswerExecutionProjection({
    workspaceId,
    answerId: relationCheck.answerId,
    eventStreamStatus,
    taskId: validated.taskId,
    workflowRunId: validated.workflowRunId,
    traceId,
  }).catch((error) => {
    logger.warn(
      "[execution-event-ingest] Answer 投影更新失败（不阻断）",
      { eventId: validated.eventId, error },
    )
  })

  // 9. 如果是终态事件（run.completed/run.failed/run.cancelled），触发 ExecutionSummary 生成
  if (TERMINAL_EVENT_TYPES.has(validated.eventType)) {
    // 异步触发 summary 生成；失败不影响本次 ingest 的成功响应
    // 使用 void + catch 避免未处理的 promise rejection
    void (async () => {
      try {
        // 延迟导入避免潜在循环依赖
        const { generateExecutionSummary } = await import(
          "@/lib/server/execution-summary-service"
        )
        const summaryResult = await generateExecutionSummary({
          workspaceId,
          workflowRunId: validated.workflowRunId,
          taskId: validated.taskId,
          proposalId,
          traceId,
        })
        if (!summaryResult.ok) {
          logger.warn(
            "[execution-event-ingest] ExecutionSummary 生成未成功",
            {
              eventId: validated.eventId,
              workflowRunId: validated.workflowRunId,
              reason: summaryResult.reason,
            },
          )
        }
      } catch (error) {
        logger.error(
          "[execution-event-ingest] ExecutionSummary 生成异常（不阻断 ingest）",
          { eventId: validated.eventId, error },
        )
      }
    })()
  }

  return { ok: true }
}

// ─── 关联校验 ────────────────────────────────────────────────────────────

// discriminated union：ok=true 时 answerId/conversationId 必定存在，便于类型收窄
type ProposalRelationResult =
  | {
      ok: true
      answerId: string
      conversationId: string
    }
  | { ok: false; reason: string }

/**
 * 校验 ExecutionEvent 与 ExecutionProposal 的关联一致性。
 *
 * 校验项：
 * - proposal 必须存在且 workspaceId 匹配
 * - proposal.taskId 必须与 event.taskId 匹配（dispatch 后非空）
 * - proposal.workflowRunId 必须与 event.workflowRunId 匹配
 */
async function verifyProposalRelation(args: {
  workspaceId: string
  proposalId: string
  taskId: string
  workflowRunId: string
}): Promise<ProposalRelationResult> {
  const proposal = await prisma.executionProposal.findUnique({
    where: { proposalId: args.proposalId },
    select: {
      workspaceId: true,
      taskId: true,
      workflowRunId: true,
      answerId: true,
      conversationId: true,
      status: true,
    },
  })

  if (!proposal) {
    return { ok: false, reason: "proposal_not_found" }
  }
  if (proposal.workspaceId !== args.workspaceId) {
    return { ok: false, reason: "workspace_mismatch" }
  }
  if (proposal.taskId !== args.taskId) {
    return { ok: false, reason: "task_id_mismatch" }
  }
  if (proposal.workflowRunId !== args.workflowRunId) {
    return { ok: false, reason: "workflow_run_id_mismatch" }
  }
  return {
    ok: true,
    answerId: proposal.answerId,
    conversationId: proposal.conversationId,
  }
}
