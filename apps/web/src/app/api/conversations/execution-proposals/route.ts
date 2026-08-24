/**
 * POST /api/conversations/execution-proposals
 * Domain: Hermes
 * Role: MEMBER
 *
 * 创建执行提案。永远不执行。
 * approval_required 可返回 202，但必须明确"等待审批，未执行"。
 *
 * 说明：本端点原为 /api/conversations/answers/[answerId]/proposals，
 * 因与同层 /api/conversations/answers/[requestId] 使用不同 slug 名，
 * 触发 Next.js "different slug names for the same dynamic path" 错误，
 * 导致全站动态路由构建失败。answerId 语义与 requestId 不同，故本端点
 * 独立为顶层资源，answerId 从请求体 body 提供（route 内已校验一致性）。
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { ExecutionProposalCreateRequestSchema } from "@orrix/agent-os/event-contracts"
import {
  createExecutionProposal,
  AnswerNotFoundError,
} from "@/lib/server/execution-proposal-service"

export const POST = withRBAC<RouteContext<Record<string, never>>>(
  async (request, ctx) => {
    let parsed
    try {
      parsed = ExecutionProposalCreateRequestSchema.parse(await request.json())
    } catch {
      return Response.json(
        { success: false, error: "INVALID_REQUEST" },
        { status: 400 },
      )
    }

    const answerId = parsed.answerId
    if (!answerId || answerId.length === 0) {
      return Response.json(
        { success: false, error: "INVALID_REQUEST", message: "answerId 不能为空" },
        { status: 400 },
      )
    }

    try {
      const result = await createExecutionProposal({
        workspaceId: ctx.workspaceId,
        actorId: ctx.userId ?? "system",
        answerId,
        conversationId: parsed.conversationId,
        intent: parsed.intent,
        clientRequestId: parsed.clientRequestId,
      })

      switch (result.status) {
        case "approved":
          return Response.json(
            { success: true, data: result },
            { status: 200 },
          )
        case "approval_required":
          return Response.json(
            { success: true, data: result, message: "等待审批，未执行" },
            { status: 202 },
          )
        case "blocked":
          return Response.json(
            { success: true, data: result, message: "提案已阻断" },
            { status: 202 },
          )
        default:
          return Response.json(
            { success: true, data: result },
            { status: 200 },
          )
      }
    } catch (error) {
      if (error instanceof AnswerNotFoundError) {
        return Response.json(
          { success: false, error: "ANSWER_NOT_FOUND" },
          { status: 404 },
        )
      }
      throw error
    }
  },
  "MEMBER",
)
