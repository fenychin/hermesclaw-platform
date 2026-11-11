export const dynamic = "force-dynamic";

import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { successResponse, errorResponse } from "@/lib/api-utils"
import { ConversationCreateSchema, validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { isAdmin } from "@/lib/workspace-roles"
import { assertProjectAccess } from "@/lib/server/project-access"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { actorFromSession } from "@/lib/server/audit"; import { auditedWrite } from "@/lib/server/audited-write"
import { writeAgentLog } from "@/lib/server/agent-log"
import { captureDeliverableArtifact } from "@/lib/server/deliverable-service"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    // 关键修复：按 userId 隔离，每个用户只能看到自己创建的对话（数据主权原则）
    // 性能修复（2026-09-03）：列表无分页会随历史增长无限膨胀，按最近更新截取前 100 条
    // 2026-10-15 项目多用户协作：项目共享会话对项目成员可见（个人非项目会话维持单用户隔离）——
    //   普通成员：自己创建的 ∪ 自己作为项目成员的项目的会话；
    //   管理员：自己创建的 ∪ workspace 内全部项目会话（个人会话仍按创建者隔离）。
    const ownFilter = { workspaceId: ctx.workspaceId, ...(ctx.userId ? { userId: ctx.userId } : {}) }
    let where: Record<string, unknown> = ownFilter
    if (ctx.userId) {
      let sharedProjectIds: string[] | null = null // null = 管理员：全部项目会话
      if (!isAdmin(ctx.role)) {
        const memberships = await prisma.projectMember.findMany({
          where: { workspaceId: ctx.workspaceId, memberType: "USER", userId: ctx.userId },
          select: { projectId: true },
        })
        sharedProjectIds = memberships.map((m) => m.projectId)
      }
      if (sharedProjectIds === null) {
        where = { OR: [ownFilter, { workspaceId: ctx.workspaceId, projectId: { not: null } }] }
      } else if (sharedProjectIds.length > 0) {
        where = { OR: [ownFilter, { workspaceId: ctx.workspaceId, projectId: { in: sharedProjectIds } }] }
      }
    }
    const conversations = await prisma.conversation.findMany({ where, orderBy: { updatedAt: "desc" }, take: 100, include: { _count: { select: { messages: true } } } })

    // ETag：基于记录数 + 最新 updatedAt，计算代价极低（无需序列化整个列表）
    const latestUpdatedAt = conversations[0]?.updatedAt?.toISOString() ?? "empty"
    const etag = `"${conversations.length}-${latestUpdatedAt}"`
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304 })
    }

    const res = successResponse({ conversations })
    res.headers.set("ETag", etag)
    return res
  } catch (error) { logger.error('GET /api/conversations: 失败', { error: error instanceof Error ? error.message : '未知错误' }); return errorResponse("服务器内部错误") }
}

export async function POST(request: Request) {
  const start = Date.now(); const elapsed = () => `${((Date.now() - start) / 1000).toFixed(1)}s`
  try {
    const ctx = await buildWorkspaceContext(request); const body = requireWritable(ctx.role)
    const rawBody = await request.json()
    const parsed = validateBody(rawBody, ConversationCreateSchema)
    if (parsed instanceof Response) return parsed; const { title, projectId, initialMessage, messages } = parsed
    // 2026-10-15 项目多用户协作：挂载项目的会话要求项目成员资格（MEMBER+，管理员豁免）
    if (projectId) {
      const gate = await assertProjectAccess(ctx, projectId, "MEMBER")
      if (gate instanceof Response) return gate
    }
    const conversationId = crypto.randomUUID(); const actor = await actorFromSession()
    const messagesWithId = messages?.map((m) => ({ id: crypto.randomUUID(), role: m.role, content: m.content, trace: m.trace, taskId: m.taskId ?? null, workflowRunId: m.workflowRunId ?? null, traceId: m.traceId ?? null }))
    const conversation = await auditedWrite({ actor, action: AuditAction.CONVERSATION_CREATE, targetType: "conversation", targetId: conversationId, riskLevel: "low", automationLevel: "L2", triggeredBy: "user", workspaceId: ctx.workspaceId, detail: `创建对话: ${title}` }, async () => {
      // 关键修复：创建对话时必须设置 userId，实现用户级数据隔离
      const created = await prisma.conversation.create({ data: { id: conversationId, workspaceId: ctx.workspaceId, userId: ctx.userId!, title, projectId, messages: messagesWithId?.length ? { create: messagesWithId.map((m) => ({ id: m.id, workspaceId: ctx.workspaceId, role: m.role, content: m.content, taskId: m.taskId ?? null, workflowRunId: m.workflowRunId ?? null, traceId: m.traceId ?? null })) } : initialMessage ? { create: { id: crypto.randomUUID(), workspaceId: ctx.workspaceId, role: "user", content: initialMessage } } : undefined }, include: { _count: { select: { messages: true } } } })
      return created
    }, { onSuccess: (c) => ({ detail: `对话已创建: ${c.id}` }) })
    if (messagesWithId) {
      // 我的产物沉淀（2026-11-03）：import 链路（首条消息 / pending 回放）中
      // assistant 消息带完整 HTML 交付物时自动存入「我的产物」。fail-safe + 幂等。
      for (const m of messagesWithId) {
        if (m.role !== "assistant") continue;
        await captureDeliverableArtifact({
          workspaceId: ctx.workspaceId,
          conversationId,
          messageId: m.id,
          assistantContent: m.content,
          sourcePrompt: messagesWithId.find((x) => x.role === "user")?.content ?? null,
          createdByUserId: ctx.userId ?? null,
        });
      }
      for (const m of messagesWithId) {
        if (m.trace?.traceId) {
          // ReasoningTrace.traceId 是 @unique；同 traceId 在多轮持久化（pending 重放 / SSE 重连重发）
          // 中可能重复到达，改用 upsert 保证幂等，避免唯一键冲突导致整条消息丢失。
          try {
            await prisma.reasoningTrace.upsert({
              where: { traceId: m.trace.traceId },
              create: { traceId: m.trace.traceId, conversationId, messageId: m.id, workspaceId: ctx.workspaceId, steps: m.trace.steps, totalDurationMs: m.trace.totalDurationMs || null },
              update: {},
            })
          } catch (traceErr) {
            logger.warn(`[conversations] 保存 reasoningTrace 失败 (非致命错误):`, { error: traceErr instanceof Error ? traceErr.message : String(traceErr) })
          }
        }
      }
    }
    void writeAgentLog({ workspaceId: ctx.workspaceId, source: "conversation", taskName: "对话创建", status: "success", duration: elapsed(), detail: conversation.title, riskLevel: "low" })
    return successResponse({ conversation }, 201)
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403);
    logger.error('POST /api/conversations: 失败', { error: error instanceof Error ? error.message : error, stack: error instanceof Error ? error.stack : undefined });
    // CLAUDE.md §14.4：三段式错误，至少在非生产环境暴露原始原因便于排查；
    // 生产环境仍隐藏真实异常，避免泄露内部细节。
    const isProd = process.env.NODE_ENV === "production";
    return errorResponse(isProd ? "服务器内部错误" : `服务器内部错误：${error instanceof Error ? error.message : String(error)}`)
  }
}
