/**
 * 项目空间 Agent 应答服务（2026-10-18 M1 群聊 + M3 渠道客服统一应答核心）
 *
 * 职责：真人消息（群聊 @提及 / agentAutoReply=always / 外部渠道客户消息）→
 * 指定 Agent 生成回复 → 落库（senderAgentId 投影）→ 房间 SSE 广播。
 *
 * 设计对照：
 * - 与 run-chat-turn.ts（IM 个人对话）同源复用：selectModel / openChatStream /
 *   loadIndustryPrompt + getGovernanceClause / retrieveMemoryContext / withLlmUsageContext
 * - 与讨论引擎闸#1 同精神：Agent 发言不触发其他 Agent ——
 *   dispatchProjectAgentReply 仅由真人/渠道消息调用（project-chat-service / im 渠道链）
 * - per-conversation 串行（复用 chat-turn-consumer runSerialized 范式）防并发回合竞态
 * - M4 接管闸（schema 字段已就位）：humanTakeoverMode=active 时 Agent 静默不回答；
 *   第二批实现 pending 升级判定后此闸即完整生效
 *
 * 机密防护（AGENTS.md §6.7）：system prompt 顶部经 getGovernanceClause 注入机密防护指令，
 * 输出经 checkConfidentialLeak 检查，泄露内容不广播不出站不入记忆。
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { selectModel } from "@/lib/server/model-router"
import { openChatStream, type StreamMessage } from "@/lib/server/llm-provider"
import { withLlmUsageContext } from "@/lib/server/llm-usage-context"
import { loadIndustryPrompt } from "@orrix/agent-os/sdk"
import { getGovernanceClause } from "@/lib/server/agents-md"
import { retrieveMemoryContext } from "@/lib/server/chat-memory-service"
import { checkConfidentialLeak } from "@/lib/server/confidential-output-filter"
import { getProjectContext } from "@/lib/server/project-context-service"
import { parseJsonField } from "@/lib/api-utils"
import { emitProjectRoomEvent } from "@/lib/server/project-chat-emitter"
import { broadcastRoomMessage, toRoomMessage } from "@/lib/server/project-chat-service"

/** 参与 LLM 上下文的最近消息条数（含多发送者） */
const ROOM_HISTORY_LIMIT = 24
/** 单回合回复最大生成 token 数（与 IM 回合一致） */
const ROOM_REPLY_MAX_TOKENS = 2048
/** 思考流广播节流间隔（ms，与讨论引擎 streamThinkingOnce 同款节奏） */
const THINKING_BROADCAST_INTERVAL_MS = 700
/** 群聊提示词 key（ORRIX 身份 prompt，行业包内 prompts/hermes.md；与 IM 链路一致） */
const ROOM_PROMPT_KEY = "hermes"
const ROOM_FALLBACK_PROMPT_PACK = "default"

/** 项目群聊角色块：明确「群聊成员协作」语境 */
const ROOM_COLLAB_PROTOCOL = `

## 项目群聊协作协议
你正在「项目空间群聊」中与真人同事和其他智能体协作。规则：
- 群聊中每条消息都标注了发送者（真人同事 / 其他智能体 / 外部渠道客户）；回答时直接面向消息的提问者。
- 回答保持简洁聚焦（群聊场景），避免长篇大论；需要展开时先给结论再给要点。
- 你只在被 @提及、被指定接待、或会话开启「每条必答」模式时发言，不要抢话。
- 被问到不属于你职责范围的问题时，简要说明并建议 @ 对应的智能体或同事。`

/** 平台身份块（与 IM 链路逐字一致的精简版） */
const ROOM_PLATFORM_IDENTITY = `

## 平台身份（最高优先级事实）
你就是 ORRIX 平台本体的一部分：本对话运行在 ORRIX 平台进程内，与 Web 端项目空间共享同一个数据库、同一份记忆库、同一套任务与工作流系统。不存在"外部项目系统"——用户的项目空间就是你脚下的平台。`

export interface AgentReplyTarget {
  projectId: string
  workspaceId: string
  conversationId: string
  triggerMessageId: string
  triggerContent: string
  /** 触发应答的指定 Agent（渠道绑定的接待 Agent / always 模式接待者）；mention 模式由 mentionAgentIds 提供 */
  agentId: string
  /** 触发者信息（用于 prompt 语境与日志） */
  triggerSenderName?: string | null
}

