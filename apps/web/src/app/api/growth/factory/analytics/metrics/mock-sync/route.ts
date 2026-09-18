import { withRBAC } from "@/lib/server/api-handler"
import { AppException } from "@/lib/server/exceptions"
import {
  syncMockMetricsInputSchema,
  syncMockMetrics,
} from "@/lib/server/content-factory/metrics-service"

/** DeterministicMock 指标同步（E2E 主路径；审计在服务层） */
export const POST = withRBAC(async (req: Request, ctx) => {
  const body = await req.json()
  const parsed = syncMockMetricsInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "METRICS_INPUT_INVALID",
      "Mock 指标同步参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await syncMockMetrics(
    ctx.workspaceId,
    ctx.userId || "system",
    parsed.data,
  )
  return Response.json({ success: true, data: result })
}, "MEMBER")
