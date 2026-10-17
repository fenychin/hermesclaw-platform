/**
 * Conversation Mutation Service
 */
import { prisma } from "@/lib/prisma"
import { actorFromSession } from "@/lib/server/audit"
import { auditedWrite } from "@/lib/server/audited-write"
import { writeAgentLog } from "@/lib/server/agent-log"
import { isAdmin, type WorkspaceRole } from "@/lib/workspace-roles"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export class ConversationMutationError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "ConversationMutationError" }
}

/** 会话查看者身份（2026-10-15 项目多用户协作：项目共享会话对项目成员只读开放） */
export interface ConversationViewer {
  workspaceId: string
  userId?: string
  role?: WorkspaceRole
}

export async function getConversation(id: string, viewer: ConversationViewer) {
  const conversation = await prisma.conversation.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: "asc" } } } })
  if (!conversation) throw new ConversationMutationError(404, "对话不存在")
  // P0 安全修复（2026-09-03）：fail-closed。原先 `userId &&` 使未传 userId 的调用
  // （匿名请求）完全跳过归属校验；现在无 userId 一律拒绝，归属不符一律 403。
  if (!viewer.userId) throw new ConversationMutationError(401, "未登录或会话已过期")
  const isCreator = conversation.userId === viewer.userId
  if (!isCreator) {
    // 2026-10-15 项目多用户协作：项目共享会话对本项目成员只读可见；
    // 个人非项目会话维持创建者单用户隔离（管理员也不例外，保护个人隐私）。
    const projectShared =
      Boolean(conversation.projectId) &&
      conversation.workspaceId === viewer.workspaceId &&
      (isAdmin(viewer.role ?? "VIEWER") ||
        Boolean(
          await prisma.projectMember.findUnique({
            where: { projectId_userId: { projectId: conversation.projectId!, userId: viewer.userId } },
            select: { id: true },
          }),
        ))
    if (!projectShared) throw new ConversationMutationError(403, "无权访问此对话")
  }
  const traces = await prisma.reasoningTrace.findMany({ where: { messageId: { in: conversation.messages.map((m) => m.id) } } })
  const traceMap = new Map<string, { traceId: string; steps: unknown; totalDurationMs: number | null }>()
  for (const t of traces) if (t.messageId) traceMap.set(t.messageId, { traceId: t.traceId, steps: typeof t.steps === 'string' ? JSON.parse(t.steps) : t.steps, totalDurationMs: t.totalDurationMs })
  return { ...conversation, messages: conversation.messages.map((m) => ({ ...m, trace: traceMap.get(m.id) || null })) }
}

export async function deleteConversation(id: string, userId?: string) {
  const existing = await prisma.conversation.findUnique({ where: { id } })
  if (!existing) throw new ConversationMutationError(404, "对话不存在")
  // P0 安全修复（2026-09-03）：fail-closed（与 getConversation 同一修复）。
  if (!userId) throw new ConversationMutationError(401, "未登录或会话已过期")
  if (existing.userId !== userId) throw new ConversationMutationError(403, "无权删除此对话")
  await prisma.conversationMessage.deleteMany({ where: { conversationId: id } })
  await prisma.conversation.delete({ where: { id } })
}

export async function patchConversation(id: string, workspaceId: string, userId: string | undefined, body: { projectId?: string | null; title?: string }) {
  const existing = await prisma.conversation.findFirst({ where: { id, workspaceId } })
  if (!existing) throw new ConversationMutationError(404, "对话不存在")
  // 关键修复：用户级数据隔离检查
  if (userId && existing.userId !== userId) throw new ConversationMutationError(403, "无权修改此对话")
  const updateData: Record<string, unknown> = {}
  if (body.projectId !== undefined) updateData.projectId = body.projectId
  if (body.title !== undefined) updateData.title = body.title
  if (Object.keys(updateData).length === 0) throw new ConversationMutationError(400, "无有效更新字段")
  const actor = await actorFromSession()
  const conversation = await auditedWrite({ actor, action: AuditAction.CONVERSATION_UPDATE, targetType: "conversation", targetId: id, riskLevel: "low", automationLevel: "L2", triggeredBy: "user", workspaceId, detail: `更新对话: ${id}`, contextSnapshot: updateData }, () => prisma.conversation.update({ where: { id }, data: updateData, include: { _count: { select: { messages: true } } } }))
  void writeAgentLog({ workspaceId, source: "conversation", taskName: "对话更新", status: "success", duration: "0s", detail: `关联项目: ${body.projectId ?? "解除关联"}`, riskLevel: "low" })
  return conversation
}
