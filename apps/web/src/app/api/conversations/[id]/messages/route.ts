import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { ConversationMessageSchema, validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { auditedWrite } from "@/lib/server/audited-write"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: conversationId } = await params
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)

    const rawBody = await request.json()
    const parsed = validateBody(rawBody, ConversationMessageSchema)
    if (parsed instanceof Response) return parsed
    const body = parsed

    // 2026-10-15 项目多用户协作：创建者本人，或项目共享会话的项目成员（MEMBER 可写）
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, workspaceId: ctx.workspaceId },
    })
    if (!conversation) return errorResponse("对话不存在或无权访问", 404)
    const isCreator = conversation.userId !== null && conversation.userId === ctx.userId
    if (!isCreator) {
      if (!conversation.projectId || !ctx.userId) return errorResponse("对话不存在或无权访问", 404)
      const membership = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId: conversation.projectId, userId: ctx.userId } },
        select: { role: true },
      })
      if (!membership || membership.role === "VIEWER") return errorResponse("对话不存在或无权访问", 404)
    }

    // 发送者归属：user 消息由服务端派生（不信任客户端）；assistant 消息可选携带 agentId（校验归属 workspace）
    let senderUserId: string | null = null
    let senderName: string | null = null
    let senderAgentId: string | null = null
    if (body.role === "user") {
      senderUserId = ctx.userId ?? null
      if (ctx.userId) {
        const me = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } })
        senderName = me?.name ?? null
      }
    } else if (body.senderAgentId) {
      const agent = await prisma.agent.findFirst({
        where: { id: body.senderAgentId, workspaceId: ctx.workspaceId },
        select: { id: true, name: true },
      })
      if (agent) { senderAgentId = agent.id; senderName = agent.name }
    }

    const messageId = crypto.randomUUID()
    const actor = await actorFromSession()
    const message = await auditedWrite(
      {
        actor,
        action: AuditAction.CONVERSATION_MESSAGE,
        targetType: "conversation",
        targetId: conversationId,
        riskLevel: "low",
        automationLevel: "L2",
        triggeredBy: "user",
        workspaceId: ctx.workspaceId,
        detail: `追加消息至对话 ${conversationId}`,
      },
      async () => {
        const created = await prisma.conversationMessage.create({
          data: {
            id: messageId,
            workspaceId: ctx.workspaceId,
            conversationId,
            role: body.role,
            content: body.content,
            senderUserId,
            senderAgentId,
            senderName,
            taskId: body.taskId ?? null,
            workflowRunId: body.workflowRunId ?? null,
            traceId: body.traceId ?? null,
          },
        })
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        })
        return created
      },
    )

    if (body.trace?.traceId) {
      // ReasoningTrace.traceId 是 @unique；同 traceId 在多轮持久化（pending 重放 / SSE 重连重发）
      // 中可能重复到达，改用 upsert 保证幂等，避免唯一键冲突导致整条消息丢失。
      try {
        await prisma.reasoningTrace.upsert({
          where: { traceId: body.trace.traceId },
          create: {
            traceId: body.trace.traceId,
            conversationId,
            messageId,
            workspaceId: ctx.workspaceId,
            steps: body.trace.steps,
            totalDurationMs: body.trace.totalDurationMs || null,
          },
          update: {},
        })
      } catch (traceErr) {
        logger.warn("[messages] 保存 reasoningTrace 失败 (非致命错误):", {
          error: traceErr instanceof Error ? traceErr.message : String(traceErr),
        })
      }
    }

    return successResponse({ message }, 201)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/conversations/[id]/messages: 失败", {
      error: error instanceof Error ? error.message : error,
      stack: error instanceof Error ? error.stack : undefined,
      conversationId,
    })
    // CLAUDE.md §14.4：三段式错误；非生产环境暴露原始原因便于排查，生产环境隐藏内部细节。
    const isProd = process.env.NODE_ENV === "production"
    return errorResponse(isProd ? "服务器内部错误" : `服务器内部错误：${error instanceof Error ? error.message : String(error)}`)
  }
}
