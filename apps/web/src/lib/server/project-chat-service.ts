/**
 * 项目空间群聊服务（2026-10-18 M1 项目空间 IM 群聊）
 *
 * 职责：
 * - 项目房间（群聊会话）的获取/懒创建：每个项目一个确定性 ID 的共享会话
 *   （room-<projectId>，userId=null 表示项目共有而非个人私有）
 * - 真人成员发言：写 ConversationMessage（服务端派生 sender）→ 房间 SSE 广播
 *   → 按 agentAutoReply 模式触发 Agent 应答（异步，fire-and-forget）
 * - 房间消息查询（HTTP 兜底轮询 / SSE 断线补偿数据源）
 *
 * 治理对照：
 * - 审计：消息写入走 AuditAction 枚举既有 conversation.message（§6.2.1 已注册动作）
 * - 闸#1 精神（讨论引擎）：Agent 发言不触发其他 Agent —— Agent 回复仅由真人/渠道消息驱动
 * - RBAC：成员校验由 API 层 assertProjectAccess(MEMBER) 把关；服务层再校验一次防御纵深
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { emitProjectRoomEvent, type RoomMessagePayload } from "@/lib/server/project-chat-emitter"

/** 项目房间会话确定性 ID 前缀（room-<projectId>；幂等创建，无需映射表） */
export const PROJECT_ROOM_ID_PREFIX = "room-"

/** 群聊 Agent 应答模式合法值 */
export const AGENT_AUTO_REPLY_MODES = ["off", "mention", "always"] as const
export type AgentAutoReplyMode = (typeof AGENT_AUTO_REPLY_MODES)[number]

/** 房间消息投影（API 返回 + SSE payload 统一形状） */
export interface ProjectRoomMessage extends RoomMessagePayload {}

export class ProjectChatServiceError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

// ============================================================
// 房间管理
// ============================================================

/**
 * 获取或懒创建项目群聊房间会话。
 * 确定性 ID（room-<projectId>）保证幂等：并发首访撞唯一键时复用已存在行。
 */
export async function getOrCreateProjectRoom(
  projectId: string,
  workspaceId: string,
): Promise<{ id: string; agentAutoReply: string; humanTakeoverMode: string }> {
  const roomConversationId = `${PROJECT_ROOM_ID_PREFIX}${projectId}`
  const existing = await prisma.conversation.findUnique({
    where: { id: roomConversationId },
    select: { id: true, agentAutoReply: true, humanTakeoverMode: true },
  })
  if (existing) return existing

  const project = await prisma.project.findFirst({
    where: { id: projectId, workspaceId, deletedAt: null },
    select: { name: true },
  })
  if (!project) throw new ProjectChatServiceError(404, "项目不存在")

  try {
    return await prisma.conversation.create({
      data: {
        id: roomConversationId,
        workspaceId,
        userId: null, // 项目共有房间，不属于任何个人
        title: `项目群聊 · ${project.name.slice(0, 30)}`,
        projectId,
      },
      select: { id: true, agentAutoReply: true, humanTakeoverMode: true },
    })
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      // 并发首访：复用他人刚创建的房间
      const raced = await prisma.conversation.findUnique({
        where: { id: roomConversationId },
        select: { id: true, agentAutoReply: true, humanTakeoverMode: true },
      })
      if (raced) return raced
    }
    throw err
  }
}

// ============================================================
// 发言
// ============================================================

export interface SendProjectChatMessageInput {
  projectId: string
  workspaceId: string
  conversationId: string
  content: string
  /** 真人发送者（服务端派生，不信任客户端） */
  sender: { userId: string; name: string }
  /** 触发 Agent 应答（默认 true；讨论插话等场景可关闭） */
  triggerAgentReply?: boolean
}

export interface SendProjectChatMessageResult {
  message: ProjectRoomMessage
  /** 本次发言触发的 Agent 应答数（异步执行中，仅计数） */
  triggeredAgentReplies: number
}

/**
 * 真人成员在项目会话（群聊房间 / 客服会话）发言。
 *
 * 流程：写入 ConversationMessage（senderUserId + senderName 快照）→ 更新会话活跃时间
 * → 审计（conversation.message）→ SSE 广播 → 按 agentAutoReply 触发 Agent 应答。
 *
 * Agent 应答为 fire-and-forget（与讨论引擎同款），失败仅记日志不影响发言返回。
 */
