/**
 * 项目渠道对话回合消费器（2026-10-18 M3 AI 智能客服）
 *
 * —— 渠道账号绑定项目后，外部客户消息经 im-router project_chat_routed 分支进入本消费器：
 *    1. 客户消息落库到项目客服会话（senderName=渠道昵称，房间 SSE 广播）
 *    2. 接待 Agent 即答（project-chat-agent-service：项目上下文 + 机密防护 + 记忆）
 *    3. 回复双投递：渠道出站（sendChannelReply）+ 项目房间 SSE 广播（已由应答服务完成）
 *    4. AI 答不上（LLM 失败/空回复/机密拦截）→ 会话置 humanTakeoverMode=pending
 *       + room.takeover.changed 广播（真人客服在项目空间看到横幅后接管）—— M4 主体验前置
 *
 * 与 chat-turn-consumer（个人 IM 回合）的关系：同款 fire-and-forget + per-conversation
 * 串行 + 状态回写（completeInboundMessage/failInboundMessage）范式；
 * 差异在回合执行体为项目空间 Agent 应答服务（非 runChatTurn）。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { stringifyJsonField } from "@/lib/api-utils"
import { sendChannelReply } from "./outbound"
import { completeInboundMessage, failInboundMessage } from "./inbound-messages"
import { runProjectAgentReply } from "@/lib/server/project-chat-agent-service"
import { broadcastRoomMessage, toRoomMessage } from "@/lib/server/project-chat-service"
import { emitProjectRoomEvent } from "@/lib/server/project-chat-emitter"
import { routeCustomerTurn, emitCsLearningSignal } from "@/lib/server/cs-router-service"
import type { ImChannelCredentials } from "./channel-accounts"

export interface DispatchProjectChatTurnInput {
  inboundId: string
  channel: string
  messageId: string
  traceId: string | null
  credentials: ImChannelCredentials
  receiveIdType: "chat_id" | "open_id"
  target: string
  workspaceId: string
  projectId: string
  /** 接待 Agent（渠道绑定；空则回退项目第一个 AGENT 成员） */
  agentId: string | null
  conversationId: string
  senderId: string
  senderName: string | null
  /** 已绑定本工作区的发送者（项目成员直聊）；外部客户为 null */
  senderUserId?: string | null
  text: string
}

export interface DispatchProjectChatTurnResult {
  ok: boolean
  replySent: boolean
  error?: string
}

// 客服回复出站截断（与 chat-turn-consumer 同款约束）
const REPLY_CHAR_LIMITS: Record<string, number> = {
  wecom: 600,
  feishu: 4000,
  telegram: 4096,
  discord: 2000,
  whatsapp: 4000,
}
const DEFAULT_REPLY_CHAR_LIMIT = 2000
const TRUNCATE_SUFFIX = "\n\n…（回复过长已截断）"

function truncateReply(channel: string, text: string): string {
  const limit = REPLY_CHAR_LIMITS[channel] ?? DEFAULT_REPLY_CHAR_LIMIT
  if (text.length <= limit) return text
  return text.slice(0, limit) + TRUNCATE_SUFFIX
}

const FAILURE_NOTICE = "⚠️ 消息已收到，智能客服暂时无法作答，已通知人工客服接管，请稍候。"

/**
 * 项目成员的应答 Agent 解析（2026-11-07）：
 * 1. 消息里显式 @智能体名（或 @agentId）且命中项目 AGENT 成员 → 用该 Agent（可调动全部智能体）；
 * 2. 否则用渠道绑定接待 Agent（若是项目成员）；
 * 3. 再否则用项目第一个 AGENT 成员；
 * 4. 都没有 → 返回 null（由调用方给出明确错误，不静默）。
 */
