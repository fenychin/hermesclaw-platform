import { withRBAC } from "@/lib/server/api-handler"
import { AppException } from "@/lib/server/exceptions"
import {
  importMetricsInputSchema,
  importMetricsFromCsv,
} from "@/lib/server/content-factory/metrics-service"

/** CSV 指标导入（M5 正文第 3 条：结构化解析 + 覆盖显式确认；审计在服务层） */
export const POST = withRBAC(async (req: Request, ctx) => {
  const body = await req.json()
  const parsed = importMetricsInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "METRICS_INPUT_INVALID",
      "指标导入参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await importMetricsFromCsv(
    ctx.workspaceId,
    ctx.userId || "system",
    parsed.data,
  )
  return Response.json({ success: true, data: result })
}, "MEMBER")
