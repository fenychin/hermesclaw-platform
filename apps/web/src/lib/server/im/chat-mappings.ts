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

// ─── 2026-10-18 M3：项目绑定渠道的外部客户会话映射 ────────────────────────────

/** 外部客户映射的合成 bindingId 约定（无 ImUserBinding 行；字段为普通字符串无 FK 约束） */
export const EXTERNAL_BINDING_PREFIX = "external:"

export interface GetOrCreateProjectExternalChatInput {
  workspaceId: string
  projectId: string
  channel: string
  chatId: string
  senderId: string
  senderName?: string | null
}

/**
 * 获取或建立「外部客户聊天 ↔ 项目客服会话」映射（渠道账号绑定项目后，
 * 未绑定平台的客户消息免 /bind 直路由进项目空间）：
 * - 会话挂 projectId（出现在项目空间），userId=null（非个人私有）
 * - agentAutoReply='always'（客服会话：客户每条消息都由接待 Agent 即答；
 *   真人接管 active 时由 project-chat-agent-service 静默闸拦下）
 * - bindingId 合成约定 external:<channel>:<senderId>（同客户跨聊天不串线）
 */
export async function getOrCreateProjectExternalChatMapping(
  input: GetOrCreateProjectExternalChatInput,
): Promise<GetOrCreateChatMappingResult> {
  const existing = await prisma.imChatMapping.findUnique({
    where: { channel_chatId: { channel: input.channel, chatId: input.chatId } },
  })
  if (existing) {
    const updated = await prisma.imChatMapping.update({
      where: { id: existing.id },
      data: { lastActiveAt: new Date(), projectId: input.projectId },
    })
    return { mapping: updated, created: false }
  }

  const displayName = input.senderName?.trim() || `客户${input.senderId.slice(0, 6)}`
  const conversationId = crypto.randomUUID()
  try {
    await prisma.conversation.create({
      data: {
        id: conversationId,
        workspaceId: input.workspaceId,
        userId: null,
        title: `客服 ${displayName}（${input.channel}）`.slice(0, 60),
        projectId: input.projectId,
        agentAutoReply: "always",
      },
    })
    const mapping = await prisma.imChatMapping.create({
      data: {
        workspaceId: input.workspaceId,
        bindingId: `${EXTERNAL_BINDING_PREFIX}${input.channel}:${input.senderId}`,
        channel: input.channel,
        chatId: input.chatId,
        conversationId,
        projectId: input.projectId,
      },
    })
    logger.info("[im/chat-mappings] 建立项目外部客户会话映射", {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      channel: input.channel,
      chatId: input.chatId,
      senderId: input.senderId,
      conversationId,
    })
    return { mapping, created: true }
  } catch (err) {
    if (isP2002(err)) {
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