async function resolveMemberTargetAgent(
  projectId: string,
  bindingAgentId: string | null,
  text: string,
): Promise<string> {
  const members = await prisma.projectMember.findMany({
    where: { projectId, memberType: "AGENT", agentId: { not: null } },
    select: { agentId: true, agent: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
  })
  const agents = members
    .map((m) => m.agent)
    .filter((a): a is { id: string; name: string } => Boolean(a))
  if (agents.length === 0) {
    throw new Error("项目内没有可用的智能体成员，请先在项目空间添加智能体")
  }
  const mentions =
    text.match(/@([^\s@，。,.、；;！!?？]+)/g)?.map((t) => t.slice(1)) ?? []
  if (mentions.length > 0) {
    const hit = agents.find((a) =>
      mentions.some((t) => t.toLowerCase() === a.name.toLowerCase() || t === a.id),
    )
    if (hit) return hit.id
  }
  if (bindingAgentId && agents.some((a) => a.id === bindingAgentId)) return bindingAgentId
  return agents[0].id
}

/** 解析接待 Agent：保留兼容导出（主脑路由内部已接管名单解析与兜底） */
async function resolveReceptionAgent(projectId: string, agentId: string | null): Promise<string | null> {
  if (agentId) return agentId
  const member = await prisma.projectMember.findFirst({
    where: { projectId, memberType: "AGENT", agentId: { not: null } },
    select: { agentId: true },
    orderBy: { createdAt: "asc" },
  })
  return member?.agentId ?? null
}
void resolveReceptionAgent

export async function processProjectChatTurn(
  input: DispatchProjectChatTurnInput,
): Promise<DispatchProjectChatTurnResult> {
  try {
    // 0. 结案会话自动复开（2026-10-29 会话生命周期）：客户在已结案会话里跟进 = 重新打开
    await prisma.imChatMapping.updateMany({
      where: { conversationId: input.conversationId, csStatus: "closed" },
      data: { csStatus: "active", csClosedAt: null, csClosedBy: null },
    }).catch(() => {})

    // 1. 客户消息落库（先于 Agent 回合，失败可重试不丢消息）+ 房间广播
    const customerMessageId = crypto.randomUUID()
    const now = new Date()
    const displayName = (input.senderName?.trim() || `客户${input.senderId.slice(0, 6)}`).slice(0, 40)
    await prisma.conversationMessage.create({
      data: {
        id: customerMessageId,
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        role: "user",
        content: input.text,
        senderName: `${displayName}（${input.channel}）`,
        senderUserId: input.senderUserId ?? null,
      },
    })
    await prisma.conversation.update({
      where: { id: input.conversationId },
      data: { updatedAt: now },
    })
    broadcastRoomMessage(
      input.projectId,
      input.conversationId,
      input.workspaceId,
      toRoomMessage({
        id: customerMessageId,
        conversationId: input.conversationId,
        role: "user",
        content: input.text,
        senderUserId: null,
        senderAgentId: null,
        senderName: displayName,
        createdAt: now,
      }),
    )

    // 2. 项目成员路径（2026-11-07，Workspace ADMIN 指令）
    //    真人建设者经 IM 进入项目 ≠ 外部客户：不进入客服满意度/升级循环，
    //    而是以项目内最高权限直接驱动项目 Agent —— 可 @点名任意项目智能体，
    //    未点名则由渠道接待 Agent / 默认 Agent 应答；上下文含项目指令、文件、
    //    任务与历史对话摘要（可访问项目全部资料与历史）。
    if (input.senderUserId) {
      const targetAgentId = await resolveMemberTargetAgent(
        input.projectId,
        input.agentId,
        input.text,
      )
      const turn = await runProjectAgentReply({
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        triggerMessageId: customerMessageId,
        triggerContent: input.text,
        triggerSenderName: displayName,
        agentId: targetAgentId,
      })
      if (turn.ok) {
        await sendBestEffort(input, turn.reply)
        await completeInboundMessage(input.inboundId)
        logger.info("[im/project-chat-turn] 项目成员回合完成", {
          conversationId: input.conversationId,
          senderUserId: input.senderUserId,
          agentId: targetAgentId,
          replyLength: turn.reply.length,
          traceId: input.traceId,
        })
        return { ok: true, replySent: true }
      }
      logger.warn("[im/project-chat-turn] 项目成员回合失败", {
        conversationId: input.conversationId,
        senderUserId: input.senderUserId,
        agentId: targetAgentId,
        error: turn.error,
        traceId: input.traceId,
      })
      await sendBestEffort(input, FAILURE_NOTICE)
      await failInboundMessage(input.inboundId, new Error(turn.error ?? "agent_reply_failed"))
      return { ok: false, replySent: true, error: turn.error }
    }

    // 3. 主脑路由（W3，2026-10-29）：5s 内判定最合适的一个子 Agent 应答 +
    //    满意度升级循环（不满意#1 主脑亲答 / #2 换人 / #3 转人工），每轮存档
    const decision = await routeCustomerTurn({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      customerMessage: input.text,
      bindingAgentId: input.agentId,
    })

    if (decision.escalateToHuman) {
      // 无可用 Agent 或连续不满意到顶：立即转人工 + 学习信号（§5 进化闭环）
      await markTakeoverPending(input, decision.routerDecision)
      emitCsLearningSignal({
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        conversationId: input.conversationId,
      })
      await sendBestEffort(input, "⚠️ 智能客服暂时无法令您满意，已为您转接人工客服，请稍候。")
      await prisma.csInteractionRecord.create({
        data: {
          workspaceId: input.workspaceId,
          projectId: input.projectId,
          conversationId: input.conversationId,
          channel: input.channel,
          customerName: displayName,
          customerMessage: input.text.slice(0, 2000),
          routedAgentId: decision.agentId || null,
          routedAgentName: decision.agentName || null,
          routerDecision: decision.routerDecision,
          satisfactionVerdict: decision.verdict,
          escalatedToHuman: true,
          escalationCount: decision.escalationCount,
        },
      }).catch(() => {})
      await completeInboundMessage(input.inboundId)
      return { ok: true, replySent: true }
    }

    const turn = await runProjectAgentReply({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      triggerMessageId: customerMessageId,
      triggerContent: input.text,
      triggerSenderName: displayName,
      agentId: decision.agentId,
    })

    // 每轮交互存档（成败都记，供满意度判定与学习信号取样）
    await prisma.csInteractionRecord.create({
      data: {
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        conversationId: input.conversationId,
        channel: input.channel,
        customerName: displayName,
        customerMessage: input.text.slice(0, 2000),
        routedAgentId: decision.agentId,
        routedAgentName: decision.agentName,
        routerDecision: decision.routerDecision,
        replyExcerpt: turn.ok ? turn.reply.slice(0, 500) : null,
        satisfactionVerdict: decision.verdict,
        escalatedToHuman: false,
        escalationCount: decision.escalationCount,
      },
    }).catch(() => {})

    // 知识沉淀（2026-10-29 用户需求）：以客户单个提问为节点写入项目记忆体 ——
    // 后续群聊/聊天应答经 retrieveMemoryContext（项目隔离）即可召回历史客服结论，
    // 实现「一个窗口贯彻始终」的跨会话记忆压缩；原始全文已在 CsInteractionRecord 存档。
    if (turn.ok) {
      await prisma.memory.create({
        data: {
          id: crypto.randomUUID(),
          workspaceId: input.workspaceId,
          type: "mid",
          content: `【客服问答 · ${input.channel} · ${displayName}】\n客户问：${input.text.slice(0, 500)}\n\n${decision.agentName} 答：${turn.reply.slice(0, 1500)}`,
          summary: `客服答疑：${input.text.slice(0, 100)}`,
          source: "cs.dialog",
          projectId: input.projectId,
          confidence: 0.9,
          tags: stringifyJsonField(["客服会话", input.channel, decision.agentName]),
        },
      }).catch((err) => {
        logger.warn("[im/project-chat-turn] 客服问答记忆沉淀失败（不影响回合）", { error: err instanceof Error ? err.message : String(err) })
      })
    }

    if (!turn.ok) {
      // AI 答不上（LLM 失败/空回复/机密拦截/接管 active）→ 转人工 pending + 学习信号
      logger.warn("[im/project-chat-turn] Agent 即答失败，转人工", {
        conversationId: input.conversationId,
        agentId: decision.agentId,
        error: turn.error,
        traceId: input.traceId,
      })
      const takeoverActive = turn.error === "human_takeover_active"
      if (!takeoverActive) {
        await markTakeoverPending(input, turn.error?.slice(0, 200) || "Agent 暂时无法作答")
        emitCsLearningSignal({
          workspaceId: input.workspaceId,
          projectId: input.projectId,
          conversationId: input.conversationId,
        })
      }
      // 接管 active：真人已在处理，不重复打扰客户；pending：告知转人工
      if (!takeoverActive) {
        await sendBestEffort(input, FAILURE_NOTICE)
      }
      await completeInboundMessage(input.inboundId)
      return { ok: true, replySent: true }
    }

    // 3. 回复出站（渠道）——房间 SSE 广播已由应答服务完成
    const reply = await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text: truncateReply(input.channel, turn.reply),
    })
    if (!reply.ok) {
      logger.warn("[im/project-chat-turn] Agent 回复出站失败（已落库，房间可见）", {
        inboundId: input.inboundId,
        channel: input.channel,
        error: reply.error,
        traceId: input.traceId,
      })
    }

    await completeInboundMessage(input.inboundId)
    logger.info("[im/project-chat-turn] 项目渠道回合完成", {
      inboundId: input.inboundId,
      channel: input.channel,
      projectId: input.projectId,
      conversationId: input.conversationId,
      replySent: reply.ok,
      traceId: input.traceId,
    })
    return { ok: true, replySent: reply.ok, error: reply.ok ? undefined : reply.error }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await sendBestEffort(input, FAILURE_NOTICE)
    await failInboundMessage(input.inboundId, err).catch(() => {})
    logger.error("[im/project-chat-turn] 项目渠道回合失败", {
      inboundId: input.inboundId,
      channel: input.channel,
      error: message,
      traceId: input.traceId,
    })
    return { ok: false, replySent: false, error: message }
  }
}

