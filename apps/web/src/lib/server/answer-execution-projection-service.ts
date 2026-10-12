/**
 * Answer Execution Projection Service
 *
 * 把执行结果回投到 AnswerViewModel.governance 字段。
 *
 * 三域归属：Hermes（控制面 / 答案治理投影）
 *
 * 职责：
 * - 接收 ExecutionEvent / ActionReceipt / ExecutionSummary 投影信号
 * - 仅更新 AnswerSnapshot.answerViewModel.governance 中的执行相关字段：
 *   eventStreamStatus / receiptCompleteness / taskId / workflowRunId
 * - 不修改回答正文、evidence、quality 等其他字段（OpenClaw 不得直接写 AnswerViewModel）
 * - 写 AuditLog: ANSWER_EXECUTION_PROJECTION_UPDATED
 *
 * 强制约束：
 * - 仅 Hermes 内部调用；不暴露给 OpenClaw / 浏览器
 * - 找不到 AnswerSnapshot 视为 noop（不抛错，不阻断主流程）
 * - governance 字段缺失时回退到合理默认值（不破坏 AnswerViewModel 结构）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ─── 输入类型 ────────────────────────────────────────────────────────────

export interface UpdateAnswerExecutionProjectionInput {
  /** 工作空间 ID（多租户隔离） */
  workspaceId: string
  /** 关联的回答 ID */
  answerId: string
  /** 事件流状态（来自 ExecutionEvent.status 投影） */
  eventStreamStatus?:
    | "not_started"
    | "streaming"
    | "completed"
    | "partial"
    | "failed"
    | "cancelled"
  /** 回执完整性（来自 ActionReceipt 聚合） */
  receiptCompleteness?:
    | "not_applicable"
    | "complete"
    | "partial"
    | "missing"
  /** 关联任务 ID */
  taskId?: string
  /** 关联工作流运行 ID */
  workflowRunId?: string
  /** 端到端追踪 ID（写审计用） */
  traceId: string
}

// ─── governance 字段允许更新的键集合 ────────────────────────────────────────

const UPDATABLE_KEYS = [
  "eventStreamStatus",
  "receiptCompleteness",
  "taskId",
  "workflowRunId",
] as const

type UpdatableKey = (typeof UPDATABLE_KEYS)[number]

void UPDATABLE_KEYS

// ─── 默认值（用于 governance 字段缺失时回退） ───────────────────────────────

const DEFAULT_EVENT_STREAM_STATUS = "not_started" as const
const DEFAULT_RECEIPT_COMPLETENESS = "not_applicable" as const

// ─── 服务实现 ────────────────────────────────────────────────────────────

/**
 * 将执行结果投影到 AnswerSnapshot.answerViewModel.governance。
 *
 * 流程：
 * 1. 查询 AnswerSnapshot by workspaceId + answerId（按 createdAt 降序取最新）
 * 2. 解析 answerViewModel JSON
 * 3. 合并 governance 字段（仅更新入参提供的字段，未提供字段保留原值）
 * 4. 写回 AnswerSnapshot.answerViewModel
 * 5. 写 AuditLog: ANSWER_EXECUTION_PROJECTION_UPDATED
 *
 * 幂等性：多次调用同一投影值不会产生副作用（写覆盖）。
 * 失败策略：找不到 AnswerSnapshot 时只 warn 不抛错；写回失败只 error 不阻断主流程。
 */
export async function updateAnswerExecutionProjection(
  input: UpdateAnswerExecutionProjectionInput,
): Promise<void> {
  const { workspaceId, answerId, traceId } = input

  try {
    // 1. 查询最新 AnswerSnapshot
    const snapshot = await prisma.answerSnapshot.findFirst({
      where: { workspaceId, answerId },
      orderBy: { createdAt: "desc" },
    })

    if (!snapshot) {
      // AnswerSnapshot 不存在视为 noop；不阻断主流程
      logger.warn(
        "[answer-execution-projection] AnswerSnapshot 未找到，跳过投影",
        { workspaceId, answerId, traceId },
      )
      return
    }

    // 2. 解析 answerViewModel JSON
    const vm =
      (snapshot.answerViewModel as Record<string, unknown>) ?? ({} as Record<string, unknown>)
    const existingGovernance =
      (vm.governance as Record<string, unknown> | undefined) ?? {}

    // 3. 合并 governance 字段（仅更新入参提供的字段）
    const nextGovernance: Record<string, unknown> = {
      // 保留原 governance 中其他字段（automationLevel / riskLevel / approvalStatus /
      // auditTraceId / approvalCheckpointId 不在此服务修改）
      ...existingGovernance,
      eventStreamStatus:
        input.eventStreamStatus ??
        (typeof existingGovernance.eventStreamStatus === "string"
          ? existingGovernance.eventStreamStatus
          : DEFAULT_EVENT_STREAM_STATUS),
      receiptCompleteness:
        input.receiptCompleteness ??
        (typeof existingGovernance.receiptCompleteness === "string"
          ? existingGovernance.receiptCompleteness
          : DEFAULT_RECEIPT_COMPLETENESS),
    }

    // taskId / workflowRunId 仅在入参提供时覆盖；未提供则保留原值
    if (input.taskId !== undefined) {
      nextGovernance.taskId = input.taskId
    } else if (existingGovernance.taskId !== undefined) {
      nextGovernance.taskId = existingGovernance.taskId
    }
    if (input.workflowRunId !== undefined) {
      nextGovernance.workflowRunId = input.workflowRunId
    } else if (existingGovernance.workflowRunId !== undefined) {
      nextGovernance.workflowRunId = existingGovernance.workflowRunId
    }

    const nextVm: Record<string, unknown> = {
      ...vm,
      governance: nextGovernance,
    }

    // 4. 写回 AnswerSnapshot.answerViewModel
    await prisma.answerSnapshot.update({
      where: { id: snapshot.id },
      data: {
        answerViewModel: nextVm as object,
      },
    })

    // 仅记录实际变更的字段，便于审计
    const changedFields: UpdatableKey[] = []
    if (input.eventStreamStatus !== undefined) changedFields.push("eventStreamStatus")
    if (input.receiptCompleteness !== undefined) changedFields.push("receiptCompleteness")
    if (input.taskId !== undefined) changedFields.push("taskId")
    if (input.workflowRunId !== undefined) changedFields.push("workflowRunId")

    // 5. 写 AuditLog
    await writeAuditLog({
      actor: "system",
      action: AuditAction.ANSWER_EXECUTION_PROJECTION_UPDATED,
      targetType: "answer",
      targetId: answerId,
      detail: `Answer 执行投影已更新：${changedFields.join(", ") || "noop"}`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: {
        answerId,
        traceId,
        changedFields,
        eventStreamStatus: nextGovernance.eventStreamStatus,
        receiptCompleteness: nextGovernance.receiptCompleteness,
        taskId: nextGovernance.taskId,
        workflowRunId: nextGovernance.workflowRunId,
      },
      workflowRunId: input.workflowRunId,
      traceId,
    })
  } catch (error) {
    // 投影失败不阻断主流程；但治理数据丢失须醒目上报
    logger.error(
      "[answer-execution-projection] 投影写入失败，治理投影已丢失",
      { workspaceId, answerId, traceId, error },
    )
  }
}
