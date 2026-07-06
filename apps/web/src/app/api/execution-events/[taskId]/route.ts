/**
 * @deprecated 此路由已被废弃 —— 实际消费方已迁移至 WebSocket。
 *
 * 历史：
 * - 旧版 /api/execution-events/[taskId] SSE 路由（仅在仓库内零订阅方）
 * - 实际消费方：apps/web/src/hooks/useExecutionEvents.ts:14
 *   `new WebSocket(`${wsUrl}/ws/tasks/${taskId}/events`)`
 *
 * 为避免生产构建期引用风险，保留路由文件，但 GET 直接返回 HTTP 410 Gone，
 * 引导客户端使用正确的 WebSocket 端点。
 *
 * 治理：
 * - CLAUDE.md §3.2（目录边界）：API 路由不允许删除（生产构建期引用风险）
 * - CLAUDE.md §14.4（错误与拒绝信息规范）：明确告知客户端下一步操作
 */
import { NextRequest } from "next/server"

export const runtime = "nodejs"

export async function GET(
  _request: NextRequest,
  _ctx: { params: Promise<{ taskId: string }> },
): Promise<Response> {
  // HTTP 410 Gone：语义明确，客户端可据此停止重试。
  const body = JSON.stringify({
    error: "execution_events_endpoint_migrated",
    message: "此端点已迁移至 WebSocket",
    reason: "执行事件流已统一走 /ws/tasks/[taskId]/events WebSocket 通道",
    nextStep: "请改用 WebSocket 连接 ws://<host>/ws/tasks/{taskId}/events",
    deprecatedSince: "M11.2",
    seeAlso: "apps/web/src/hooks/useExecutionEvents.ts",
  })
  return new Response(body, {
    status: 410,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  })
}