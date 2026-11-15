/**
 * 项目空间 Agent 应答服务（2026-10-18 M1 群聊 + M3 渠道客服统一应答核心）
 *
 * 职责：真人消息（仅显式 @ 提及召唤；2026-10-30 方案A 模式开关已下线） / 外部渠道客户消息 →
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
import { resolvePackIdForIndustry } from "@/lib/compass/industry-pack-affinity"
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
- 你只在被 @提及或被指定接待时发言，不要抢话。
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
  /** 触发应答的指定 Agent（渠道绑定的接待 Agent / 主脑路由选中者）；@提及召唤时由触发消息解析 */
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
 * 解析群聊真人消息中的 @提及并异步分派 Agent 应答。
 *
 * 2026-10-30 方案 A（用户拍板）：显式 @ 永远生效 —— 应答模式开关（off/mention/always）
 * 全量下线，内部 Agent 应答的唯一触发即显式 @（不 @ 不答，闸#1 不抢话原则保留）；
 * 唯一例外是 M4 接管闸（真人接管客户会话期间 Agent 全静默）。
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
    select: { humanTakeoverMode: true },
  })
  if (!conversation) return 0

  // M4 接管闸：真人已接管 → Agent 静默（不生成任何回复）
  if (conversation.humanTakeoverMode === "active") return 0

  // 项目 AGENT 成员缓存（@提及解析）
  const agentMembers = await prisma.projectMember.findMany({
    where: { projectId: input.projectId, memberType: "AGENT", agentId: { not: null } },
    select: { agentId: true, agent: { select: { id: true, name: true } } },
  })
  const agents = agentMembers
    .map((m) => m.agent)
    .filter((a): a is { id: string; name: string } => Boolean(a))

  let targets: { id: string; name: string }[] = []
  // 显式 @ 召唤解析（@名字 精确匹配 Agent name，忽略大小写；@id 直配）。
  // 2026-10-29 下线「每条必答」→ 2026-10-30 方案 A：模式开关全量下线，@ 即唯一触发。
  const mentionTokens = input.triggerContent.match(/@([^\s@，。,.、；;！!?？]+)/g)?.map((t) => t.slice(1)) ?? []
  if (mentionTokens.length === 0) return 0
  targets = agents.filter(
    (a) => mentionTokens.some(
      (t) => t.toLowerCase() === a.name.toLowerCase() || t === a.id,
    ),
  )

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
 * 渠道客户消息入口：主脑路由选中 Agent 直接应答（不经 @ 解析；M4 active 接管时同样静默）。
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
  //
  // R3a（2026-10-29 智能客服 ≤10s 流式回应）：房间「正在思考」指示在上下文装载开始前即广播
  // （流式互动零空窗）；上下文三段装载并行化 + 每段 5s 超时护栏（fail-open），保证从消息进入
  // 到 LLM 首流整体 ≤10s。治理条款是 §6.7 合规底线，不做超时降级（正常 <100ms 直读）。
  broadcastThinking(projectId, conversationId, workspaceId, agent, "", false)
  const contextStartedAt = Date.now()
  const CONTEXT_STAGE_TIMEOUT_MS = 5_000
  const stageMs: Record<string, number> = {}
  const guarded = async <T>(label: string, task: () => Promise<T>, fallback: T): Promise<T> => {
    const startedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        logger.warn(`[project-agent-reply] 上下文阶段超时降级: ${label}`, {
          conversationId,
          stageMs: Date.now() - startedAt,
        })
        resolve(fallback)
      }, CONTEXT_STAGE_TIMEOUT_MS)
    })
    try {
      return await Promise.race([
        task().catch((err) => {
          logger.warn(`[project-agent-reply] 上下文阶段失败降级: ${label}`, {
            conversationId,
            error: err instanceof Error ? err.message : String(err),
          })
          return fallback
        }),
        timeout,
      ])
    } finally {
      clearTimeout(timer)
      stageMs[label] = Date.now() - startedAt
    }
  }

  const governance = await getGovernanceClause()

  // P1-8：行业人格按「项目自身行业」路由（多包 workspace 不误挂人格）——并入并行装载
  const [personaPackId, memoryBlock, projectBrief] = await Promise.all([
    guarded(
      "persona",
      async () => {
        const [installedPack, projectRow] = await Promise.all([
          prisma.industryPackInstallation.findFirst({
            where: { workspaceId, status: "installed" },
            orderBy: { installedAt: "desc" },
            select: { packId: true },
          }),
          prisma.project.findFirst({
            where: { id: projectId, workspaceId },
            select: { industryId: true },
          }),
        ])
        return resolvePackIdForIndustry(projectRow?.industryId ?? null, installedPack?.packId ?? null)
      },
      null,
    ),
    guarded(
      "memory",
      async () => {
        const mem = await retrieveMemoryContext({
          workspaceId,
          userMessage: target.triggerContent,
          taskId: conversationId,
          includeRecent: true,
          // P0-4：项目空间会话按项目隔离记忆，堵跨项目串线幻觉
          projectId,
        })
        return mem.memoryContextBlock
      },
      "",
    ),
    guarded("projectBrief", () => buildProjectBrief(projectId, workspaceId, conversationId), ""),
  ])
  const industryPrompt =
    loadIndustryPrompt(personaPackId ?? ROOM_FALLBACK_PROMPT_PACK, ROOM_PROMPT_KEY) ?? ""
  logger.info("[project-agent-reply] 上下文装载完成", {
    conversationId,
    agentId,
    totalMs: Date.now() - contextStartedAt,
    ...stageMs,
  })

  const canDo = parseJsonField<string[]>(agent.canDo, [])
  const cannotDo = parseJsonField<string[]>(agent.cannotDo, [])
  const boundaryBlock =
    canDo.length > 0 || cannotDo.length > 0
      ? `\n\n【AGENT_BOUNDARY — 智能体身份与行为边界】\n当前对话已绑定智能体: ${agent.name}(${agent.id})\n角色定位: ${agent.role ?? "(未指定)"}\n允许行为(canDo):\n- ${canDo.join("\n- ")}\n禁止行为(cannotDo,违反时必须拒绝并说明原因):\n- ${cannotDo.join("\n- ")}\n当用户请求超出 canDo 范围或命中 cannotDo 时,你必须明确拒绝并说明原因,不得绕过。\n【AGENT_BOUNDARY 结束】`
      : ""

  // R3a：memoryBlock / projectBrief 已并入上方并行装载（5s 护栏），此处直接组装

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

