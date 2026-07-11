/**
 * /api/action-receipts —— ActionReceipt 查询（§3.4 物理回执证据）
 *
 * GET ?workflowRunId=xxx → ActionReceipt[]
 *
 * 业务逻辑委托 action-receipt-service.ts（route ≤ 40 行约定）
 */
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { ActionReceiptService } from "@/lib/server/action-receipt-service"

export const GET = withRBAC(async (req: Request, ctx: any) => {
  try {
    const { searchParams } = new URL(req.url)
    const workflowRunId = searchParams.get("workflowRunId")
    const taskId = searchParams.get("taskId")

    if (!workflowRunId && !taskId) {
      return ApiResponse.apiError("必须提供 workflowRunId 或 taskId 查询参数", 400)
    }

    const receipts = await ActionReceiptService.listReceipts({
      workspaceId: ctx.workspaceId || "default",
      workflowRunId: workflowRunId || undefined,
      taskId: taskId || undefined,
    })

    return ApiResponse.ok(receipts)
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "查询 ActionReceipt 失败",
      500,
    )
  }
}, "VIEWER")
