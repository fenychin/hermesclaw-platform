/**
 * 共享入站处理链路（P4-5 抽取）
 *
 * webhook route 与 whatsapp-gateway 共用的「入队 → 分发 → 回执 → 异步派发」核心段：
 * - 入队（channel+messageId 唯一约束幂等，平台重推不重复消费）
 * - routeInboundMessage 分发（命令/绑定/对话/任务/审批）
 * - action.reply 快速 ACK 出站
 * - chat_routed/task_dispatch/approval_decision 异步派发（终态由消费器回写）
 *
 * 调用方差异仅在于 replyTarget 的计算方式（webhook 按渠道特判、
 * WhatsApp 网关直接以 sessionKey 反解结果为目标），故由入参传入。
 */
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import {
  enqueueInboundMessage,
  markInboundProcessing,
  completeInboundMessage,
  failInboundMessage,
  skipInboundMessage,
  reclaimStaleInboundMessages,
} from "./inbound-messages"
import { routeInboundMessage } from "./im-router"
import { sendChannelReply } from "./outbound"
import { dispatchChatTurnAsync } from "./chat-turn-consumer"
import { dispatchProjectChatTurnAsync } from "./project-chat-turn"
import { handleTaskDispatch } from "./task-dispatch-im"
import { handleApprovalDecision } from "./approval-im"
import type { ImChannelCredentials } from "./channel-accounts"

export interface InboundPipelineInput {
  channel: string
  messageId: string
  chatId: string
  senderId: string
  /** 发送者展示名（渠道侧昵称；契约层暂无则传 null，消费端兜底 客户<senderId前6位>） */
  senderName?: string | null
  msgType: string
  text: string | null
  traceId: string | null
  accountId: string | null
  // 出站回执凭据（缺失时仅跳过回执，不阻塞入站）
  replyCredentials: ImChannelCredentials | null
  replyTarget: { receiveIdType: "chat_id" | "open_id"; target: string }
  // 日志来源标识（webhook / whatsapp-gateway）
  source: string
}

export interface InboundPipelineResult {
  inboundId: string | null
  routed: string
  replySent: boolean | null
}

