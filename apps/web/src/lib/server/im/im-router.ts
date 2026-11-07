import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { BindCodeError, consumeBindCode, type ImBindingSummary } from "./binding-codes"
import { getOrCreateChatMapping, getOrCreateProjectExternalChatMapping } from "./chat-mappings"

const BIND_COMMAND_RE = /^\/bind\s+(\d{6})\s*$/i
const HELP_COMMAND_RE = /^\/(?:help|帮助)\s*$/i
// P3：任务与审批命令（/task、/approve、/reject）
const TASK_COMMAND_RE = /^\/task(?:\s+([\s\S]+))?$/i
const APPROVE_COMMAND_RE = /^\/(?:approve|批准)\s+([A-Za-z0-9_-]+)\s*$/
const REJECT_COMMAND_RE = /^\/(?:reject|拒绝)\s+([A-Za-z0-9_-]+)\s*$/i

const HELP_TEXT = [
  "ORRIX IM 通道命令：",
  "· /bind <6位绑定码> —— 绑定 IM 账号（绑定码在 Web 端生成，10 分钟内有效）",
  "· /task <任务描述> —— 下发任务给 Agent 执行，完成后在此通知结果",
  "· /approve <审批ID> —— 批准待审批任务（/approve acp-xxxx）",
  "· /reject <审批ID> —— 拒绝待审批任务",
  "· /help —— 查看帮助",
].join("\n")

const BIND_PROMPT_TEXT = [
  "你的 IM 账号尚未绑定 ORRIX 用户：",
  "1. 登录 Web 端，在「IM 绑定」页生成 6 位绑定码；",
  "2. 10 分钟内在本会话回复：/bind <绑定码>。",
  "发送 /help 查看可用命令。",
].join("\n")

// P2：chat_routed 的快速 ACK 文案 —— webhook 同步回执仅用于受理告知，
// 真实 Agent 回复由 chat-turn-consumer 异步投递
const CHAT_ACK_TEXT = "🤔 已收到，Agent 正在生成回复…"

// 2026-10-18 M3：项目绑定渠道的外部客户 ACK —— 客服 Agent 即答由项目链路异步投递
const PROJECT_CHAT_ACK_TEXT = "🤖 已收到，智能客服正在处理…（由项目空间 AI 客服接待）"

// P3：task_dispatch / approval_decision 的快速 ACK 文案 ——
// 真实下发/决策结果由对应异步服务回执
const TASK_ACK_TEXT = "📋 任务指令已受理，正在下发…"
const APPROVAL_ACK_TEXT = "📨 审批指令已受理，正在处理…"
const TASK_USAGE_TEXT =
  "用法：/task <任务描述>\n例如：/task 整理本周询盘并生成报价草稿"

export interface RouteInboundInput {
  channel: string
  messageId: string
  chatId: string
  senderId: string
  senderName?: string | null
  msgType: string
  text: string | null
  traceId?: string | null
  /** 2026-10-18 M3：入站渠道账号（含项目绑定信息；webhook/whatsapp-gateway 由管线解析传入） */
  account?: {
    id: string
    workspaceId: string
    projectId: string | null
    agentId: string | null
  } | null
}

export type RouteInboundAction =
  | { kind: "bind_success"; binding: ImBindingSummary; reply: string }
  | { kind: "bind_error"; reply: string }
  | { kind: "bind_prompt"; reply: string }
  | { kind: "help"; reply: string }
  | {
      kind: "chat_routed"
      bindingId: string
      workspaceId: string
      userId: string
      conversationId: string
      chatCreated: boolean
      reply: string
    }
  | {
      /** 2026-10-18 M3：项目绑定渠道的外部客户消息 → 项目客服会话（免 /bind） */
      kind: "project_chat_routed"
      workspaceId: string
      projectId: string
      /** 接待 Agent（渠道账号绑定；空则由项目链路回退解析） */
      agentId: string | null
      conversationId: string
      chatCreated: boolean
      /** 已绑定本工作区的发送者（项目成员直聊时用于消息归属；外部客户为 null） */
      senderUserId?: string | null
      /** 发送者展示名（IM 昵称 / 绑定快照 platformName） */
      senderName?: string | null
      reply: string
    }
  | {
      kind: "task_dispatch"
      bindingId: string
      workspaceId: string
      userId: string
      taskText: string
      reply: string
    }
  | {
      kind: "approval_decision"
      bindingId: string
      workspaceId: string
      userId: string
      checkpointId: string
      decision: "approved" | "rejected"
      reply: string
    }
  | { kind: "command_reply"; reply: string }
  | { kind: "ignored"; reason: string }

