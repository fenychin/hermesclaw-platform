/**
 * /api/brain/memory/policy —— MemoryPolicy 读取 + 更新（§8.2 /brain 独立管道）
 *
 * GET  → { policy, revisions }  当前策略 + 最近修订列表
 * PATCH → { policy, auditTraceId, approvalCheckpointId, approvalStatus }
 *
 * 业务逻辑委托 memory-policy-service.ts（route ≤ 40 行约定）
 */
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { MemoryPolicyService } from "@/lib/server/memory-policy-service"

export const GET = withRBAC(async (req: Request, ctx: any) => {
  try {
    const { searchParams } = new URL(req.url)
    const limit = Math.min(parseInt(searchParams.get("limit") || "20", 10), 100)
    const data = await MemoryPolicyService.getPolicyWithRevisions(
      ctx.workspaceId || "default",
      limit,
    )
    return ApiResponse.ok(data)
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取 MemoryPolicy 失败",
      500,
    )
  }
}, "VIEWER")

export const PATCH = withRBAC(async (req: Request, ctx: any) => {
  try {
    const body = await req.json()
    const actor = ctx.userId || "system"
    const result = await MemoryPolicyService.updatePolicy(
      ctx.workspaceId || "default",
      {
        topK: body.topK,
        retrievalStrategy: body.retrievalStrategy,
        workflowRunId: body.workflowRunId,
      },
      actor,
    )
    return ApiResponse.ok(result)
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "更新 MemoryPolicy 失败",
      500,
    )
  }
}, "MEMBER")
