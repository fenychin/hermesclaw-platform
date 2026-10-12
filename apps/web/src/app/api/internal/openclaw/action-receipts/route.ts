/**
 * POST /api/internal/openclaw/action-receipts
 *
 * 三域归属：Hermes（控制面 / OpenClaw 回调入口）
 * 鉴权：INTERNAL_API_TOKEN 头（Authorization: Bearer <token>）
 *   仅服务到服务通信；不是浏览器公开 API，禁止前端调用。
 */
import type { NextRequest } from "next/server"
import { handleInternalIngestCallback } from "@/lib/server/internal-auth"
import { ingestActionReceipt } from "@/lib/server/action-receipt-ingest-service"
import { IngestActionReceiptRequestSchema, type ActionReceipt } from "@orrix/agent-os/event-contracts"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  return handleInternalIngestCallback(
    request,
    IngestActionReceiptRequestSchema,
    ({ receipt, workspaceId, proposalId }) =>
      ingestActionReceipt({ receipt: receipt as ActionReceipt, workspaceId, proposalId }),
    "/api/internal/openclaw/action-receipts",
  )
}