async function sendBestEffort(
  input: DispatchProjectChatTurnInput,
  text: string,
): Promise<void> {
  try {
    await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text,
    })
  } catch {
    // 尽力而为，失败不掩盖主流程
  }
}

/** 会话置转人工待接管 + 房间广播（M4 状态机字段的 pending 入口） */
async function markTakeoverPending(
  input: DispatchProjectChatTurnInput,
  reason: string,
): Promise<void> {
  try {
    const conv = await prisma.conversation.update({
      where: { id: input.conversationId },
      data: { humanTakeoverMode: "pending", takeoverPendingReason: reason.slice(0, 300) },
      select: { humanTakeoverMode: true },
    })
    emitProjectRoomEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      eventType: "room.takeover.changed",
      projectId: input.projectId,
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      payload: { mode: conv.humanTakeoverMode, byUserId: null, reason },
      timestamp: new Date().toISOString(),
      version: "1.0",
    })
  } catch (err) {
    logger.warn("[im/project-chat-turn] 转人工标记失败", {
      conversationId: input.conversationId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// 同一会话回合串行（与 chat-turn-consumer 共享同款进程内队列范式，key 隔离）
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

export function dispatchProjectChatTurnAsync(input: DispatchProjectChatTurnInput): void {
  void runSerialized(input.conversationId, () => processProjectChatTurn(input)).catch((err) => {
    logger.error("[im/project-chat-turn] 异步消费未捕获异常", {
      inboundId: input.inboundId,
      conversationId: input.conversationId,
      error: err instanceof Error ? err.message : String(err),
      traceId: input.traceId,
    })
  })
}
