/**
 * GET /api/conversations/[id]/messages/[messageId]/projection
 *
 * 方案 A：Hermes ConversationProjection —— Typed Blocks 架构。
 *
 * 为指定消息生成结构化 ConversationProjection（4 类 block + ProjectionMeta）。
 * 取代前端从 content 字符串猜测执行事实的旧模式。
 *
 * 审计日志点（PR-1B-E）：
 * - conversation.projection.read：读取投影成功
 * - conversation.projection.cross_workspace_denied：跨 workspace 读取拒绝
 *
 * 注意：审计日志不记录 answer.markdown、代码正文、执行 payload，
 * 只记录 block 类型、数量、引用 ID 和 trace。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import { projectConversation } from "@/lib/server/conversation-projection"
import { writeAuditLog } from "@/lib/server/audit"

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const { id, messageId } = await params
    const ctx = await buildWorkspaceContext(_request)

    // 查询消息（带 workspaceId 隔离 + conversationId 校验）
    const message = await prisma.conversationMessage.findFirst({
      where: {
        id: messageId,
        conversationId: id,
        workspaceId: ctx.workspaceId,
      },
      select: {
        id: true,
        content: true,
        taskId: true,
        workflowRunId: true,
        traceId: true,
      },
    })

    if (!message) {
      // 审计日志：跨 workspace 读取拒绝（或消息不存在）
      // PR-1B 修正：明确拒绝原因分类，区分资源不存在 / conversation/message 不匹配 / 越权读取
      // traceId 优先从请求头获取（调用方透传），否则标记 unknown（安全审计可追溯）
      const deniedTraceId =
        _request.headers.get("x-trace-id") ?? "unknown"

      await writeAuditLog({
        actor: ctx.userId ?? "unknown",
        action: "conversation.projection.cross_workspace_denied",
        targetType: "conversation",
        targetId: messageId,
        workspaceId: ctx.workspaceId,
        detail: `attempted read projection for conversation=${id} message=${messageId}`,
        riskLevel: "medium",
        triggeredBy: "user",
        // 拒绝原因分类（不记录正文，只记录结构化拒绝元信息）
        contextSnapshot: {
          outcome: "denied",
          reasonCode: "WORKSPACE_SCOPE_MISMATCH",
          targetMessageId: messageId,
          requestedConversationId: id,
          actorId: ctx.userId ?? "unknown",
          workspaceId: ctx.workspaceId,
          traceId: deniedTraceId,
        },
      }).catch(() => {}) // 审计日志失败不影响主流程

      return errorResponse("消息不存在或无权访问", 404)
    }

    // 生成投影（透传 workspaceId 给投影服务做 RBAC 隔离查询）
    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      taskId: message.taskId,
      workflowRunId: message.workflowRunId,
      traceId: message.traceId,
      workspaceId: ctx.workspaceId,
    })

    // 审计日志：读取投影成功（不记录正文内容，只记录 block 类型和数量）
    await writeAuditLog({
      actor: ctx.userId ?? "unknown",
      action: "conversation.projection.read",
      targetType: "conversation",
      targetId: messageId,
      workspaceId: ctx.workspaceId,
      detail: `blocks=${projection.blocks.map(b => b.kind).join(",")}`,
      workflowRunId: projection.workflowRunId ?? undefined,
      traceId: projection.traceId ?? undefined,
      triggeredBy: "user",
    }).catch(() => {}) // 审计日志失败不影响主流程

    return successResponse({ projection })
  } catch (e) {
    console.error("[conversation-projection] 投影生成失败:", e)
    return errorResponse("投影生成失败")
  }
}
