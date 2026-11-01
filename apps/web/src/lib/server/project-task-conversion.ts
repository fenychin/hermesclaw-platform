/**
 * 群聊决议 → 任务转化服务（P2-10，2026-10-29）
 *
 * 职责：把项目群聊房间中的一条「决议」消息（Agent 回复 / 真人拍板）确定性地转化为
 * 项目任务系统中的真实任务 —— 全程不经过 LLM，标题/描述均为消息原文的机械派生，
 * 从根上排除幻觉（呼应本批审查「不能无中生有」红线）。
 *
 * 链路闭环：
 * - 溯源血缘：task.source="room_chat"、relatedType="room_message"、relatedId=messageId，
 *   任务可回溯到决议原文（与讨论引擎行动项的 discussion_report 血缘对称）；
 * - 幂等去重：同一条消息重复点击只落一条任务（按 relatedId 精确查重）；
 * - 房间回流：创建成功后 room.task.created 事件广播回群聊（复用 P2-9 事件族）；
 * - 审计：复用 task.create 二阶段审计（与 POST /api/tasks 同款）。
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { emitTaskRoomEvent } from "@/lib/server/task-room-events"

export class ProjectTaskConversionError extends Error {
  constructor(
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message)
    this.name = "ProjectTaskConversionError"
  }
}

/** 任务标题最大长度（超出截断加省略号） */
const TASK_TITLE_MAX_CHARS = 50
/** 任务描述最大长度（消息原文截断，防溢出） */
const TASK_DESCRIPTION_MAX_CHARS = 2000

/**
 * 从消息内容确定性派生任务标题（纯函数，无 LLM）：
 * 去除 markdown 修饰与列表序号 → 取首个非空行 → 截断。
 */
export function deriveTaskTitle(content: string): string {
  const firstLine = content
    .split("\n")
    .map((line) =>
      line
        .replace(/[*_`~#>|]/g, "")
        .replace(/^\s*(?:[-*+]|\d+[.、)）])\s*/, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .trim(),
    )
    .find((line) => line.length > 0)
  const base = firstLine || "群聊决议"
  return base.length > TASK_TITLE_MAX_CHARS
    ? `${base.slice(0, TASK_TITLE_MAX_CHARS)}…`
    : base
}

export interface ConvertRoomMessageInput {
  projectId: string
  workspaceId: string
  /** 群聊会话 ID（房间或客服会话；必须属于本项目） */
  conversationId: string
  /** 待转化的决议消息 ID（必须属于该会话） */
  messageId: string
}

export interface ConvertRoomMessageResult {
  task: { id: string; title: string; status: string; projectId: string | null }
  /** true = 该消息此前已转过任务，幂等返回既有任务 */
  deduped: boolean
}

export async function convertRoomMessageToTask(
  input: ConvertRoomMessageInput,
): Promise<ConvertRoomMessageResult> {
  // 1. 会话必须属于本项目（防跨项目/跨租户伪造转化来源）
  const conversation = await prisma.conversation.findFirst({
    where: { id: input.conversationId, projectId: input.projectId, workspaceId: input.workspaceId },
    select: { id: true },
  })
  if (!conversation) throw new ProjectTaskConversionError(404, "会话不存在或不属于该项目")

  // 2. 消息必须属于该会话
  const message = await prisma.conversationMessage.findFirst({
    where: { id: input.messageId, conversationId: input.conversationId },
    select: { id: true, content: true, senderName: true, createdAt: true },
  })
  if (!message) throw new ProjectTaskConversionError(404, "消息不存在")

  // 3. 幂等去重：同一条消息只落一条任务
  const existing = await prisma.task.findFirst({
    where: { workspaceId: input.workspaceId, relatedType: "room_message", relatedId: input.messageId },
    select: { id: true, title: true, status: true, projectId: true },
  })
  if (existing) return { task: existing, deduped: true }

  const title = deriveTaskTitle(message.content)
  const description = message.content.length > TASK_DESCRIPTION_MAX_CHARS
    ? `${message.content.slice(0, TASK_DESCRIPTION_MAX_CHARS)}…（原文已截断）`
    : message.content

  const actor = await actorFromSession()
  const taskId = randomUUID()
  // 4. 二阶段审计（与 POST /api/tasks 同款：task.create pending → success/failed）
  const audit = await createAuditEntry({
    actor,
    action: "task.create",
    targetType: "task",
    targetId: taskId,
    detail: `群聊决议转任务: ${title}`,
    riskLevel: "low",
    workspaceId: input.workspaceId,
    automationLevel: "L2",
    triggeredBy: "user",
    contextSnapshot: {
      title,
      source: "room_chat",
      relatedType: "room_message",
      relatedId: input.messageId,
      conversationId: input.conversationId,
      senderName: message.senderName,
    },
  })

  try {
    const task = await prisma.task.create({
      data: {
        id: taskId,
        workspaceId: input.workspaceId,
        title,
        description,
        status: "OPEN",
        priority: "MEDIUM",
        source: "room_chat",
        relatedType: "room_message",
        relatedId: input.messageId,
        projectId: input.projectId,
      },
    })
    await updateAuditEntry({ auditId: audit.auditId, status: "success", contextSnapshot: { taskId, title, status: "OPEN" } })

    // 5. 房间回流：群聊里即时出现任务通知（P2-9 事件族）
    emitTaskRoomEvent(input.projectId, input.workspaceId, "room.task.created", {
      taskId,
      title,
      status: "OPEN",
      byName: message.senderName ?? actor,
    })

    logger.info("[project-task-conversion] 群聊决议已转任务", {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      taskId,
    })
    return { task: { id: task.id, title: task.title, status: task.status, projectId: task.projectId }, deduped: false }
  } catch (err) {
    await updateAuditEntry({ auditId: audit.auditId, status: "failed", detail: `群聊决议转任务失败: ${err instanceof Error ? err.message : "未知错误"}` })
    throw new ProjectTaskConversionError(500, "转任务失败，请稍后重试")
  }
}