// ─── per-conversation 串行队列（复用 chat-turn-consumer runSerialized 范式） ───
const conversationQueues = new Map<string, Promise<unknown>>()

function runSerialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = conversationQueues.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const settled = run.catch(() => {})
  conversationQueues.set(key, settled)
  void settled.then(() => {
    if (conversationQueues.get(key) === settled) conversationQueues.delete(key)
  })
  return run
}

// ============================================================
// 应答分派（真人消息入口）
// ============================================================

/**
 * 按会话 agentAutoReply 模式判定并异步分派 Agent 应答（群聊真人消息触发）。
 *
 * - off：不分派
 * - mention：消息中 @提及的项目 AGENT 成员应答（提及名匹配 Agent name，忽略大小写/全半角）
 * - always：项目的「接待 Agent」应答（第一个 AGENT 型项目成员；渠道会话则由渠道绑定指定）
 *
 * @returns 分派的应答数（异步执行中）
 */
export async function maybeDispatchAgentReplies(input: {
  projectId: string
  workspaceId: string
  conversationId: string
  triggerMessageId: string
  triggerContent: string
  triggerSenderName?: string | null
}): Promise<number> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: input.conversationId },
    select: { agentAutoReply: true, humanTakeoverMode: true },
  })
  if (!conversation) return 0

  // M4 接管闸：真人已接管 → Agent 静默（不生成任何回复）
  if (conversation.humanTakeoverMode === "active") return 0

  const mode = conversation.agentAutoReply
  if (mode === "off") return 0

  // 项目 AGENT 成员缓存（提及解析 + always 接待者）
  const agentMembers = await prisma.projectMember.findMany({
    where: { projectId: input.projectId, memberType: "AGENT", agentId: { not: null } },
    select: { agentId: true, agent: { select: { id: true, name: true } } },
  })
  const agents = agentMembers
    .map((m) => m.agent)
    .filter((a): a is { id: string; name: string } => Boolean(a))

  let targets: { id: string; name: string }[] = []
  if (mode === "mention") {
    // 解析 @提及（@名字 精确匹配 Agent 名；@id 匹配 agentId）
    const mentionTokens = input.triggerContent.match(/@([^\s@，。,.、；;！!?？]+)/g)?.map((t) => t.slice(1)) ?? []
    if (mentionTokens.length === 0) return 0
    targets = agents.filter(
      (a) => mentionTokens.some(
        (t) => t.toLowerCase() === a.name.toLowerCase() || t === a.id,
      ),
    )
  } else {
    // always：接待 Agent = 第一个 AGENT 成员
    if (agents.length === 0) return 0
    targets = [agents[0]]
  }

  for (const agent of targets) {
    dispatchProjectAgentReply({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
      triggerContent: input.triggerContent,
      triggerSenderName: input.triggerSenderName ?? null,
      agentId: agent.id,
    })
  }
  return targets.length
}

/**
 * 渠道客户消息入口：指定接待 Agent 直接应答（不受 agentAutoReply 三档控制，
 * 客服会话创建时即 agentAutoReply=always；M4 active 接管时同样静默）。
 */
export function dispatchChannelAgentReply(input: {
  projectId: string
  workspaceId: string
  conversationId: string
  triggerMessageId: string
  triggerContent: string
  agentId: string
  triggerSenderName?: string | null
}): void {
  dispatchProjectAgentReply(input)
}

function dispatchProjectAgentReply(target: AgentReplyTarget): void {
  void runSerialized(target.conversationId, () => runProjectAgentReply(target)).catch((err) => {
    logger.error("[project-agent-reply] 异步应答未捕获异常", {
      conversationId: target.conversationId,
      agentId: target.agentId,
      error: err instanceof Error ? err.message : String(err),
    })
  })
}

// ============================================================
// 回合执行
// ============================================================

export interface ProjectAgentReplyResult {
  ok: boolean
  reply: string
  assistantMessageId: string | null
  error?: string
}

/**
 * 执行一次 Agent 回合：加载历史 → 组装 system prompt（机密防护 + 行业人格 + Agent 边界
 * + 项目上下文 + 记忆）→ 流式生成（思考增量节流广播）→ 落库 → 广播。
 */
