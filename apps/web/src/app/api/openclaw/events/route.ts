import { subscribeEvents, unsubscribeEvents, sendHeartbeat } from '@hermesclaw/openclaw-adapter'
import { rateLimit } from '@/lib/rate-limit'; import { logger } from '@/lib/logger'
import { withRBAC } from '@/lib/server/api-handler'
import type { WorkspaceContext } from '@/lib/workspace'

const HEARTBEAT_INTERVAL_MS = 30_000; const encoder = new TextEncoder()

/**
 * OpenClaw 执行事件流 SSE。
 *
 * 2026-08-10 安全加固：此前零鉴权，仅 IP 限流——任何未登录连接者都能订阅
 * agent 执行事件流。现用 withRBAC 强制登录（未登录 401）。
 *
 * 说明：事件按 agentId / workflowRunId 过滤是选择「接收哪些事件」，
 * 事件内容本身是执行轨迹（含 taskId/runtimeId/status 等运行时元数据），
 * 不直接含租户业务数据；登录门禁已堵住「未授权订阅」这一越权入口。
 * 若未来事件承载租户级敏感 payload，需在 ExecutionEvent 契约补充 workspaceId
 * 并按租户过滤（见 packages/event-contracts/src/execution-event.ts）。
 */
export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext): Promise<Response> => {
  if (!ctx.userId) {
    return new Response(JSON.stringify({ error: '未登录' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const ip = req.headers.get('x-forwarded-for') || 'unknown'
  const limit = process.env.NODE_ENV === 'development' ? 60 : 15
  if (!rateLimit(ip, limit, 60_000)) return new Response(JSON.stringify({ error: 'SSE 连接过于频繁' }), { status: 429, headers: { 'Content-Type': 'application/json' } })
  const { searchParams } = new URL(req.url); const agentId = searchParams.get('agentId') ?? undefined; const workflowRunId = searchParams.get('workflowRunId') ?? undefined
  const connectionId = crypto.randomUUID(); let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  const stream = new ReadableStream({
    start(controller) {
      subscribeEvents(connectionId, controller, { agentId, workflowRunId })
      controller.enqueue(encoder.encode(`:ok ${connectionId}\n\n`))
      heartbeatTimer = setInterval(() => sendHeartbeat(connectionId), HEARTBEAT_INTERVAL_MS)
    },
    cancel(reason) { if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null } unsubscribeEvents(connectionId); logger.info('[OpenClaw SSE] 连接关闭', { connectionId }) },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' } })
}, "MEMBER")
