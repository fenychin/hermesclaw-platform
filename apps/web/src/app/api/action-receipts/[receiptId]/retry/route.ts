/**
 * /api/action-receipts/[receiptId]/retry —— Retry 失败的 ActionReceipt
 *
 * v3.44.03-dev: 建 Receipt → 新 WorkflowRun 映射（复审要求）。
 * 不直接重试 rollback，而是创建新 TaskEnvelope + 新 WorkflowRun。
 *
 * 三域归属：Hermes 控制域（任务编排由 Hermes 决定）。
 */
import { NextResponse } from "next/server"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { ActionReceiptService } from "@/lib/server/action-receipt-service"
import { actorFromSession } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

interface Params {
  receiptId: string
}

type RouteCtx = { params: Promise<Params> }

export const POST = withRBAC<RouteCtx>(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeCtx: RouteCtx,
): Promise<Response> => {
  try {
    const { receiptId } = await routeCtx.params

    if (!receiptId) {
      return ApiResponse.apiError("缺少 receiptId 路径参数", 400)
    }

    const actor = await actorFromSession()
    const result = await ActionReceiptService.retryReceipt({
      receiptId,
      workspaceId: ctx.workspaceId || "default",
      actor,
    })

    const httpStatus = result.status === "dispatched" ? 200 : 202
    return NextResponse.json({ success: true, data: result }, { status: httpStatus })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Retry ActionReceipt 失败"
    const status = message.includes("不存在") || message.includes("outcome") || message.includes("retryable") ? 400 : 500
    return ApiResponse.apiError(message, status)
  }
}, "MEMBER")
