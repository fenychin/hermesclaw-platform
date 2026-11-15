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
    // 跨工作区漂移修复（2026-11-06）：映射按 [channel, chatId] 全局唯一，一旦该 IM 聊天
    // 曾在别的工作区建立过会话，后续在本工作区的消息会一直被写回旧工作区的旧会话
    // （用户在自己的工作区/项目空间看不到任何历史对话）。归属不同时必须重建本工作区会话。
    if (existing.workspaceId !== input.workspaceId) {
      const conversationId = crypto.randomUUID()
      await prisma.conversation.create({
        data: {
          id: conversationId,
          workspaceId: input.workspaceId,
          userId: input.userId,
          title: `IM ${input.channel} · ${input.chatId.slice(0, 14)}`,
        },
      })
      const moved = await prisma.imChatMapping.update({
        where: { id: existing.id },
        data: {
          workspaceId: input.workspaceId,
          bindingId: input.bindingId,
          conversationId,
          projectId: null,
          lastActiveAt: new Date(),
        },
      })
      logger.info("[im/chat-mappings] 跨工作区会话映射已重建", {
        fromWorkspaceId: existing.workspaceId,
        toWorkspaceId: input.workspaceId,
        oldConversationId: existing.conversationId,
        conversationId,
        chatId: input.chatId,
      })
      return { mapping: moved, created: true }
    }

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
  /** 已绑定本工作区的发送者（项目成员直聊时归属到本人；外部客户为 null） */
  senderUserId?: string | null
}

/**
 * 获取或建立「IM 聊天 ↔ 项目会话」映射（渠道账号绑定项目后，消息免 /bind 直路由进项目空间）：
 * - 会话挂 projectId（出现在项目空间的渠道会话面板），userId=null（外部客户）/ 成员 userId
 * - agentAutoReply='always'（客服会话：每条消息都由接待 Agent 即答；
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
    // 工作区/项目漂移（2026-11-06）：同一 IM 聊天曾被别的项目或工作区占用时，
    // 直接复用会把消息继续写进旧项目（本项目的渠道会话面板永远是空的）。
    if (existing.workspaceId !== input.workspaceId || existing.projectId !== input.projectId) {
      const conversationId = await createProjectConversation(input)
      const moved = await prisma.imChatMapping.update({
        where: { id: existing.id },
        data: {
          workspaceId: input.workspaceId,
          projectId: input.projectId,
          conversationId,
          bindingId: `${EXTERNAL_BINDING_PREFIX}${input.channel}:${input.senderId}`,
          lastActiveAt: new Date(),
        },
      })
      logger.info("[im/chat-mappings] 项目会话映射已重建（工作区/项目漂移）", {
        fromWorkspaceId: existing.workspaceId,
        toWorkspaceId: input.workspaceId,
        fromProjectId: existing.projectId,
        toProjectId: input.projectId,
        oldConversationId: existing.conversationId,
        conversationId,
      })
      return { mapping: moved, created: true }
    }
    const updated = await prisma.imChatMapping.update({
      where: { id: existing.id },
      data: { lastActiveAt: new Date(), projectId: input.projectId },
    })
    return { mapping: updated, created: false }
  }

  const conversationId = await createProjectConversation(input)
  try {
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
      senderUserId: input.senderUserId ?? null,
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

/** 建立项目侧会话（外部客户 userId=null；项目成员直聊时归属本人） */
async function createProjectConversation(
  input: GetOrCreateProjectExternalChatInput,
): Promise<string> {
  const conversationId = crypto.randomUUID()
  const displayName = input.senderName?.trim() || `客户${input.senderId.slice(0, 6)}`
  await prisma.conversation.create({
    data: {
      id: conversationId,
      workspaceId: input.workspaceId,
      userId: input.senderUserId ?? null,
      title: (input.senderUserId
        ? `项目会话 ${displayName}`
        : `客服 ${displayName}（${input.channel}）`
      ).slice(0, 60),
      projectId: input.projectId,
      agentAutoReply: "always",
    },
  })
  return conversationId
}

// ─── 2026-11-07：个人入口会话（严禁进入任何项目沙盒）────────────────────────────

/**
 * 获取/建立「IM 聊天 ↔ 个人助手会话」映射。
 *
 * 与 getOrCreateChatMapping 的差别：本函数是**个人入口专用**，并且会主动修复历史遗留：
 * - 映射的 conversation 若带有 projectId（旧版「成员 DM 自动进项目」产物）→ 重建个人会话；
 * - 映射属于其它工作区 → 重建本工作区会话；
 * - 映射当前处于项目上下文（mapping.projectId 非空）→ 视为未选择项目，重建个人会话。
 *
 * 这是「个人 IM 入口与项目沙盒隔离」的服务端最后一道防线：
 * 即使用户在飞书里直接发消息（未执行 /project），也只会落到个人助手会话，
 * 绝不会读写任何项目会话。
 */
export async function getOrCreatePersonalChatMapping(input: {
  workspaceId: string
  bindingId: string
  userId: string
  channel: string
  chatId: string
}): Promise<GetOrCreateChatMappingResult> {
  const existing = await prisma.imChatMapping.findUnique({
    where: { channel_chatId: { channel: input.channel, chatId: input.chatId } },
  })
  if (existing) {
    const conv = await prisma.conversation
      .findUnique({ where: { id: existing.conversationId }, select: { projectId: true } })
      .catch(() => null)
    const isPersonal =
      existing.workspaceId === input.workspaceId &&
      existing.projectId === null &&
      (conv?.projectId ?? null) === null
    if (isPersonal) {
      const updated = await prisma.imChatMapping.update({
        where: { id: existing.id },
        data: { lastActiveAt: new Date(), bindingId: input.bindingId },
      })
      return { mapping: updated, created: false }
    }
    return rebuildPersonalMapping(input, existing.id)
  }
  return rebuildPersonalMapping(input, null)
}

/** 建立全新个人会话并把映射指过去（mappingId 为空时新建映射） */
async function rebuildPersonalMapping(
  input: { workspaceId: string; bindingId: string; userId: string; channel: string; chatId: string },
  mappingId: string | null,
): Promise<GetOrCreateChatMappingResult> {
  const conversationId = crypto.randomUUID()
  await prisma.conversation.create({
    data: {
      id: conversationId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      title: `IM ${input.channel} · 个人助手`,
    },
  })
  if (mappingId) {
    const moved = await prisma.imChatMapping.update({
      where: { id: mappingId },
      data: {
        workspaceId: input.workspaceId,
        bindingId: input.bindingId,
        conversationId,
        projectId: null,
        lastActiveAt: new Date(),
      },
    })
    logger.info("[im/chat-mappings] 已重建个人助手会话（隔离项目沙盒）", {
      fromConversationId: conversationId,
      workspaceId: input.workspaceId,
      chatId: input.chatId,
    })
    return { mapping: moved, created: true }
  }
  const created = await prisma.imChatMapping.create({
    data: {
      workspaceId: input.workspaceId,
      bindingId: input.bindingId,
      channel: input.channel,
      chatId: input.chatId,
      conversationId,
      projectId: null,
    },
  })
  return { mapping: created, created: true }
}
