/**
 * B8：可靠性服务 —— 事务性 outbox / 死信任务
 *
 * 用途：
 *   - `enqueueOutbox`：业务写入成功后投递事件（安装完成、审计转发等），
 *     异步消费者按批领取；发送失败重试，超过上限进入 `DeadLetterJob`。
 *   - 死信：`addDeadLetter` / `resolveDeadLetter` / `listOpenDeadLetters`。
 *
 * 设计：依赖以参数注入（测试可传 fake db）；生产默认使用底座 Prisma Client。
 * 说明：本批先提供服务化能力并在包安装成功后接线；批量消费者（cron/worker）
 * 在 B9 验收批接入调度。
 */
import { prisma } from "@/lib/prisma"

interface OutboxDb {
  operationOutbox: {
    create: (args: unknown) => Promise<unknown>
    findMany: (args: unknown) => Promise<unknown[]>
    update: (args: unknown) => Promise<unknown>
  }
  deadLetterJob: {
    create: (args: unknown) => Promise<unknown>
    findMany: (args: unknown) => Promise<unknown[]>
    update: (args: unknown) => Promise<unknown>
  }
}

export interface ReliabilityDeps {
  db?: OutboxDb
}

export interface EnqueueOutboxInput {
  workspaceId: string
  eventType: string
  aggregateType: string
  aggregateId: string
  payload: Record<string, unknown>
}

export const OUTBOX_MAX_ATTEMPTS = 5

function dbOf(deps: ReliabilityDeps): OutboxDb {
  return deps.db ?? (prisma as unknown as OutboxDb)
}

export async function enqueueOutbox(
  input: EnqueueOutboxInput,
  deps: ReliabilityDeps = {},
): Promise<void> {
  await dbOf(deps).operationOutbox.create({
    data: {
      workspaceId: input.workspaceId,
      eventType: input.eventType,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload: input.payload,
      status: "pending",
    },
  })
}

/** 领取到期待发送的 outbox 事件（轻量消费者用）。 */
export async function claimDueOutboxEvents(
  options: { limit?: number; now?: Date } = {},
  deps: ReliabilityDeps = {},
): Promise<unknown[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500)
  const now = options.now ?? new Date()
  return dbOf(deps).operationOutbox.findMany({
    where: {
      status: "pending",
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  })
}

export async function markOutboxSent(id: string, deps: ReliabilityDeps = {}): Promise<void> {
  await dbOf(deps).operationOutbox.update({
    where: { id },
    data: { status: "sent", sentAt: new Date(), lastError: null },
  })
}

/**
 * 标记发送失败：attempts+1；达到上限 → status=dead 并写入 DeadLetterJob。
 * 返回是否已进入死信。
 */
export async function markOutboxFailed(
  input: { id: string; workspaceId: string; eventType: string; aggregateId: string; payload: unknown; error: string; attempts: number; nextRetryAt?: Date | null },
  deps: ReliabilityDeps = {},
): Promise<{ deadLettered: boolean }> {
  const db = dbOf(deps)
  const attempts = input.attempts + 1
  if (attempts >= OUTBOX_MAX_ATTEMPTS) {
    await db.operationOutbox.update({
      where: { id: input.id },
      data: { status: "dead", attempts, lastError: input.error },
    })
    await db.deadLetterJob.create({
      data: {
        workspaceId: input.workspaceId,
        kind: "outbox",
        payload: {
          outboxId: input.id,
          eventType: input.eventType,
          aggregateId: input.aggregateId,
          payload: input.payload,
          lastError: input.error,
        },
        error: input.error,
        attempts,
        status: "open",
      },
    })
    return { deadLettered: true }
  }
  await db.operationOutbox.update({
    where: { id: input.id },
    data: { status: "pending", attempts, lastError: input.error, nextRetryAt: input.nextRetryAt ?? null },
  })
  return { deadLettered: false }
}

export async function addDeadLetter(
  input: { workspaceId: string; kind: string; payload: Record<string, unknown>; error: string; attempts?: number },
  deps: ReliabilityDeps = {},
): Promise<void> {
  await dbOf(deps).deadLetterJob.create({
    data: {
      workspaceId: input.workspaceId,
      kind: input.kind,
      payload: input.payload,
      error: input.error,
      attempts: input.attempts ?? 1,
      status: "open",
    },
  })
}

export async function listOpenDeadLetters(
  options: { workspaceId: string; limit?: number },
  deps: ReliabilityDeps = {},
): Promise<unknown[]> {
  return dbOf(deps).deadLetterJob.findMany({
    where: { workspaceId: options.workspaceId, status: "open" },
    orderBy: { createdAt: "asc" },
    take: Math.min(Math.max(options.limit ?? 50, 1), 200),
  })
}

export async function resolveDeadLetter(
  input: { workspaceId: string; id: string; resolvedBy: string },
  deps: ReliabilityDeps = {},
): Promise<void> {
  await dbOf(deps).deadLetterJob.update({
    where: { id: input.id },
    data: { status: "resolved", resolvedAt: new Date(), resolvedBy: input.resolvedBy },
  })
}
