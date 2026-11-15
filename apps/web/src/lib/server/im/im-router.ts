import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { BindCodeError, consumeBindCode, type ImBindingSummary } from "./binding-codes"
import {
  getOrCreatePersonalChatMapping,
  getOrCreateProjectExternalChatMapping,
} from "./chat-mappings"

const BIND_COMMAND_RE = /^\/bind\s+(\d{6})\s*$/i
const HELP_COMMAND_RE = /^\/(?:help|帮助)\s*$/i
// P3：任务与审批命令（/task、/approve、/reject）
const TASK_COMMAND_RE = /^\/task(?:\s+([\s\S]+))?$/i
const APPROVE_COMMAND_RE = /^\/(?:approve|批准)\s+([A-Za-z0-9_-]+)\s*$/
const REJECT_COMMAND_RE = /^\/(?:reject|拒绝)\s+([A-Za-z0-9_-]+)\s*$/i
// 2026-11-07 入口隔离：个人入口的项目上下文切换
const PROJECTS_COMMAND_RE = /^\/(?:projects|项目列表)(?:\s+[\s\S]*)?$/i
const PROJECT_COMMAND_RE = /^\/(?:project|项目)\s+([\s\S]+?)\s*$/i
const PERSONAL_COMMAND_RE = /^\/(?:personal|退出项目|个人)\s*$/i

const HELP_TEXT = [
  "ORRIX IM 通道命令：",
  "· /bind <6位绑定码> —— 绑定 IM 账号（绑定码在 Web 端生成，10 分钟内有效）",
  "· /projects —— 列出我参与的项目（每个项目是独立数据沙盒）",
  "· /project <编号|项目名称> —— 进入指定项目，之后的对话只作用于该项目",
  "· /personal —— 退出项目，回到个人助手（定时任务通知始终走个人入口）",
  "· /task <任务描述> —— 下发任务给 Agent 执行，完成后在此通知结果",
  "· /approve <审批ID> —— 批准待审批任务（/approve acp-xxxx）",
  "· /reject <审批ID> —— 拒绝待审批任务",
  "· /help —— 查看帮助",
].join("\n")

const BIND_PROMPT_TEXT = [
  "你的 IM 账号尚未绑定 ORRIX 用户：",
  "1. 登录 Web 端 →「设置 → IM 渠道 → 我的 IM 绑定」，生成 6 位绑定码；",
  "2. 10 分钟内在本会话回复：/bind <绑定码>。",
  "发送 /help 查看可用命令。",
].join("\n")

/** Discord 斜杠命令的绑定语法（/bind code:123456），文本命令不适用 */
const BIND_PROMPT_TEXT_DISCORD = [
  "你的 Discord 账号尚未绑定 ORRIX 用户：",
  "1. 登录 Web 端 →「设置 → IM 渠道 → 我的 IM 绑定」，生成 6 位绑定码；",
  "2. 10 分钟内使用斜杠命令：/bind code:<绑定码>。",
  "发送 /help 查看可用命令。",
].join("\n")

/**
 * Slack 的 `/` 前缀被平台保留为 Slash Command（未注册会被 Slack 直接拦截，
 * 根本到不了 Events API）。Slack 个人入口改用 `!` 前缀普通消息，
 * 路由层统一翻译为内部 `/` 命令。
 */
const BIND_PROMPT_TEXT_SLACK = [
  "你的 Slack 账号尚未绑定 ORRIX 用户：",
  "1. 登录 Web 端 →「设置 → IM 渠道 → 我的 IM 绑定」，生成 6 位绑定码；",
  "2. 10 分钟内在本会话回复：!bind <绑定码>（普通消息，不是斜杠命令）。",
  "发送 !help 查看可用命令。",
].join("\n")

function bindPromptFor(channel: string): string {
  if (channel === "discord") return BIND_PROMPT_TEXT_DISCORD
  if (channel === "slack") return BIND_PROMPT_TEXT_SLACK
  return BIND_PROMPT_TEXT
}

