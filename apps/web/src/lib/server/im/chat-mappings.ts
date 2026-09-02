import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

export interface ImChatMappingRecord {
  id: string
  workspaceId: string
  bindingId: string
  channel: string
  chatId: string
  conversationId: string
  projectId: string | null
  lastActiveAt: Date
  createdAt: Date
  updatedAt: Date
}

export interface GetOrCreateChatMappingInput {
  workspaceId: string
  bindingId: string
  userId: string
  channel: string
  chatId: string
}

export interface GetOrCreateChatMappingResult {
  mapping: ImChatMappingRecord
  created: boolean
}

function isP2002(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  )
}

// 获取或建立 IM 聊天 ↔ Conversation 映射；首次触达时创建会话
// （挂到绑定用户的 userId，保持"每个用户只能看到自己对话"的数据主权隔离）
export async function getOrCreateChatMapping(
  input: GetOrCreateChatMappingInput
): Promise<GetOrCreateChatMappingResult> {
  const existing = await prisma.imChatMapping.findUnique({
    where: { channel_chatId: { channel: input.channel, chatId: input.chatId } },
  })

  if (existing) {
    // 同一聊天换绑（如旧绑定被吊销后重新绑定）时刷新归属
    const needsRebind = existing.bindingId !== input.bindingId
    const updated = await prisma.imChatMapping.update({
      where: { id: existing.id },
      data: {
        lastActiveAt: new Date(),
        ...(needsRebind ? { bindingId: input.bindingId } : {}),
      },
    })
    return { mapping: updated, created: false }
  }

  const conversationId = crypto.randomUUID()
  try {
    await prisma.conversation.create({
      data: {
        id: conversationId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        title: `IM ${input.channel} · ${input.chatId.slice(0, 14)}`,
      },
    })
    const mapping = await prisma.imChatMapping.create({
      data: {
        workspaceId: input.workspaceId,
        bindingId: input.bindingId,
        channel: input.channel,
        chatId: input.chatId,
        conversationId,
      },
    })
    logger.info("[im/chat-mappings] 建立 IM 会话映射", {
      workspaceId: input.workspaceId,
      channel: input.channel,
      chatId: input.chatId,
      bindingId: input.bindingId,
      conversationId,
    })
    return { mapping, created: true }
  } catch (err) {
    if (isP2002(err)) {
      // 并发首条消息撞唯一键：复用已存在的映射，回收并发创建的多余会话（仅无消息时）
      const raced = await prisma.imChatMapping.findUnique({
        where: { channel_chatId: { channel: input.channel, chatId: input.chatId } },
      })
      if (raced) {
        await prisma.conversation
          .deleteMany({ where: { id: conversationId, messages: { none: {} } } })
          .catch(() => undefined)
        return { mapping: raced, created: false }
      }
    }
    throw err
  }
}
