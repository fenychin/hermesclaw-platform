/**
 * GET /api/projects/[id]/chat/stream — 项目房间 SSE 实时流
 *
 * 事件族（project-chat-emitter）：
 * - room.message.created  消息创建（真人/Agent/渠道客户）
 * - room.agent.thinking   Agent 思考流增量（节流）
 * - room.takeover.changed 客服接管状态变更（M4）
 *
 * 鉴权与防护（对齐 /api/runtime/instances/events 已验证模式）：
 * - buildWorkspaceContext 登录态 + userId 主限流 key（SSE 连接 60/min dev、15/min prod）
 * - 项目成员校验（VIEWER 可读）——非成员 404 防枚举
 * - 首帧 DB 快照（房间最近消息），断线重连由客户端 ?since= 从 messages API 补偿
 * - 30s keepalive 注释帧防代理切断
 *
 * @module apps/web
 */
import { NextRequest } from "next/server"
import { logger } from "@/lib/logger"
import { rateLimit } from "@/lib/rate-limit"
import { buildWorkspaceContext } from "@/lib/workspace"
import { resolveProjectAccess } from "@/lib/server/project-access"
import {
  subscribeProjectRoomEvents,
  unsubscribeProjectRoomEvents,
} from "@/lib/server/project-chat-emitter"
import {
  getOrCreateProjectRoom,
  listProjectRoomMessages,
} from "@/lib/server/project-chat-service"

const KEEPALIVE_INTERVAL_MS = 30_000
const SNAPSHOT_LIMIT = 50

export async function GET(req: NextRequest): Promise<Response> {
  // 1. 登录态 + workspace 上下文
  const ctx = await buildWorkspaceContext(req)
  if (!ctx.userId || ctx.userId === "anonymous") {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 2. 限流（userId 主 key，与 runtime SSE 路由同款）
  const rateLimitKey =
    ctx.userId && ctx.userId !== "dev-bypass-user"
      ? `sse:project-room:user:${ctx.userId}`
      : `sse:project-room:ip:${req.headers.get("x-forwarded-for") || "unknown"}`
  const limit = process.env.NODE_ENV === "development" ? 60 : 15
  if (!rateLimit(rateLimitKey, limit, 60_000)) {
    return new Response(JSON.stringify({ error: "SSE 连接过于频繁" }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 3. 项目成员校验（VIEWER 可订阅；非成员 404 防枚举）
  //    projectId 优先取 query（SSE fetch 传参），兜底解析路径段 /api/projects/<id>/chat/stream
  const { searchParams } = new URL(req.url)
  const projectId =
    searchParams.get("projectId") || req.nextUrl.pathname.split("/")[3] || ""
  const access = await resolveProjectAccess(ctx, projectId)
  if (!access.ok) {
    return new Response(JSON.stringify({ error: access.message }), {
      status: access.status,
      headers: { "Content-Type": "application/json" },
    })
  }

  // 4. 目标会话：query conversationId（客服会话）或默认房间
  let conversationId = searchParams.get("conversationId")
  if (!conversationId) {
    const room = await getOrCreateProjectRoom(projectId, ctx.workspaceId)
    conversationId = room.id
  }

  const connectionId = crypto.randomUUID()
  const encoder = new TextEncoder()
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null

  const stream = new ReadableStream({
    async start(controller) {
      // 4a. 订阅房间事件（项目 + 会话双维过滤）
      subscribeProjectRoomEvents(connectionId, controller, {
        workspaceId: ctx.workspaceId,
        projectId,
        conversationId,
      })

      // 4b. 首帧快照：房间最近消息（订阅即看到，避免轮询空白期）
      try {
        const messages = await listProjectRoomMessages(projectId, conversationId, { limit: SNAPSHOT_LIMIT })
        controller.enqueue(
          encoder.encode(
            `event: room.snapshot\ndata: ${JSON.stringify({ conversationId, messages })}\n\n`,
          ),
        )
      } catch (err) {
        logger.error("[SSE project-room] snapshot 失败", {
          projectId,
          conversationId,
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 4c. keepalive（注释帧）
      controller.enqueue(encoder.encode(`:ok ${connectionId}\n\n`))
      keepaliveTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`:keepalive ${Date.now()}\n\n`))
        } catch {
          // controller 已关闭，cancel 触发清理
        }
      }, KEEPALIVE_INTERVAL_MS)
    },
    cancel() {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
      unsubscribeProjectRoomEvents(connectionId)
      logger.info("[SSE project-room] 连接关闭", { connectionId, projectId })
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