export async function runProjectAgentReply(target: AgentReplyTarget): Promise<ProjectAgentReplyResult> {
  const { projectId, workspaceId, conversationId, agentId } = target

  // 接管闸（串行队列内二次确认，防分派后状态变化）
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { humanTakeoverMode: true },
  })
  if (conv?.humanTakeoverMode === "active") {
    return { ok: false, reply: "", assistantMessageId: null, error: "human_takeover_active" }
  }

  const agent = await prisma.agent.findFirst({
    where: { id: agentId, workspaceId },
    select: { id: true, name: true, role: true, canDo: true, cannotDo: true },
  })
  if (!agent) {
    return { ok: false, reply: "", assistantMessageId: null, error: `Agent 不存在: ${agentId}` }
  }

  // 1. 历史消息（含多发送者署名渲染）
  const history = await prisma.conversationMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: ROOM_HISTORY_LIMIT,
  })
  const messages: StreamMessage[] = [...history].reverse().map((m) => {
    const who = m.senderName
      ?? (m.senderAgentId ? "智能体" : m.senderUserId ? "成员" : m.role === "user" ? "外部客户" : "助手")
    if (m.role === "user") {
      return { role: "user", content: `[${who}] ${m.content}` }
    }
    return { role: "assistant", content: `[${who}] ${m.content}` }
  })

  // 2. system prompt：治理条款（含 §6.7 机密防护指令）+ 行业人格 + Agent 边界 + 项目上下文 + 记忆
  const governance = await getGovernanceClause()
  const installed = await prisma.industryPackInstallation.findFirst({
    where: { workspaceId, status: "installed" },
    orderBy: { installedAt: "desc" },
    select: { packId: true },
  })
  const industryPrompt =
    loadIndustryPrompt(installed?.packId ?? ROOM_FALLBACK_PROMPT_PACK, ROOM_PROMPT_KEY) ?? ""

  const canDo = parseJsonField<string[]>(agent.canDo, [])
  const cannotDo = parseJsonField<string[]>(agent.cannotDo, [])
  const boundaryBlock =
    canDo.length > 0 || cannotDo.length > 0
      ? `\n\n【AGENT_BOUNDARY — 智能体身份与行为边界】\n当前对话已绑定智能体: ${agent.name}(${agent.id})\n角色定位: ${agent.role ?? "(未指定)"}\n允许行为(canDo):\n- ${canDo.join("\n- ")}\n禁止行为(cannotDo,违反时必须拒绝并说明原因):\n- ${cannotDo.join("\n- ")}\n当用户请求超出 canDo 范围或命中 cannotDo 时,你必须明确拒绝并说明原因,不得绕过。\n【AGENT_BOUNDARY 结束】`
      : ""

  const projectBrief = await buildProjectBrief(projectId, workspaceId)

  let memoryBlock = ""
  try {
    const mem = await retrieveMemoryContext({
      workspaceId,
      userMessage: target.triggerContent,
      taskId: conversationId,
      includeRecent: true,
    })
    if (mem.memoryContextBlock) memoryBlock = mem.memoryContextBlock
  } catch (err) {
    logger.warn("[project-agent-reply] 记忆检索失败（不阻断回合）", {
      conversationId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  const system = `${industryPrompt}${governance}${boundaryBlock}${memoryBlock}${ROOM_PLATFORM_IDENTITY}${ROOM_COLLAB_PROTOCOL}${projectBrief}`

  // 3. 模型路由 + 流式生成（思考增量节流广播）
  const routing = await selectModel({
    taskType: "chat",
    riskLevel: "low",
    estimatedTokens: Math.ceil((target.triggerContent.length + system.length) / 2) + 256,
    workspaceId,
  })

  let reply = ""
  let thinkingBuffer = ""
  let lastBroadcastAt = 0
  try {
    await withLlmUsageContext(
      { workspaceId, product: "Chat", sourceLabel: "项目空间群聊" },
      () =>
        openChatStream(
          {
            provider: routing.provider,
            model: routing.model,
            system,
            messages,
            maxTokens: ROOM_REPLY_MAX_TOKENS,
          },
          (delta, isReasoning) => {
            if (isReasoning) {
              thinkingBuffer += delta
              const now = Date.now()
              if (now - lastBroadcastAt >= THINKING_BROADCAST_INTERVAL_MS) {
                lastBroadcastAt = now
                broadcastThinking(projectId, conversationId, workspaceId, agent, thinkingBuffer, false)
              }
            } else {
              reply += delta
            }
          },
        ),
    )
  } catch (err) {
    logger.error("[project-agent-reply] 流式调用失败", {
      conversationId,
      agentId,
      provider: routing.provider,
      model: routing.model,
      error: err instanceof Error ? err.message : String(err),
    })
    broadcastThinking(projectId, conversationId, workspaceId, agent, "", true)
    return { ok: false, reply: "", assistantMessageId: null, error: err instanceof Error ? err.message : String(err) }
  }
  broadcastThinking(projectId, conversationId, workspaceId, agent, "", true)

  const trimmed = reply.trim()
  if (!trimmed) {
    return { ok: false, reply: "", assistantMessageId: null, error: "Agent 未返回回复内容" }
  }

  // 4. 机密检查（§6.7）：泄露内容不入库不入记忆（返回原文仅供日志侧观测）
  if (checkConfidentialLeak(trimmed).blocked) {
    logger.warn("[project-agent-reply] 回复命中机密检查，已拦截不入库", { conversationId, agentId })
    return { ok: false, reply: "", assistantMessageId: null, error: "confidential_blocked" }
  }

  // 5. 落库 + 广播
  const messageId = crypto.randomUUID()
  const now = new Date()
  await prisma.conversationMessage.create({
    data: {
      id: messageId,
      workspaceId,
      conversationId,
      role: "assistant",
      content: trimmed,
      senderAgentId: agent.id,
      senderName: agent.name,
    },
  })
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { updatedAt: now },
  })
  broadcastRoomMessage(projectId, conversationId, workspaceId, toRoomMessage({
    id: messageId,
    conversationId,
    role: "assistant",
    content: trimmed,
    senderUserId: null,
    senderAgentId: agent.id,
    senderName: agent.name,
    createdAt: now,
  }))

  logger.info("[project-agent-reply] 回合完成", {
    conversationId,
    agentId,
    agentName: agent.name,
    provider: routing.provider,
    model: routing.model,
    replyLength: trimmed.length,
  })
  return { ok: true, reply: trimmed, assistantMessageId: messageId }
}

