import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { receiveCaseSignal, CaseWorkflowError } from "@/lib/server/case-runtime/case-workflow"

/** 外部回调 Signal 端点（N4 真实接线）：接收 → 幂等去重 → 分发 → advanceCase。 */
export const POST = withRBAC(async (request, _ctx, routeCtx: RouteContext<{ id: string }>) => {
  try {
    const { id: caseId } = await routeCtx.params
    const body = await request.json()
    if (!body?.signalId || !body?.type || !body?.idempotencyKey) {
      return Response.json({ success: false, error: "CASE_SIGNAL_VALIDATION_FAILED", message: "signalId/type/idempotencyKey 必填" }, { status: 400 })
    }
    const result = await receiveCaseSignal(caseId, {
      signalId: body.signalId,
      caseId,
      type: body.type,
      idempotencyKey: body.idempotencyKey,
      payload: body.payload ?? {},
    })
    return Response.json({ success: true, data: result })
  } catch (e) {
    if (e instanceof CaseWorkflowError) {
      return Response.json({ success: false, error: e.code, message: e.message }, { status: e.httpStatus })
    }
    return Response.json({ success: false, error: "CASE_SIGNAL_ERROR", message: e instanceof Error ? e.message : "信号处理失败" }, { status: 500 })
  }
}, "VIEWER")
