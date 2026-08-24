/**
 * POST /api/internal/openclaw/execution-events
 *
 * 三域归属：Hermes（控制面 / OpenClaw 回调入口）
 * 鉴权：INTERNAL_API_TOKEN 头（Authorization: Bearer <token>）
 *   仅服务到服务通信；不是浏览器公开 API，禁止前端调用。
 */
import type { NextRequest } from "next/server"
import { handleInternalIngestCallback } from "@/lib/server/internal-auth"
import { ingestExecutionEvent } from "@/lib/server/execution-event-ingest-service"
import { IngestExecutionEventRequestSchema, type ExecutionEvent } from "@orrix/agent-os/event-contracts"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  return handleInternalIngestCallback(
    request,
    IngestExecutionEventRequestSchema,
    ({ event, workspaceId, proposalId }) =>
      ingestExecutionEvent({ event: event as ExecutionEvent, workspaceId, proposalId }),
    "/api/internal/openclaw/execution-events",
  )
}