// 入站消息分发：/help → 帮助；/bind <code> → 消费绑定码；
// 已绑定 → /task、/approve、/reject 指令派发（异步执行），普通消息建立/复用会话映射
// 并返回 chat_routed（真实回合由 chat-turn-consumer 异步执行）；未绑定 → 绑定引导
export async function routeInboundMessage(
  input: RouteInboundInput
): Promise<RouteInboundAction> {
  const text = (input.text ?? "").trim()

  if (!text) {
    return { kind: "ignored", reason: `非文本消息类型: ${input.msgType || "unknown"}` }
  }

  if (HELP_COMMAND_RE.test(text)) {
    return { kind: "help", reply: HELP_TEXT }
  }

  const codeMatch = BIND_COMMAND_RE.exec(text)
  if (codeMatch) {
    return consumeBindCommand(input, codeMatch[1])
  }

  const binding = await prisma.imUserBinding.findUnique({
    where: {
      channel_platformUserId: { channel: input.channel, platformUserId: input.senderId },
    },
  })

  // 跨工作区隔离（2026-11-06 生产事故根因）：ImUserBinding 的唯一键是
  // [channel, platformUserId] 全平台唯一，同一个 IM 账号在 A 工作区绑定后，
  // 在 B 工作区的渠道账号收到的消息也会命中这条绑定，从而被错误路由进 A 工作区
  // （表现为「消息进了别人的工作区 / 项目空间里收不到消息」）。
  // 入站携带渠道账号时必须按账号所属工作区复核绑定，跨工作区的绑定一律视为未绑定。
  const accountWorkspaceId = input.account?.workspaceId ?? null
  const scopedBinding =
    binding &&
    binding.status === "active" &&
    (!accountWorkspaceId || binding.workspaceId === accountWorkspaceId)
      ? binding
      : null

  if (!scopedBinding) {
    // 2026-10-18 M3：渠道账号绑定了项目空间 → 外部客户免 /bind 直接路由进项目客服会话
    // （智能客服场景：产品用户在 WhatsApp/飞书提问 → 指定 Agent 即答 → 真人随时接管）
    if (input.account?.projectId) {
      const senderName = input.senderName ?? null
      const { mapping, created } = await getOrCreateProjectExternalChatMapping({
        workspaceId: input.account.workspaceId,
        projectId: input.account.projectId,
        channel: input.channel,
        chatId: input.chatId,
        senderId: input.senderId,
        senderName,
      })
      logger.info("[im/im-router] 外部客户消息路由到项目客服会话", {
        channel: input.channel,
        chatId: input.chatId,
        senderId: input.senderId,
        projectId: input.account.projectId,
        conversationId: mapping.conversationId,
        chatCreated: created,
        traceId: input.traceId ?? null,
      })
      return {
        kind: "project_chat_routed",
        workspaceId: input.account.workspaceId,
        projectId: input.account.projectId,
        agentId: input.account.agentId,
        conversationId: mapping.conversationId,
        chatCreated: created,
        senderUserId: null,
        senderName: senderName,
        reply: PROJECT_CHAT_ACK_TEXT,
      }
    }
    logger.info("[im/im-router] 未绑定用户消息，返回绑定引导", {
      channel: input.channel,
      chatId: input.chatId,
      senderId: input.senderId,
      traceId: input.traceId ?? null,
    })
    return { kind: "bind_prompt", reply: BIND_PROMPT_TEXT }
  }

  const bindingUserId = scopedBinding.userId

  // P3：审批指令（在会话映射之前处理，指令型消息不产生对话记录）
  const approveMatch = APPROVE_COMMAND_RE.exec(text)
  if (approveMatch) {
    return {
      kind: "approval_decision",
      bindingId: scopedBinding.id,
      workspaceId: scopedBinding.workspaceId,
      userId: bindingUserId,
      checkpointId: approveMatch[1],
      decision: "approved",
      reply: APPROVAL_ACK_TEXT,
    }
  }

  const rejectMatch = REJECT_COMMAND_RE.exec(text)
  if (rejectMatch) {
    return {
      kind: "approval_decision",
      bindingId: scopedBinding.id,
      workspaceId: scopedBinding.workspaceId,
      userId: bindingUserId,
      checkpointId: rejectMatch[1],
      decision: "rejected",
      reply: APPROVAL_ACK_TEXT,
    }
  }

  // P3：任务下发指令
  const taskMatch = TASK_COMMAND_RE.exec(text)
  if (taskMatch) {
    const taskText = (taskMatch[1] ?? "").trim()
    if (!taskText) {
      return { kind: "command_reply", reply: TASK_USAGE_TEXT }
    }
    return {
      kind: "task_dispatch",
      bindingId: scopedBinding.id,
      workspaceId: scopedBinding.workspaceId,
      userId: bindingUserId,
      taskText,
      reply: TASK_ACK_TEXT,
    }
  }

  // 项目成员直聊（2026-11-06）：渠道账号绑定了项目空间，且发送者是该项目成员时，
  // 消息进入项目会话（项目空间群聊/渠道会话面板可见），而不是落到个人私聊 ——
  // 这是「在项目空间里通过 IM 直接下达指令并查看历史对话」的链路。
  // 非成员（外部客户）走上方的 project_chat_routed 外部客服路径。
  if (input.account?.projectId && accountWorkspaceId) {
    const member = await prisma.projectMember.findFirst({
      where: {
        projectId: input.account.projectId,
        workspaceId: accountWorkspaceId,
        memberType: "USER",
        userId: bindingUserId,
      },
      select: { id: true, role: true },
    })
    if (member) {
      // 展示名优先取 IM 侧昵称；飞书事件不带昵称，回退绑定时记录的 platformName
      const senderName = input.senderName ?? scopedBinding.platformName ?? null
      const { mapping, created } = await getOrCreateProjectExternalChatMapping({
        workspaceId: accountWorkspaceId,
        projectId: input.account.projectId,
        channel: input.channel,
        chatId: input.chatId,
        senderId: input.senderId,
        senderName,
        senderUserId: bindingUserId,
      })
      logger.info("[im/im-router] 项目成员消息路由到项目会话", {
        channel: input.channel,
        chatId: input.chatId,
        senderId: input.senderId,
        userId: bindingUserId,
        projectId: input.account.projectId,
        conversationId: mapping.conversationId,
        chatCreated: created,
        traceId: input.traceId ?? null,
      })
      return {
        kind: "project_chat_routed",
        workspaceId: accountWorkspaceId,
        projectId: input.account.projectId,
        agentId: input.account.agentId,
        conversationId: mapping.conversationId,
        chatCreated: created,
        senderUserId: bindingUserId,
        senderName,
        reply: PROJECT_CHAT_ACK_TEXT,
      }
    }
  }

  const { mapping, created } = await getOrCreateChatMapping({
    workspaceId: scopedBinding.workspaceId,
    bindingId: scopedBinding.id,
    userId: bindingUserId,
    channel: input.channel,
    chatId: input.chatId,
  })
  logger.info("[im/im-router] 消息已路由到会话", {
    channel: input.channel,
    chatId: input.chatId,
    bindingId: scopedBinding.id,
    conversationId: mapping.conversationId,
    chatCreated: created,
    traceId: input.traceId ?? null,
  })
  return {
    kind: "chat_routed",
    bindingId: scopedBinding.id,
    workspaceId: scopedBinding.workspaceId,
    userId: bindingUserId,
    conversationId: mapping.conversationId,
    chatCreated: created,
    reply: CHAT_ACK_TEXT,
  }
}

async function consumeBindCommand(
  input: RouteInboundInput,
  code: string
): Promise<RouteInboundAction> {
  try {
    const binding = await consumeBindCode({
      channel: input.channel,
      platformUserId: input.senderId,
      platformName: input.senderName ?? null,
      code,
    })
    // 绑定成功即建立会话映射，保证下一条普通消息直接进入对话链路
    await getOrCreateChatMapping({
      workspaceId: binding.workspaceId,
      bindingId: binding.id,
      userId: binding.userId,
      channel: input.channel,
      chatId: input.chatId,
    })
    logger.info("[im/im-router] /bind 绑定成功", {
      channel: input.channel,
      senderId: input.senderId,
      bindingId: binding.id,
      chatId: input.chatId,
      traceId: input.traceId ?? null,
    })
    return {
      kind: "bind_success",
      binding,
      reply: "✅ 绑定成功！现在可以直接发送消息与 Agent 对话。",
    }
  } catch (err) {
    if (err instanceof BindCodeError) {
      logger.warn("[im/im-router] /bind 绑定失败", {
        channel: input.channel,
        senderId: input.senderId,
        code: err.code,
        traceId: input.traceId ?? null,
      })
      return { kind: "bind_error", reply: err.message }
    }
    throw err
  }
}
