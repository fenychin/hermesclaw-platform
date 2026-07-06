/**
 * /api/openclaw/sessions/[sessionId]/events
 *
 * - GET 查询投递会话关联的事件流（默认从 AuditLog 读取）
 *
 * 业务语义：返回该投递会话的生命周期事件，包括：
 * - session.created / session.ended / session.expired
 * - 双写不一致日志
 * - 关联的 connector.execute / task.dispatch / proposal.* 审计事件
 *
 * 响应格式遵循 CLAUDE.md §14.2 / §14.3：业务语言字段，详情通过 expand 暴露。
 */

import { NextRequest, NextResponse } from "next/server"
import {
  buildWorkspaceContext,
  ForbiddenError,
} from "@/lib/workspace"
import { listDeliverySessionEvents } from "@/lib/server/sessions/sessions-service"

export const dynamic = "force-dynamic"

interface Params {
  sessionId: string
}

/**
 * GET /api/openclaw/sessions/[sessionId]/events?limit=50
 *
 * 返回事件数量上限 200，默认 50。
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<Params> },
): Promise<Response> {
  const { sessionId } = await ctx.params
  if (!sessionId || sessionId.trim().length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "sessionId 路径参数无效",
          reason: "sessionId 不能为空",
          nextStep: "请在 URL 路径中提供有效的 sessionId",
        },
      },
      { status: 400 },
    )
  }

  let workspaceCtx
  try {
    workspaceCtx = await buildWorkspaceContext(req)
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "无权限访问会话事件",
            reason: err.message,
            nextStep: "请确认当前用户已加入目标工作空间",
          },
        },
        { status: 403 },
      )
    }
    throw err
  }

  // 解析 limit
  const url = new URL(req.url)
  const limitStr = url.searchParams.get("limit")
  let limit = 50
  if (limitStr) {
    const n = parseInt(limitStr, 10)
    if (Number.isNaN(n) || n <= 0 || n > 200) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "limit 参数不合法",
            reason: "limit 必须为 1-200 之间的整数",
            nextStep: "请调整 limit 或省略（默认 50）",
          },
        },
        { status: 400 },
      )
    }
    limit = n
  }

  try {
    const events = await listDeliverySessionEvents(
      workspaceCtx.workspaceId,
      sessionId,
      limit,
    )

    return NextResponse.json({
      ok: true,
      data: {
        sessionId,
        events,
        count: events.length,
        /** 业务语言提示 */
        hint:
          events.length === 0
            ? "此会话暂无关联事件，可能是新建会话尚未触发任何动作"
            : undefined,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "查询会话事件失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 },
    )
  }
}