/**
 * 项目上下文简报（指令 + 文件 + 技能 + 链接 + 进行中任务 + 历史对话摘要；
 * 比讨论引擎版更紧凑的群聊适配）。
 *
 * 2026-11-07：补【项目历史对话摘要】——飞书/Web 进入项目后，Agent 能看到该项目
 * 其它会话最近讨论过什么，回答"之前讨论/历史/进展"类问题不再只依赖当前会话。
 */
async function buildProjectBrief(
  projectId: string,
  workspaceId: string,
  currentConversationId?: string,
): Promise<string> {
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
    // P2-10（2026-10-29）：任务 → Agent 感知闭环 —— 回答进展类问题时以真实任务系统为据，不再凭空猜测
    try {
      const openTasks = await prisma.task.findMany({
        where: { projectId, workspaceId, status: { in: ["OPEN", "IN_PROGRESS"] } },
        orderBy: { updatedAt: "desc" },
        take: 8,
        select: { title: true, status: true, dueAt: true },
      })
      if (openTasks.length > 0) {
        parts.push(
          `【项目进行中任务（来自真实任务系统，回答"任务/进展"类问题时以此为据，勿编造）】\n${openTasks
            .map((t) => `- [${t.status === "IN_PROGRESS" ? "进行中" : "待处理"}] ${t.title}${t.dueAt ? `（截止 ${t.dueAt.toISOString().slice(0, 10)}）` : ""}`)
            .join("\n")}`,
        )
      }
    } catch (taskErr) {
      logger.warn("[project-agent-reply] 任务清单加载失败（不阻断回合）", {
        projectId,
        error: taskErr instanceof Error ? taskErr.message : String(taskErr),
      })
    }
    // 2026-11-07：项目历史对话摘要（跨会话可见）——最近 5 个会话各取最近 3 条消息摘要
    try {
      const recentConvs = await prisma.conversation.findMany({
        where: {
          projectId,
          workspaceId,
          ...(currentConversationId ? { id: { not: currentConversationId } } : {}),
        },
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: { id: true, title: true, updatedAt: true },
      })
      const lines: string[] = []
      for (const c of recentConvs) {
        const msgs = await prisma.conversationMessage.findMany({
          where: { conversationId: c.id },
          orderBy: { createdAt: "desc" },
          take: 3,
          select: { role: true, content: true, senderName: true },
        })
        if (msgs.length === 0) continue
        const excerpt = [...msgs]
          .reverse()
          .map((m) => {
            const who = m.role === "user" ? (m.senderName || "成员") : "Agent"
            return `${who}：${m.content.replace(/\s+/g, " ").slice(0, 120)}`
          })
          .join(" / ")
        lines.push(`- 「${(c.title || "未命名会话").slice(0, 40)}」（${c.updatedAt.toISOString().slice(0, 10)}）：${excerpt}`)
      }
      if (lines.length > 0) {
        parts.push(
          `【项目历史对话摘要（该项目其它会话，回答"之前讨论/历史/进展"类问题时以此为据，勿编造）】\n${lines.join("\n")}`,
        )
      }
    } catch (histErr) {
      logger.warn("[project-agent-reply] 项目历史对话摘要加载失败（不阻断回合）", {
        projectId,
        error: histErr instanceof Error ? histErr.message : String(histErr),
      })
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