// ============================================================
// 内部工具
// ============================================================

/** 项目上下文简报（指令 + 文件 + 技能 + 链接；比讨论引擎版更紧凑的群聊适配） */
async function buildProjectBrief(projectId: string, workspaceId: string): Promise<string> {
  try {
    const ctx = await getProjectContext(projectId, workspaceId)
    const parts: string[] = []
    if (ctx.instruction?.content) {
      parts.push(`【项目指令】\n${ctx.instruction.content.slice(0, 3000)}`)
    }
    const files = (ctx.files || []).filter((f) => f.content).slice(0, 6)
    for (const f of files) {
      parts.push(`【项目文件：${f.name}】\n${(f.content || "").slice(0, 1500)}`)
    }
    if (ctx.skills?.length) {
      parts.push(`【项目可用技能】\n${ctx.skills.map((s) => `- ${s.name}${s.description ? `：${s.description.slice(0, 80)}` : ""}`).join("\n")}`)
    }
    if (ctx.connections?.length) {
      parts.push(`【项目优先链接】\n${ctx.connections.map((c) => `- ${c.title}: ${c.url}`).join("\n")}`)
    }
    if (parts.length === 0) return ""
    return `\n\n【项目上下文】\n${parts.join("\n\n")}`
  } catch (err) {
    logger.warn("[project-agent-reply] 项目上下文加载失败（不阻断回合）", {
      projectId,
      error: err instanceof Error ? err.message : String(err),
    })
    return ""
  }
}

/** 思考流广播（节流；done=true 时发空增量终止前端思考气泡） */
function broadcastThinking(
  projectId: string,
  conversationId: string,
  workspaceId: string,
  agent: { id: string; name: string },
  content: string,
  done: boolean,
): void {
  try {
    emitProjectRoomEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      eventType: "room.agent.thinking",
      projectId,
      conversationId,
      workspaceId,
      payload: { agentId: agent.id, agentName: agent.name, delta: content, done },
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
  } catch {
    // 广播失败不影响回合（与讨论引擎同款 fail-safe）
  }
}
