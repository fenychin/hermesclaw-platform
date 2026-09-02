/**
 * P2：IM 对话回合核心服务（runChatTurn）
 *
 * —— 把「IM 入站文本 → Agent 回复 → 会话落库」收敛为一个可独立调用的闭环，
 *    供 IM 异步消费器（chat-turn-consumer）在 webhook 快速 ACK 之后执行。
 *
 * 与 Web 端 handleChatPost 的关系：
 * - Web 端走 SSE 流式 + 双速路由 + 上下文胶囊等浏览器专属链路，不直接适用于 IM；
 * - 本服务复用其最小依赖集：selectModel 模型路由 / openChatStream 流式调用 /
 *   loadIndustryPrompt + getGovernanceClause 系统提示词 / withLlmUsageContext 用量归属。
 * - 历史消息从 DB 加载（与 Web 端共享同一 Conversation 记录），IM 与网页对话上下文互通。
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { auditedWrite } from "@/lib/server/audited-write"
import { selectModel } from "@/lib/server/model-router"
import { openChatStream, type StreamMessage } from "@/lib/server/llm-provider"
import { withLlmUsageContext } from "@/lib/server/llm-usage-context"
import { loadIndustryPrompt } from "@orrix/agent-os/sdk"
import { getGovernanceClause } from "@/lib/server/agents-md"

/** 参与 LLM 上下文的最近历史消息条数（user+assistant 合计） */
const IM_HISTORY_LIMIT = 20
/** 单回合回复最大生成 token 数 */
const IM_MAX_TOKENS = 2048
/** IM 渠道使用的行业提示词包与 key（与 Web 端 chat-handler 默认一致） */
const IM_PROMPT_PACK = "default"
const IM_PROMPT_KEY = "hermes"

/** IM 对话回合业务错误（消息文案可直接透出给 IM 用户） */
export class ChatTurnError extends Error {}

export interface RunChatTurnInput {
  conversationId: string
  workspaceId: string
  userId: string
  text: string
  traceId?: string | null
}

export interface RunChatTurnResult {
  reply: string
  userMessageId: string
  assistantMessageId: string
  provider: string
  model: string
}

/**
 * 执行一个 IM 对话回合：user 消息落库 → 加载会话历史 → Agent 生成回复 → 回复落库。
 *
 * 状态责任：user 消息先于 LLM 调用落库（LLM 失败时用户消息不丢，重试回合可直接续上下文）。
 * LLM 调用失败 / 空回复抛错，由调用方决定队列状态与用户提示。
 */
export async function runChatTurn(
  input: RunChatTurnInput
): Promise<RunChatTurnResult> {
  // 1. 会话归属校验（workspace + user 双重隔离，与 messages API 同构）
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: input.conversationId,
      workspaceId: input.workspaceId,
      userId: input.userId,
    },
    select: { id: true },
  })
  if (!conversation) {
    throw new ChatTurnError("对话不存在或无权访问")
  }

  // 2. user 消息落库（先于 LLM 调用，失败重试不丢消息）
  const userMessageId = randomUUID()
  await auditedWrite(
    {
      actor: `im:${input.userId}`,
      action: "im.chat.user_message",
      targetType: "conversation",
      targetId: input.conversationId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "user",
      workspaceId: input.workspaceId,
      detail: `IM 渠道消息写入对话 ${input.conversationId}`,
    },
    async () => {
      await prisma.conversationMessage.create({
        data: {
          id: userMessageId,
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          role: "user",
          content: input.text,
          traceId: input.traceId ?? null,
        },
      })
      await prisma.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      })
    }
  )

  // 3. 加载最近历史（刚落库的 user 消息天然在末尾，作为本轮 user 输入）
  const history = await prisma.conversationMessage.findMany({
    where: { conversationId: input.conversationId, role: { in: ["user", "assistant"] } },
    orderBy: { createdAt: "desc" },
    take: IM_HISTORY_LIMIT,
  })
  const messages: StreamMessage[] = history
    .reverse()
    .map((m) => ({ role: m.role, content: m.content }))

  // 4. 系统提示词组装（行业包 + 治理条款；getGovernanceClause 返回值自带 \n\n 前缀）
  const governance = await getGovernanceClause()
  const system = `${loadIndustryPrompt(IM_PROMPT_PACK, IM_PROMPT_KEY) ?? ""}${governance}`

  // 5. 模型路由（与 Web 端 chat 同策略）
  const routing = await selectModel({
    taskType: "chat",
    riskLevel: "low",
    estimatedTokens: Math.ceil((input.text.length + system.length) / 2) + 256,
    workspaceId: input.workspaceId,
  })

  // 6. Agent 流式调用：累积非推理 delta 为完整回复；用量经 AsyncLocalStorage 归属 workspace/user
  let reply = ""
  try {
    await withLlmUsageContext(
      {
        workspaceId: input.workspaceId,
        userId: input.userId,
        product: "Chat",
        sourceLabel: "IM 对话",
      },
      () =>
        openChatStream(
          {
            provider: routing.provider,
            model: routing.model,
            system,
            messages,
            maxTokens: IM_MAX_TOKENS,
          },
          (delta, isReasoning) => {
            if (!isReasoning) reply += delta
          }
        )
    )
  } catch (err) {
    logger.error("[im/run-chat-turn] Agent 流式调用失败", {
      conversationId: input.conversationId,
      provider: routing.provider,
      model: routing.model,
      error: err instanceof Error ? err.message : String(err),
      traceId: input.traceId ?? null,
    })
    throw err
  }

  const trimmedReply = reply.trim()
  if (!trimmedReply) {
    throw new ChatTurnError("Agent 未返回回复内容")
  }

  // 7. assistant 回复落库
  const assistantMessageId = randomUUID()
  await auditedWrite(
    {
      actor: `im:${input.userId}`,
      action: "im.chat.assistant_message",
      targetType: "conversation",
      targetId: input.conversationId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "system",
      workspaceId: input.workspaceId,
      detail: `Agent 回复写入对话 ${input.conversationId}`,
    },
    async () => {
      await prisma.conversationMessage.create({
        data: {
          id: assistantMessageId,
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          role: "assistant",
          content: trimmedReply,
          traceId: input.traceId ?? null,
        },
      })
      await prisma.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      })
    }
  )

  logger.info("[im/run-chat-turn] 对话回合完成", {
    conversationId: input.conversationId,
    userMessageId,
    assistantMessageId,
    provider: routing.provider,
    model: routing.model,
    replyLength: trimmedReply.length,
    traceId: input.traceId ?? null,
  })

  return {
    reply: trimmedReply,
    userMessageId,
    assistantMessageId,
    provider: routing.provider,
    model: routing.model,
  }
}