export async function runInboundPipeline(
  input: InboundPipelineInput
): Promise<InboundPipelineResult> {
  const logTag = `[im/${input.source}]`
  let routed: string
  let replySent: boolean | null = null
  let inboundId: string | null = null
  // P5 兜底：随入站流量顺带回收僵死 processing 消息（fire-and-forget，
  // 失败不影响本次入站；无定时器，进程重启后首批消息即可触发清理）
  void reclaimStaleInboundMessages().catch(() => {})
  try {
    const enqueued = await enqueueInboundMessage({
      channel: input.channel,
      messageId: input.messageId,
      chatId: input.chatId,
      senderId: input.senderId,
      msgType: input.msgType,
      text: input.text,
      traceId: input.traceId,
      accountId: input.accountId,
    })
    inboundId = enqueued.message.id

    if (enqueued.deduplicated) {
      routed = "deduplicated"
    } else {
      await markInboundProcessing(inboundId)
      // 2026-10-18 M3：加载渠道账号项目绑定信息（外部客户直路由判定）
      let account: { id: string; workspaceId: string; purpose: string; projectId: string | null; agentId: string | null } | null = null
      if (input.accountId) {
        const acc = await prisma.imChannelAccount.findUnique({
          where: { id: input.accountId },
          select: { id: true, workspaceId: true, purpose: true, projectId: true, agentId: true, enabled: true },
        })
        if (acc?.enabled) account = acc
      }
      const action = await routeInboundMessage({
        channel: input.channel,
        messageId: input.messageId,
        chatId: input.chatId,
        senderId: input.senderId,
        msgType: input.msgType,
        text: input.text,
        traceId: input.traceId,
        account,
      })
      routed = action.kind

      if (action.kind !== "ignored") {
        if (input.replyCredentials) {
          // chat_routed/task_dispatch/approval_decision 的 action.reply 仅为快速 ACK；
          // 其余 kind（bind/help/command_reply）文案即最终回执
          const reply = await sendChannelReply({
            channel: input.channel,
            credentials: input.replyCredentials,
            receiveIdType: input.replyTarget.receiveIdType,
            target: input.replyTarget.target,
            text: action.reply,
          })
          replySent = reply.ok
          if (!reply.ok) {
            logger.warn(`${logTag} 回执发送失败`, {
              channel: input.channel,
              messageId: input.messageId,
              error: reply.error,
              traceId: input.traceId,
            })
          }
        } else {
          logger.warn(`${logTag} 缺少回执凭据，跳过出站回执`, {
            channel: input.channel,
            messageId: input.messageId,
            traceId: input.traceId,
          })
        }

        if (action.kind === "chat_routed") {
          if (input.replyCredentials) {
            // ACK 后异步派发真实对话回合；入站消息保持 processing，
            // 终态（done/failed）由消费器回写
            dispatchChatTurnAsync({
              inboundId,
              channel: input.channel,
              messageId: input.messageId,
              traceId: input.traceId,
              credentials: input.replyCredentials,
              receiveIdType: input.replyTarget.receiveIdType,
              target: input.replyTarget.target,
              conversationId: action.conversationId,
              workspaceId: action.workspaceId,
              userId: action.userId,
              text: input.text ?? "",
            })
          } else {
            // 无凭据既无法 ACK 也无法投递真实回复，直接标记跳过
            await skipInboundMessage(inboundId, "缺少回执凭据，无法执行对话回合")
          }
        } else if (action.kind === "project_chat_routed") {
          // 2026-10-18 M3：项目绑定渠道的消息 → 项目会话（接待 Agent 即答 + 渠道出站 + 房间广播）
          // 2026-11-06：项目成员直聊时携带 senderUserId，消息在项目空间归属到本人
          if (input.replyCredentials) {
            dispatchProjectChatTurnAsync({
              inboundId,
              channel: input.channel,
              messageId: input.messageId,
              traceId: input.traceId,
              credentials: input.replyCredentials,
              receiveIdType: input.replyTarget.receiveIdType,
              target: input.replyTarget.target,
              workspaceId: action.workspaceId,
              projectId: action.projectId,
              agentId: action.agentId,
              conversationId: action.conversationId,
              senderId: input.senderId,
              senderName: action.senderName ?? input.senderName ?? null,
              senderUserId: action.senderUserId ?? null,
              text: input.text ?? "",
            })
          } else {
            await skipInboundMessage(inboundId, "缺少回执凭据，无法执行项目客服回合")
          }
        } else if (action.kind === "task_dispatch") {
          if (input.replyCredentials) {
            // ACK 后异步下发任务；入站消息保持 processing，
            // 终态（done/failed）由 handleTaskDispatch 回写
            void handleTaskDispatch({
              inboundId,
              channel: input.channel,
              messageId: input.messageId,
              traceId: input.traceId,
              credentials: input.replyCredentials,
              receiveIdType: input.replyTarget.receiveIdType,
              target: input.replyTarget.target,
              workspaceId: action.workspaceId,
              userId: action.userId,
              taskText: action.taskText,
            }).catch((err) => {
              logger.error(`${logTag} 任务下发异步处理未捕获异常`, {
                inboundId,
                messageId: input.messageId,
                error: err instanceof Error ? err.message : String(err),
                traceId: input.traceId,
              })
            })
          } else {
            await skipInboundMessage(inboundId, "缺少回执凭据，无法下发任务")
          }
        } else if (action.kind === "approval_decision") {
          if (input.replyCredentials) {
            // ACK 后异步处理审批决策；入站消息保持 processing，
            // 终态（done/failed）由 handleApprovalDecision 回写
            void handleApprovalDecision({
              inboundId,
              channel: input.channel,
              messageId: input.messageId,
              traceId: input.traceId,
              credentials: input.replyCredentials,
              receiveIdType: input.replyTarget.receiveIdType,
              target: input.replyTarget.target,
              workspaceId: action.workspaceId,
              userId: action.userId,
              checkpointId: action.checkpointId,
              decision: action.decision,
            }).catch((err) => {
              logger.error(`${logTag} 审批决策异步处理未捕获异常`, {
                inboundId,
                messageId: input.messageId,
                error: err instanceof Error ? err.message : String(err),
                traceId: input.traceId,
              })
            })
          } else {
            await skipInboundMessage(inboundId, "缺少回执凭据，无法处理审批指令")
          }
        } else {
          await completeInboundMessage(inboundId)
        }
      }
    }
  } catch (routeErr) {
    routed = "error"
    logger.error(`${logTag} 入站分发链路失败`, {
      channel: input.channel,
      messageId: input.messageId,
      error: routeErr instanceof Error ? routeErr.message : String(routeErr),
      traceId: input.traceId,
    })
    if (inboundId) {
      await failInboundMessage(inboundId, routeErr).catch(() => {})
    }
  }

  return { inboundId, routed, replySent }
}
