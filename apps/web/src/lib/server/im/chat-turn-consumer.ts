/**
 * P2：IM 对话回合异步消费器
 *
 * —— webhook 收到 chat_routed 路由结果后，先同步回一条快速 ACK，
 *    再把「runChatTurn 真实回合 → 出站投递 → 队列状态回写」交给本消费器异步执行，
 *    保证 webhook 响应不被 LLM 调用耗时阻塞（IM 平台普遍要求 3~15s 内完成 ACK）。
 *
 * 状态责任：
 * - webhook 侧只负责入队（queued）并置为 processing；
 * - 本消费器是 processing 之后的唯一状态回写方：成功 done / 失败 failed。
 * - 运行形态为进程内 fire-and-forget（本地长驻 Node 服务 + 内网穿透部署形态），
 *   不引入外部消息队列；进程重启会丢失 processing 中的消息（P5 加固阶段处理）。
 */
import { logger } from "@/lib/logger"
import { sendChannelReply } from "./outbound"
import { completeInboundMessage, failInboundMessage } from "./inbound-messages"
import { ChatTurnError, runChatTurn } from "./run-chat-turn"
import type { ImChannelCredentials } from "./channel-accounts"

export interface DispatchChatTurnInput {
  /** ImInboundMessage 主键（processing → done/failed 状态回写目标） */
  inboundId: string
  channel: string
  messageId: string
  traceId: string | null
  credentials: ImChannelCredentials
  receiveIdType: "chat_id" | "open_id"
  target: string
  conversationId: string
  workspaceId: string
  userId: string
  text: string
}

export interface DispatchChatTurnResult {
  ok: boolean
  replySent: boolean
  error?: string
}

// 出站文本长度上限（字符数）：企微 text 消息限 2048 字节（中文约 680 字），保守截断；
// 飞书文本上限宽松，按阅读体验截断；Telegram sendMessage 官方上限 4096 字符；
// Discord message content 官方上限 2000 字符；WhatsApp 个人号文本上限宽松，
// 按阅读体验保守截断；未知渠道用默认值兜底。
const REPLY_CHAR_LIMITS: Record<string, number> = {
  wecom: 600,
  feishu: 4000,
  telegram: 4096,
  discord: 2000,
  whatsapp: 4000,
}
const DEFAULT_REPLY_CHAR_LIMIT = 2000
const TRUNCATE_SUFFIX = "\n\n…（回复过长已截断，请到 Web 端查看完整内容）"

function truncateReply(channel: string, text: string): string {
  const limit = REPLY_CHAR_LIMITS[channel] ?? DEFAULT_REPLY_CHAR_LIMIT
  if (text.length <= limit) return text
  return text.slice(0, limit) + TRUNCATE_SUFFIX
}

// 失败时给用户的兜底提示；ChatTurnError 的文案本身面向用户，直接透出
const FAILURE_NOTICE = "⚠️ 处理你的消息时出现问题，请稍后重试。"

/**
 * 执行一次对话回合消费：runChatTurn → Agent 回复出站 → 队列状态回写。
 *
 * - 回合成功但出站失败：回合已落库（对话历史完整），仍标记 done，replySent=false 供观测；
 * - 回合失败：尽力给用户发失败提示，随后标记 failed（lastError 记录原始错误）。
 */
export async function processChatTurn(
  input: DispatchChatTurnInput
): Promise<DispatchChatTurnResult> {
  try {
    const turn = await runChatTurn({
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      text: input.text,
      traceId: input.traceId,
    })

    const reply = await sendChannelReply({
      channel: input.channel,
      credentials: input.credentials,
      receiveIdType: input.receiveIdType,
      target: input.target,
      text: truncateReply(input.channel, turn.reply),
    })
    if (!reply.ok) {
      logger.warn("[im/chat-turn-consumer] Agent 回复出站失败", {
        inboundId: input.inboundId,
        channel: input.channel,
        messageId: input.messageId,
        assistantMessageId: turn.assistantMessageId,
        error: reply.error,
        traceId: input.traceId,
      })
    }

    await completeInboundMessage(input.inboundId)
    logger.info("[im/chat-turn-consumer] 对话回合消费完成", {
      inboundId: input.inboundId,
      channel: input.channel,
      messageId: input.messageId,
      conversationId: input.conversationId,
      provider: turn.provider,
      model: turn.model,
      replySent: reply.ok,
      traceId: input.traceId,
    })
    return { ok: true, replySent: reply.ok, error: reply.ok ? undefined : reply.error }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)

    // 尽力而为的失败提示：出站失败不掩盖原始错误，也不影响状态回写
    let noticeSent = false
    try {
      const notice = err instanceof ChatTurnError ? `⚠️ ${err.message}` : FAILURE_NOTICE
      const sent = await sendChannelReply({
        channel: input.channel,
        credentials: input.credentials,
        receiveIdType: input.receiveIdType,
        target: input.target,
        text: notice,
      })
      noticeSent = sent.ok
    } catch {
      // 提示发送失败仅记录，继续走失败回写
    }

    await failInboundMessage(input.inboundId, err).catch(() => {})
    logger.error("[im/chat-turn-consumer] 对话回合消费失败", {
      inboundId: input.inboundId,
      channel: input.channel,
      messageId: input.messageId,
      conversationId: input.conversationId,
      error: message,
      noticeSent,
      traceId: input.traceId,
    })
    return { ok: false, replySent: noticeSent, error: message }
  }
}

// 同一会话的回合串行执行：用户连发多条消息时按到达顺序逐个处理，
// 避免并发加载历史导致的上下文竞态与回复乱序（进程内轻量队列，无外部依赖）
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

/**
 * fire-and-forget 派发：webhook 在 ACK 后调用，绝不向调用方抛错。
 * 同会话回合经进程内队列串行化；未捕获异常仅记录日志。
 */
export function dispatchChatTurnAsync(input: DispatchChatTurnInput): void {
  void runSerialized(input.conversationId, () => processChatTurn(input)).catch((err) => {
    logger.error("[im/chat-turn-consumer] 异步消费器未捕获异常", {
      inboundId: input.inboundId,
      channel: input.channel,
      messageId: input.messageId,
      conversationId: input.conversationId,
      error: err instanceof Error ? err.message : String(err),
      traceId: input.traceId,
    })
  })
}
