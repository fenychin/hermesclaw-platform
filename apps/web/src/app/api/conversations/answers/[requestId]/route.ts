/**
 * GET /api/conversations/answers/[requestId]
 *
 * Domain: Hermes — 回答快照查询端点
 *
 * HermesClaw V3 第 2 批新增。
 * 基于 requestId 查询已持久化的 AnswerViewModel 快照。
 * 用途：
 * - SSE 中断后客户端查询最终回答
 * - 幂等重放验证
 *
 * 权限：MEMBER 及以上（withRBAC）
 * 安全：workspaceId 从服务端 WorkspaceContext 获取，不信任前端
 *
 * 返回：
 * - 200：AnswerPersistenceRecord（含完整 AnswerViewModel）
 * - 404：快照不存在或不属于当前 workspace
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { findAnswerSnapshotByRequestId } from "@/lib/server/answer-persistence"

interface AnswerRouteParams {
  requestId: string
}

export const GET = withRBAC<RouteContext<AnswerRouteParams>>(
  async (_request, ctx, routeContext) => {
    const { requestId } = await routeContext.params

    if (!requestId || requestId.length === 0) {
      return Response.json(
        { success: false, error: "INVALID_REQUEST_ID", message: "requestId 不能为空" },
        { status: 400 },
      )
    }

    const snapshot = await findAnswerSnapshotByRequestId(requestId, ctx.workspaceId)

    if (!snapshot) {
      return Response.json(
        {
          success: false,
          error: "SNAPSHOT_NOT_FOUND",
          message: "未找到对应的回答快照",
        },
        { status: 404 },
      )
    }

    return Response.json({
      success: true,
      data: snapshot,
    })
  },
  "MEMBER",
)