export async function sendProjectChatMessage(
  input: SendProjectChatMessageInput,
): Promise<SendProjectChatMessageResult> {
  const content = input.content.trim()
  if (!content) throw new ProjectChatServiceError(400, "消息内容不能为空")
  if (content.length > 8000) throw new ProjectChatServiceError(400, "消息内容过长（上限 8000 字符）")

  // 防御纵深：会话必须属于本项目（API 层已做成员校验）
  const conversation = await prisma.conversation.findFirst({
    where: { id: input.conversationId, projectId: input.projectId, workspaceId: input.workspaceId },
    select: { id: true, agentAutoReply: true, humanTakeoverMode: true },
  })
  if (!conversation) throw new ProjectChatServiceError(404, "会话不存在或不属于该项目")

  const messageId = crypto.randomUUID()
  const now = new Date()
  await prisma.conversationMessage.create({
    data: {
      id: messageId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      role: "user",
      content,
      senderUserId: input.sender.userId,
      senderName: input.sender.name,
    },
  })
  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: now },
  })

  const message: ProjectRoomMessage = {
    messageId,
    conversationId: input.conversationId,
    role: "user",
    content,
    senderUserId: input.sender.userId,
    senderAgentId: null,
    senderName: input.sender.name,
    channel: "web",
    createdAt: now.toISOString(),
  }
  broadcastRoomMessage(input.projectId, input.conversationId, input.workspaceId, message)

  void writeAuditLog({
    actor: input.sender.name || input.sender.userId,
    action: AuditAction.CONVERSATION_MESSAGE,
    targetType: "conversation",
    targetId: input.conversationId,
    detail: `项目空间群聊发言（${content.slice(0, 60)}）`,
    riskLevel: "low",
    workspaceId: input.workspaceId,
    contextSnapshot: { projectId: input.projectId, messageId, senderUserId: input.sender.userId },
  }).catch(() => {})

  // ── M4-lite：真人客服接管（pending → active，首个回复者锁定）+ 客户会话出站中继 ──
  // 仅当本会话此前由真人消息触发（非 Agent 回复路径）时执行；失败不阻断发言。
  let triggeredAgentReplies = 0
  if (input.triggerAgentReply !== false) {
    void handleHumanTakeoverAndRelay({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      senderUserId: input.sender.userId,
      senderName: input.sender.name,
      content,
    }).catch((err) => {
      logger.warn("[project-chat] 接管/出站中继失败（不影响发言）", {
        conversationId: input.conversationId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    // Agent 应答触发（闸#1：Agent 消息绝不触发其他 Agent —— 只在真人消息处触发）
    const { maybeDispatchAgentReplies } = await import("@/lib/server/project-chat-agent-service")
    triggeredAgentReplies = await maybeDispatchAgentReplies({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      triggerMessageId: messageId,
      triggerContent: content,
      triggerSenderName: input.sender.name,
    })
  }

  return { message, triggeredAgentReplies }
}

/**
 * M4-lite 接管与出站中继：
 * - 会话 humanTakeoverMode=pending 且真人回复 → active + takeoverByUserId 锁定 +
 *   room.takeover.changed 广播（AI 即刻静默 —— maybeDispatchAgentReplies 的 active 闸）
 * - 客服会话（存在 ImChatMapping）→ 真人回复同步经渠道出站给外部客户
 */
async function handleHumanTakeoverAndRelay(input: {
  projectId: string
  workspaceId: string
  conversationId: string
  senderUserId: string
  senderName: string
  content: string
}): Promise<void> {
  const conv = await prisma.conversation.findUnique({
    where: { id: input.conversationId },
    select: { humanTakeoverMode: true, takeoverByUserId: true },
  })
  if (!conv) return

  if (conv.humanTakeoverMode === "pending") {
    await prisma.conversation.update({
      where: { id: input.conversationId },
      data: { humanTakeoverMode: "active", takeoverByUserId: input.senderUserId, takeoverAt: new Date() },
    })
    emitProjectRoomEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      eventType: "room.takeover.changed",
      projectId: input.projectId,
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      payload: { mode: "active", byUserId: input.senderUserId, reason: `${input.senderName} 已接管` },
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
    logger.info("[project-chat] 真人客服接管激活", {
      conversationId: input.conversationId,
      byUserId: input.senderUserId,
    })
  }

  // 客服会话出站中继：真人回复 → 渠道客户
  const mapping = await prisma.imChatMapping.findFirst({
    where: { conversationId: input.conversationId },
    select: { channel: true, chatId: true },
  })
  if (!mapping) return
  const { sendChannelReply } = await import("@/lib/server/im/outbound")
  const { decryptChannelCredentials } = await import("@/lib/server/im/channel-accounts")
  const account = await prisma.imChannelAccount.findUnique({
    where: { workspaceId_channel: { workspaceId: input.workspaceId, channel: mapping.channel } },
  })
  if (!account) return
  const credentials = await decryptChannelCredentials(account)
  if (!credentials) return
  const sent = await sendChannelReply({
    channel: mapping.channel,
    credentials,
    receiveIdType: "chat_id",
    target: mapping.chatId,
    text: input.content.length > 2000 ? input.content.slice(0, 2000) + "\n\n…（过长已截断）" : input.content,
  })
  if (!sent.ok) {
    logger.warn("[project-chat] 真人回复出站中继失败", {
      conversationId: input.conversationId,
      channel: mapping.channel,
      chatId: mapping.chatId,
      error: sent.error,
    })
  }
}

// ============================================================
// 消息查询（轮询兜底 + SSE 断线补偿）
// ============================================================

/**
 * 列出项目会话消息（按 createdAt 升序）。
 * @param since 可选游标（exclusive）：仅返回 createdAt > since 的消息，供增量轮询/断线补偿
 */
export async function listProjectRoomMessages(
  projectId: string,
  conversationId: string,
  options: { since?: string; limit?: number } = {},
): Promise<ProjectRoomMessage[]> {
  const limit = Math.min(options.limit ?? 100, 200)
  const rows = await prisma.conversationMessage.findMany({
    where: {
      conversationId,
      ...(options.since ? { createdAt: { gt: new Date(options.since) } } : {}),
    },
    orderBy: { createdAt: options.since ? "asc" : "desc" },
    take: options.since ? limit : limit, // desc + take 取最近 N 条，随后 reverse
  })
  const ordered = options.since ? rows : [...rows].reverse()
  return ordered.map(toRoomMessage)
}

/** ConversationMessage 行 → 房间消息投影 */
export function toRoomMessage(row: {
  id: string
  conversationId: string
  role: string
  content: string
  senderUserId: string | null
  senderAgentId: string | null
  senderName: string | null
  createdAt: Date
}): ProjectRoomMessage {
  return {
    messageId: row.id,
    conversationId: row.conversationId,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    senderUserId: row.senderUserId,
    senderAgentId: row.senderAgentId,
    senderName: row.senderName,
    // 外部渠道客户消息：senderUserId/senderAgentId 均空 → 由前端按渠道徽标渲染（M3）
    channel: !row.senderUserId && !row.senderAgentId && row.role === "user" ? "external" : "web",
    createdAt: row.createdAt.toISOString(),
  }
}

/** 广播一条房间消息事件（SSE 无订阅者时为内存 no-op） */
export function broadcastRoomMessage(
  projectId: string,
  conversationId: string,
  workspaceId: string,
  message: ProjectRoomMessage,
): void {
  try {
    emitProjectRoomEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      eventType: "room.message.created",
      projectId,
      conversationId,
      workspaceId,
      payload: message,
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
  } catch (err) {
    logger.warn("[project-chat] 消息广播失败（不影响落库）", {
      conversationId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * 更新会话 Agent 应答模式（群聊设置三档切换）。
 * 仅项目 OWNER / workspace 管理员可改（API 层把关）。
 */
export async function setConversationAutoReplyMode(
  conversationId: string,
  mode: AgentAutoReplyMode,
): Promise<void> {
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { agentAutoReply: mode },
  })
}

/**
 * M4-lite：交还 AI（humanTakeoverMode → none），恢复 Agent 自动应答。
 * @returns false = 会话未处于接管状态（幂等保护，路由层返回 409）
 */
export async function releaseHumanTakeover(
  conversationId: string,
  projectId: string,
  workspaceId: string,
  actorUserId: string,
): Promise<boolean> {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, projectId, workspaceId },
    select: { humanTakeoverMode: true },
  })
  if (!conv || conv.humanTakeoverMode === "none") return false
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      humanTakeoverMode: "none",
      takeoverByUserId: null,
      takeoverAt: null,
      takeoverPendingReason: null,
    },
  })
  emitProjectRoomEvent({
    eventId: `evt-${crypto.randomUUID()}`,
    eventType: "room.takeover.changed",
    projectId,
    conversationId,
    workspaceId,
    payload: { mode: "none", byUserId: actorUserId, reason: "交还 AI 自动应答" },
    timestamp: new Date().toISOString(),
    version: "1.0",
  })
  return true
}
