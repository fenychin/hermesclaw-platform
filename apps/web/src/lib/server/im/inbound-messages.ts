import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

export interface ImInboundRecord {
  id: string
  channel: string
  messageId: string
  chatId: string
  senderId: string
  msgType: string
  text: string | null
  status: string
  retryCount: number
  lastError: string | null
  traceId: string | null
  accountId: string | null
  processedAt: Date | null
  createdAt: Date
}

export interface EnqueueInboundInput {
  channel: string
  messageId: string
  chatId: string
  senderId: string
  msgType?: string
  text?: string | null
  traceId?: string | null
  accountId?: string | null
}

export interface EnqueueInboundResult {
  message: ImInboundRecord
  deduplicated: boolean
}

function isP2002(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  )
}

// 入队（幂等）：channel+messageId 唯一约束去重，平台重推不会重复消费
export async function enqueueInboundMessage(
  input: EnqueueInboundInput
): Promise<EnqueueInboundResult> {
  try {
    const created = await prisma.imInboundMessage.create({
      data: {
        channel: input.channel,
        messageId: input.messageId,
        chatId: input.chatId,
        senderId: input.senderId,
        msgType: input.msgType || "text",
        text: input.text ?? null,
        traceId: input.traceId ?? null,
        accountId: input.accountId ?? null,
      },
    })
    logger.info("[im/inbound-messages] 入站消息已入队", {
      channel: input.channel,
      messageId: input.messageId,
      chatId: input.chatId,
      inboundId: created.id,
      traceId: input.traceId ?? null,
    })
    return { message: created, deduplicated: false }
  } catch (err) {
    if (isP2002(err)) {
      const existing = await prisma.imInboundMessage.findUnique({
        where: {
          channel_messageId: { channel: input.channel, messageId: input.messageId },
        },
      })
      if (existing) {
        logger.info("[im/inbound-messages] 入站消息重复投递，跳过入队", {
          channel: input.channel,
          messageId: input.messageId,
          existingStatus: existing.status,
        })
        return { message: existing, deduplicated: true }
      }
    }
    throw err
  }
}

export async function markInboundProcessing(id: string): Promise<boolean> {
  const result = await prisma.imInboundMessage.updateMany({
    where: { id, status: "queued" },
    data: { status: "processing" },
  })
  return result.count > 0
}

export async function completeInboundMessage(id: string): Promise<void> {
  await prisma.imInboundMessage.updateMany({
    where: { id },
    data: { status: "done", lastError: null, processedAt: new Date() },
  })
}

export async function failInboundMessage(id: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  await prisma.imInboundMessage.updateMany({
    where: { id },
    data: {
      status: "failed",
      lastError: message.slice(0, 2000),
      retryCount: { increment: 1 },
      processedAt: new Date(),
    },
  })
}

export async function skipInboundMessage(id: string, reason: string): Promise<void> {
  await prisma.imInboundMessage.updateMany({
    where: { id },
    data: {
      status: "skipped",
      lastError: reason.slice(0, 2000),
      processedAt: new Date(),
    },
  })
}

// P5 兜底：僵死消息回收。
// 消费器（chat-turn/task-dispatch/approval）均为「单次业务动作完成即回写」，
// 正常最长周期是 LLM 对话回合（分钟级）；进程崩溃/重启会让 processing 永久挂起。
// 阈值 30 分钟远超正常回写周期，杜绝误杀在途消息。命中 @@index([status, createdAt])。
const STALE_PROCESSING_THRESHOLD_MS = 30 * 60 * 1000

export async function reclaimStaleInboundMessages(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PROCESSING_THRESHOLD_MS)
  const result = await prisma.imInboundMessage.updateMany({
    where: { status: "processing", createdAt: { lt: cutoff } },
    data: {
      status: "failed",
      lastError: "僵死回收：processing 超过 30 分钟未回写终态（消费器可能崩溃/重启）",
      processedAt: new Date(),
    },
  })
  if (result.count > 0) {
    logger.warn("[im/inbound-messages] 回收僵死 processing 消息", { count: result.count })
  }
  return result.count
}

export async function listRecentInboundMessages(filter: {
  accountId?: string
  chatId?: string
  status?: string
  limit?: number
}): Promise<ImInboundRecord[]> {
  return prisma.imInboundMessage.findMany({
    where: {
      ...(filter.accountId ? { accountId: filter.accountId } : {}),
      ...(filter.chatId ? { chatId: filter.chatId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(filter.limit ?? 50, 1), 200),
  })
}
