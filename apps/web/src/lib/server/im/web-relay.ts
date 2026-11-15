/**
 * Web → IM 反向中继（2026-11-07）
 *
 * 场景：用户在飞书发消息 → 会话进「个人助手」→ 用户随后在 Web 端继续对话。
 * Web 端的 assistant 回复此前只落库，飞书侧收不到任何内容（用户截图反馈：
 * 「web端回复信息飞书无法接受」）。本模块在 Web 消息落库后把 assistant 回复
 * 回投到同一 IM 私聊，保证单会话跨端双向可见。
 *
 * 边界（安全）：
 * - 覆盖两类会话：
 *   a) 个人助手会话（conversation.userId 非空）→ 用 personal 入口凭据回投本人；
 *   b) 项目会话（含经「IM渠道」开关进入的项目会话、项目客服会话）→
 *      按 conversation.userId 选择凭据：非空（成员自己）用 personal，
 *      为空（外部客户）用 project_cs；项目会话的**真人**消息由
 *      project-chat-service 的接管中继负责，本模块只补 assistant 回复，避免重复；
 * - 只中继 assistant 消息：user 消息是用户自己在 Web 打的，回投只会重复；
 * - 必须存在 ImChatMapping（无映射的房间会话不走出站）；
 * - 任何失败只记 warn，绝不阻断 Web 端消息落库。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

const RELAY_CHAR_LIMIT = 4000
const TRUNCATE_SUFFIX = "\n\n…（内容过长已截断）"

export async function relayAssistantReplyToIm(input: {
  workspaceId: string
  conversationId: string
  content: string
}): Promise<void> {
  const mapping = await prisma.imChatMapping.findFirst({
    where: { conversationId: input.conversationId },
    select: { channel: true, chatId: true },
  })
  if (!mapping) return

  const conversation = await prisma.conversation.findUnique({
    where: { id: input.conversationId },
    select: { userId: true },
  })
  // 成员自己（userId 非空）→ personal；外部客户会话（userId 为空）→ project_cs
  const relayPurpose = conversation?.userId ? "personal" : "project_cs"

  const account = await prisma.imChannelAccount.findFirst({
    where: {
      workspaceId: input.workspaceId,
      channel: mapping.channel,
      purpose: relayPurpose,
      enabled: true,
    },
    select: { id: true, encryptedCredentials: true },
  })
  if (!account) return

  const { decryptChannelCredentials } = await import("./channel-accounts")
  const credentials = await decryptChannelCredentials(account)
  if (!credentials) return

  const text =
    input.content.length > RELAY_CHAR_LIMIT
      ? input.content.slice(0, RELAY_CHAR_LIMIT - 10) + TRUNCATE_SUFFIX
      : input.content
  if (!text.trim()) return

  const { sendChannelReply } = await import("./outbound")
  const sent = await sendChannelReply({
    channel: mapping.channel,
    credentials,
    receiveIdType: "chat_id",
    target: mapping.chatId,
    text,
  })
  if (!sent.ok) {
    logger.warn("[im/web-relay] Web 端 assistant 回复回投失败", {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      channel: mapping.channel,
      error: sent.error,
    })
    return
  }
  logger.info("[im/web-relay] Web 端 assistant 回复已回投 IM", {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    channel: mapping.channel,
    chatId: mapping.chatId,
  })
}
