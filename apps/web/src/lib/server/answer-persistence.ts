/**
 * Answer Persistence Service —— 回答快照持久化与幂等重放
 *
 * 落地 HermesClaw V3 第 2 批「服务端保存结构化回答快照与可追踪审计」。
 * 域：Hermes（Answer Composition 控制内核）。
 *
 * 职责：
 * 1. 将通过 Zod 校验的 AnswerViewModel 持久化到 AnswerSnapshot 表
 * 2. 基于 requestId 查询已有快照（幂等重放 / SSE 中断恢复）
 * 3. 写 answer.idempotency.replayed 审计（命中已有快照时）
 *
 * 禁止：
 * - 持久化未经 Zod 校验的 AnswerViewModel
 * - 持久化伪造的 taskId / workflowRunId / ActionReceipt
 * - 查询时跨 workspace 访问
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import {
  AnswerViewModelSchema,
  AuditAction,
  type AnswerViewModel,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 持久化记录 Schema
// ============================================================

/**
 * 回答快照持久化记录（对应 Prisma AnswerSnapshot model）。
 *
 * answerViewModel 字段为完整 AnswerViewModel JSON（已通过 Zod 校验）。
 */
export const AnswerPersistenceRecordSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  answerId: z.string().min(1),
  conversationId: z.string().min(1),
  messageId: z.string().min(1),
  requestId: z.string().min(1),
  traceId: z.string().min(1),
  status: z.string().min(1),
  answerViewModel: AnswerViewModelSchema,
  createdAt: z.string().datetime({ offset: true }),
  completedAt: z.string().datetime({ offset: true }).nullable().optional(),
})
export type AnswerPersistenceRecord = z.infer<
  typeof AnswerPersistenceRecordSchema
>

// ============================================================
// 持久化：保存回答快照
// ============================================================

/**
 * 持久化回答快照到 AnswerSnapshot 表。
 *
 * - requestId 唯一约束：同一 requestId 只能有一条快照
 * - 若已存在（幂等命中），返回已有记录（不覆盖）
 * - answerViewModel 必须已通过 AnswerViewModelSchema 校验
 *
 * @returns 持久化记录（新建或已有）
 */
export async function persistAnswerSnapshot(input: {
  workspaceId: string
  answerId: string
  conversationId: string
  messageId: string
  requestId: string
  traceId: string
  answer: AnswerViewModel
  actor: string
}): Promise<AnswerPersistenceRecord> {
  const {
    workspaceId,
    answerId,
    conversationId,
    messageId,
    requestId,
    traceId,
    answer,
    actor,
  } = input

  // ─── 1. 再次校验 AnswerViewModel（防御性） ───
  const parseResult = AnswerViewModelSchema.safeParse(answer)
  if (!parseResult.success) {
    logger.error(
      "[answer-persistence] AnswerViewModel 校验失败，拒绝持久化",
      {
        answerId,
        traceId,
        requestId,
        errors: parseResult.error.issues.map((i) => ({
          path: i.path,
          message: i.message,
        })),
      },
    )
    throw new Error("AnswerViewModel 校验失败，拒绝持久化")
  }

  // ─── 2. 尝试查询已有快照（幂等） ───
  const existing = await findAnswerSnapshotByRequestId(requestId, workspaceId)
  if (existing) {
    // 幂等命中：写 answer.idempotency.replayed 审计，返回已有记录
    await writeIdempotencyReplayedAudit({
      actor,
      workspaceId,
      answerId: existing.answerId,
      traceId: existing.traceId,
      conversationId: existing.conversationId,
      messageId: existing.messageId,
      requestId,
      status: existing.status,
    })

    logger.info("[answer-persistence] 幂等重放：requestId 已有快照", {
      requestId,
      answerId: existing.answerId,
      traceId: existing.traceId,
    })

    return existing
  }

  // ─── 3. 新建快照 ───
  const now = new Date()
  const completedAt =
    answer.status === "streaming" || answer.status === "cancelled"
      ? null
      : now

  try {
    const row = await prisma.answerSnapshot.create({
      data: {
        workspaceId,
        answerId,
        conversationId,
        messageId,
        requestId,
        traceId,
        status: answer.status,
        answerViewModel: answer as unknown as Prisma.InputJsonValue,
        completedAt,
      },
    })

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      answerId: row.answerId,
      conversationId: row.conversationId,
      messageId: row.messageId,
      requestId: row.requestId,
      traceId: row.traceId,
      status: row.status,
      answerViewModel: row.answerViewModel as unknown as AnswerViewModel,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    }
  } catch (error) {
    // 可能是并发请求导致的唯一约束冲突
    logger.error("[answer-persistence] 快照写入失败", {
      answerId,
      traceId,
      requestId,
      error: error instanceof Error ? error.message : "未知错误",
    })

    // 尝试回读（可能是并发写入已成功）
    const fallback = await findAnswerSnapshotByRequestId(requestId, workspaceId)
    if (fallback) {
      await writeIdempotencyReplayedAudit({
        actor,
        workspaceId,
        answerId: fallback.answerId,
        traceId: fallback.traceId,
        conversationId: fallback.conversationId,
        messageId: fallback.messageId,
        requestId,
        status: fallback.status,
      })
      return fallback
    }

    throw error
  }
}

// ============================================================
// 查询：基于 requestId 获取快照
// ============================================================

/**
 * 基于 requestId 查询已有回答快照。
 *
 * - workspaceId 隔离：不返回跨 workspace 的快照
 * - 返回 null 表示无已有快照
 *
 * @param requestId 客户端幂等键
 * @param workspaceId 服务端 WorkspaceContext 获取的 workspaceId
 */
export async function findAnswerSnapshotByRequestId(
  requestId: string,
  workspaceId: string,
): Promise<AnswerPersistenceRecord | null> {
  try {
    const row = await prisma.answerSnapshot.findUnique({
      where: {
        requestId,
      },
    })

    // workspaceId 隔离校验
    if (!row || row.workspaceId !== workspaceId) {
      return null
    }

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      answerId: row.answerId,
      conversationId: row.conversationId,
      messageId: row.messageId,
      requestId: row.requestId,
      traceId: row.traceId,
      status: row.status,
      answerViewModel: row.answerViewModel as unknown as AnswerViewModel,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    }
  } catch (error) {
    logger.error("[answer-persistence] 快照查询失败", {
      requestId,
      workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return null
  }
}

// ============================================================
// 审计：幂等重放
// ============================================================

/**
 * 写 answer.idempotency.replayed 审计。
 *
 * 当 requestId 命中已有快照时记录，不泄露完整用户输入。
 */
async function writeIdempotencyReplayedAudit(input: {
  actor: string
  workspaceId: string
  answerId: string
  traceId: string
  conversationId: string
  messageId: string
  requestId: string
  status: string
}): Promise<void> {
  try {
    await writeAuditLog({
      actor: input.actor,
      action: AuditAction.ANSWER_IDEMPOTENCY_REPLAYED,
      targetType: "answer",
      targetId: input.answerId,
      workspaceId: input.workspaceId,
      traceId: input.traceId,
      riskLevel: "low",
      contextSnapshot: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        requestId: input.requestId,
        status: input.status,
        replayed: true,
      },
    })
  } catch (error) {
    logger.error("[answer-persistence] 幂等重放审计写入失败", {
      answerId: input.answerId,
      traceId: input.traceId,
      requestId: input.requestId,
      error: error instanceof Error ? error.message : "未知错误",
    })
  }
}