function helpTextFor(channel: string): string {
  if (channel === "discord") {
    return HELP_TEXT.replace("/bind <6位绑定码>", "/bind code:<6位绑定码>")
  }
  if (channel === "slack") {
    return HELP_TEXT.replace(/· \//g, "· !").replace("发送 /help", "发送 !help")
  }
  return HELP_TEXT
}

// P2：chat_routed 的快速 ACK 文案 —— webhook 同步回执仅用于受理告知，
// 真实 Agent 回复由 chat-turn-consumer 异步投递
const CHAT_ACK_TEXT = "🤔 已收到，Agent 正在生成回复…"

// 2026-10-18 M3：项目渠道的 ACK —— 真实应答由项目链路异步投递
const PROJECT_CHAT_ACK_TEXT = "🤖 已收到，正在项目空间内处理…"

// P3：task_dispatch / approval_decision 的快速 ACK 文案 ——
// 真实下发/决策结果由对应异步服务回执
const TASK_ACK_TEXT = "📋 任务指令已受理，正在下发…"
const APPROVAL_ACK_TEXT = "📨 审批指令已受理，正在处理…"
const TASK_USAGE_TEXT =
  "用法：/task <任务描述>\n例如：/task 整理本周询盘并生成报价草稿"

const CS_UNBOUND_TEXT =
  "该客服渠道尚未绑定项目空间。请项目负责人在「项目空间 → 智能客服渠道」中完成绑定后再使用。"

/**
 * 渠道用途（与 ImChannelAccount.purpose 对齐）：
 * - personal   ：用户个人入口（定时任务 + 个人助手 + 经 /project 选择的单个项目上下文）
 * - project_cs ：项目智能客服入口（外部客户；严禁进入个人会话）
 */
export type RouteChannelPurpose = "personal" | "project_cs"

export interface RouteInboundInput {
  channel: string
  messageId: string
  chatId: string
  senderId: string
  senderName?: string | null
  msgType: string
  text: string | null
  traceId?: string | null
  /** 入站渠道账号（含用途与项目绑定；webhook/whatsapp-gateway 由管线解析传入） */
  account?: {
    id: string
    workspaceId: string
    purpose: string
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
      /** 项目会话消息（客服入口的外部客户 / 个人入口经 /project 进入的项目上下文） */
      kind: "project_chat_routed"
      workspaceId: string
      projectId: string
      /** 接待 Agent（客服入口绑定；个人入口为 null，由项目链路解析） */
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

function channelPurpose(account: RouteInboundInput["account"]): RouteChannelPurpose {
  return account?.purpose === "project_cs" ? "project_cs" : "personal"
}

/**
 * 入站消息分发（2026-11-07 入口隔离版）
 *
 * 个人入口（personal）：
 *   /help、/bind、/projects、/project <n|name>、/personal、/task、/approve、/reject
 *   普通消息 → 当前上下文为项目则由 ProjectMember 授权后进入该项目会话；
 *             否则一律进入**个人助手会话**（绝不自动进入任何项目沙盒）。
 *
 * 项目客服入口（project_cs）：
 *   不参与个人绑定/个人指令；所有文本消息 → 该项目客服会话（外部客户语义）。
 */
export async function routeInboundMessage(
  input: RouteInboundInput
): Promise<RouteInboundAction> {
  const rawText = (input.text ?? "").trim()
  // Slack：`!bind 123456` → `/bind 123456`（平台保留 `/` 前缀给 Slash Command）
  const text =
    input.channel === "slack" && rawText.startsWith("!")
      ? `/${rawText.slice(1).trim()}`
      : rawText

  if (!text) {
    return { kind: "ignored", reason: `非文本消息类型: ${input.msgType || "unknown"}` }
  }

  const purpose = channelPurpose(input.account)

  // ── 项目客服入口：完全独立的授权域 ──
  if (purpose === "project_cs") {
    if (BIND_COMMAND_RE.test(text)) {
      return { kind: "command_reply", reply: "客服入口不支持绑定个人账号；如需个人助手请使用个人入口应用。" }
    }
    return routeProjectCustomerService(input)
  }

  // ── 个人入口 ──
  if (HELP_COMMAND_RE.test(text)) {
    return { kind: "help", reply: helpTextFor(input.channel) }
  }

  const codeMatch = BIND_COMMAND_RE.exec(text)
  if (codeMatch) {
    return consumeBindCommand(input, codeMatch[1])
  }

  const accountWorkspaceId = input.account?.workspaceId ?? null
  const binding = await prisma.imUserBinding.findUnique({
    where: {
      channel_platformUserId: { channel: input.channel, platformUserId: input.senderId },
    },
  })
  // 跨工作区隔离：绑定必须与入站渠道账号同工作区才生效
  const scopedBinding =
    binding && binding.status === "active" && (!accountWorkspaceId || binding.workspaceId === accountWorkspaceId)
      ? binding
      : null

  if (!scopedBinding) {
    logger.info("[im/im-router] 未绑定用户消息（个人入口），返回绑定引导", {
      channel: input.channel,
      chatId: input.chatId,
      senderId: input.senderId,
      traceId: input.traceId ?? null,
    })
    return { kind: "bind_prompt", reply: bindPromptFor(input.channel) }
  }

  // P3：审批指令（在会话映射之前处理，指令型消息不产生对话记录）
  const approveMatch = APPROVE_COMMAND_RE.exec(text)
  if (approveMatch) {
    return {
      kind: "approval_decision",
      bindingId: scopedBinding.id,
      workspaceId: scopedBinding.workspaceId,
      userId: scopedBinding.userId,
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
      userId: scopedBinding.userId,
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
      userId: scopedBinding.userId,
      taskText,
      reply: TASK_ACK_TEXT,
    }
  }

  // ── 项目上下文指令（个人入口）──
  if (PROJECTS_COMMAND_RE.test(text)) {
    return listProjectsReply(scopedBinding)
  }
  const projectMatch = PROJECT_COMMAND_RE.exec(text)
  if (projectMatch) {
    return switchProject(scopedBinding, input, projectMatch[1])
  }
  if (PERSONAL_COMMAND_RE.test(text)) {
    return resetToPersonal(scopedBinding, input)
  }

  // ── 普通消息：按当前映射的项目上下文授权路由 ──
  return routePersonalMessage(scopedBinding, input)
}

/**
 * 项目客服入口：外部客户 → 项目客服会话。
 *
 * 安全边界：
 * - 绝不查询/使用 ImUserBinding，外部客户不会获得任何平台身份；
 * - 渠道未绑定项目 → 直接拒绝（不猜测项目、不落任何项目数据）；
 * - 已绑定平台的用户若通过客服入口发消息，仍按外部客户处理（个人会话不可达）。
 */
async function routeProjectCustomerService(
  input: RouteInboundInput
): Promise<RouteInboundAction> {
  if (!input.account?.projectId) {
    return { kind: "command_reply", reply: CS_UNBOUND_TEXT }
  }
  const { mapping, created } = await getOrCreateProjectExternalChatMapping({
    workspaceId: input.account.workspaceId,
    projectId: input.account.projectId,
    channel: input.channel,
    chatId: input.chatId,
    senderId: input.senderId,
    senderName: input.senderName ?? null,
  })
  logger.info("[im/im-router] 客服入口消息路由到项目客服会话", {
    channel: input.channel,
    chatId: input.chatId,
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
    senderName: input.senderName ?? null,
    reply: PROJECT_CHAT_ACK_TEXT,
  }
}

/** 列出我作为 ProjectMember 的项目（个人入口） */
async function listMemberProjects(binding: { workspaceId: string; userId: string }) {
  const memberships = await prisma.projectMember.findMany({
    where: { workspaceId: binding.workspaceId, memberType: "USER", userId: binding.userId },
    select: { projectId: true, role: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  })
  if (memberships.length === 0) return []
  const projects = await prisma.project.findMany({
    where: {
      workspaceId: binding.workspaceId,
      deletedAt: null,
      id: { in: memberships.map((m) => m.projectId) },
    },
    select: { id: true, name: true, status: true },
    orderBy: { createdAt: "asc" },
  })
  return projects.map((p, i) => ({
    index: i + 1,
    id: p.id,
    name: p.name,
    status: p.status,
    role: memberships.find((m) => m.projectId === p.id)?.role ?? "MEMBER",
  }))
}

async function listProjectsReply(binding: { workspaceId: string; userId: string }): Promise<RouteInboundAction> {
  const list = await listMemberProjects(binding)
  if (list.length === 0) {
    return {
      kind: "command_reply",
      reply: "你当前还没有加入任何项目。请先在 Web 端「项目空间」创建项目或接受邀请。",
    }
  }
  const lines = [
    "你参与的项目（每个项目是独立数据沙盒）：",
    ...list.map((p) => `${p.index}. ${p.name}（${p.role}）`),
    "",
    "回复 /project <编号或名称> 进入指定项目；/personal 退出项目回到个人助手。",
  ]
  return { kind: "command_reply", reply: lines.join("\n") }
}

/** /project <编号|名称> —— 切换当前 IM 会话的项目上下文（逐次校验成员身份） */
async function switchProject(
  binding: { id: string; workspaceId: string; userId: string; platformName: string | null; activeProjectId: string | null },
  input: RouteInboundInput,
  needle: string,
): Promise<RouteInboundAction> {
  const list = await listMemberProjects(binding)
  if (list.length === 0) {
    return { kind: "command_reply", reply: "你当前还没有加入任何项目。" }
  }
  const raw = needle.trim()
  const asIndex = Number.parseInt(raw, 10)
  const matched =
    (Number.isFinite(asIndex) && String(asIndex) === raw
      ? list.find((p) => p.index === asIndex)
      : undefined) ??
    list.find((p) => p.id === raw) ??
    list.find((p) => p.name.toLowerCase() === raw.toLowerCase()) ??
    list.find((p) => p.name.toLowerCase().includes(raw.toLowerCase()))

  if (!matched) {
    return {
      kind: "command_reply",
      reply: [
        `未找到你参与的项目「${raw}」。`,
        "可用项目：",
        ...list.map((p) => `${p.index}. ${p.name}`),
      ].join("\n"),
    }
  }

  await prisma.imUserBinding.update({
    where: { id: binding.id },
    data: { activeProjectId: matched.id },
  })
  const { mapping } = await getOrCreateProjectExternalChatMapping({
    workspaceId: binding.workspaceId,
    projectId: matched.id,
    channel: input.channel,
    chatId: input.chatId,
    senderId: input.senderId,
    senderName: input.senderName ?? binding.platformName ?? null,
    senderUserId: binding.userId,
  })

  void writeAuditLog({
    actor: binding.userId,
    action: "im.project.context.switched",
    targetType: "ImChatMapping",
    targetId: mapping.id,
    detail: `个人入口切换项目上下文 → ${matched.name}`,
    riskLevel: "low",
    workspaceId: binding.workspaceId,
    contextSnapshot: {
      channel: input.channel,
      chatId: input.chatId,
      projectId: matched.id,
      conversationId: mapping.conversationId,
    },
  }).catch(() => {})

  logger.info("[im/im-router] 个人入口切换项目上下文", {
    channel: input.channel,
    chatId: input.chatId,
    projectId: matched.id,
    conversationId: mapping.conversationId,
    traceId: input.traceId ?? null,
  })

  return {
    kind: "command_reply",
    reply: [
      `✅ 已进入项目「${matched.name}」（${matched.role}）。`,
      "之后的对话只作用于该项目的数据沙盒，并会出现在项目空间【聊天】历史中。",
      "回复 /personal 退出项目。",
    ].join("\n"),
  }
}

/** /personal —— 退出项目上下文，回到个人助手 */
async function resetToPersonal(
  binding: { id: string; workspaceId: string; userId: string },
  input: RouteInboundInput,
): Promise<RouteInboundAction> {
  await prisma.imUserBinding
    .update({ where: { id: binding.id }, data: { activeProjectId: null } })
    .catch(() => undefined)
  const { mapping } = await getOrCreatePersonalChatMapping({
    workspaceId: binding.workspaceId,
    bindingId: binding.id,
    userId: binding.userId,
    channel: input.channel,
    chatId: input.chatId,
  })
  void writeAuditLog({
    actor: binding.userId,
    action: "im.project.context.cleared",
    targetType: "ImChatMapping",
    targetId: mapping.id,
    detail: "个人入口退出项目上下文（回到个人助手）",
    riskLevel: "low",
    workspaceId: binding.workspaceId,
    contextSnapshot: { channel: input.channel, chatId: input.chatId },
  }).catch(() => {})
  return {
    kind: "command_reply",
    reply: "✅ 已退出项目，回到个人助手。之后的对话不会进入任何项目沙盒。",
  }
}

/**
 * 个人入口普通消息：
 * - 映射带 projectId → 每次消息都重新校验 ProjectMember + 项目未删除；
 *   通过 → 项目会话（归属本人）；不通过 → 清空上下文并回个人助手；
 * - 无项目上下文 → 个人助手会话（个人入口绝不自动进入项目）。
 */
async function routePersonalMessage(
  binding: { id: string; workspaceId: string; userId: string; platformName: string | null; activeProjectId: string | null },
  input: RouteInboundInput,
): Promise<RouteInboundAction> {
  const existing = await prisma.imChatMapping.findUnique({
    where: { channel_chatId: { channel: input.channel, chatId: input.chatId } },
    select: { id: true, workspaceId: true, projectId: true, conversationId: true },
  })
  // 2026-11-07 权威来源改为 ImUserBinding.activeProjectId（Web 端项目页开关，单字段=同时只能开一个项目）。
  // mapping.projectId 只作为「该 IM 会话当前指向的会话」，不再决定归属。
  const contextProjectId = binding.activeProjectId ?? null

  if (contextProjectId) {
    const member = await prisma.projectMember.findFirst({
      where: {
        workspaceId: binding.workspaceId,
        projectId: contextProjectId,
        memberType: "USER",
        userId: binding.userId,
      },
      select: { id: true },
    })
    const project = member
      ? await prisma.project.findFirst({
          where: { id: contextProjectId, workspaceId: binding.workspaceId, deletedAt: null },
          select: { id: true, name: true },
        })
      : null

    if (project) {
      const senderName = input.senderName ?? binding.platformName ?? null
      const { mapping, created } = await getOrCreateProjectExternalChatMapping({
        workspaceId: binding.workspaceId,
        projectId: project.id,
        channel: input.channel,
        chatId: input.chatId,
        senderId: input.senderId,
        senderName,
        senderUserId: binding.userId,
      })
      logger.info("[im/im-router] 个人入口·项目上下文消息", {
        channel: input.channel,
        chatId: input.chatId,
        userId: binding.userId,
        projectId: project.id,
        conversationId: mapping.conversationId,
        traceId: input.traceId ?? null,
      })
      return {
        kind: "project_chat_routed",
        workspaceId: binding.workspaceId,
        projectId: project.id,
        agentId: null,
        conversationId: mapping.conversationId,
        chatCreated: created,
        senderUserId: binding.userId,
        senderName,
        reply: PROJECT_CHAT_ACK_TEXT,
      }
    }

    // 授权失效（项目删除 / 成员被移出）：立即清空上下文，回个人助手，绝不回退到其它项目
    await getOrCreatePersonalChatMapping({
      workspaceId: binding.workspaceId,
      bindingId: binding.id,
      userId: binding.userId,
      channel: input.channel,
      chatId: input.chatId,
    })
    void writeAuditLog({
      actor: binding.userId,
      action: "im.project.context.revoked",
      targetType: "ImChatMapping",
      targetId: existing?.id ?? "im-chat-mapping",
      detail: "项目上下文授权失效（项目已删除或成员已被移出），已强制回到个人助手",
      riskLevel: "medium",
      workspaceId: binding.workspaceId,
      contextSnapshot: { channel: input.channel, chatId: input.chatId, projectId: contextProjectId },
    }).catch(() => {})
    return {
      kind: "command_reply",
      reply: "⚠️ 当前项目已不可用（项目已删除或你已不是成员），已切回个人助手。请用 /projects 查看可用项目。",
    }
  }

  // 无项目上下文 → 个人助手（并修复历史遗留的项目映射）
  const { mapping, created } = await getOrCreatePersonalChatMapping({
    workspaceId: binding.workspaceId,
    bindingId: binding.id,
    userId: binding.userId,
    channel: input.channel,
    chatId: input.chatId,
  })
  logger.info("[im/im-router] 消息已路由到个人助手会话", {
    channel: input.channel,
    chatId: input.chatId,
    bindingId: binding.id,
    conversationId: mapping.conversationId,
    chatCreated: created,
    traceId: input.traceId ?? null,
  })
  return {
    kind: "chat_routed",
    bindingId: binding.id,
    workspaceId: binding.workspaceId,
    userId: binding.userId,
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
    // 绑定成功即建立个人助手会话（项目上下文需显式 /project）
    await getOrCreatePersonalChatMapping({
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
      reply: "✅ 绑定成功！现在可以直接发送消息与 Agent 对话；发送 /projects 查看可进入的项目。",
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
