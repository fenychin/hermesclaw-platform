/**
 * POST /api/workflow-runs/[id]/rollback — Phase 4 交付回滚入口
 *
 * 契约（§3）：操作全部走 Hermes API，禁止前端直连 OpenClaw/connector。
 * 后端 gate 决定是否真正执行，前端按钮只调 API。
 *
 * 请求体：{ reason: string, confirm?: boolean, execute?: boolean }
 *   - reason：回滚原因（必填）
 *   - confirm：高风险确认（L3/medium+ 默认需确认）
 *   - execute：是否立即执行（false=仅请求，true=请求并执行 delivery-manual 回滚）
 *
 * 响应：{ success: true, data: RollbackRecordView }
 *
 * 遵守 AGENTS.md §3 / §6 与 CLAUDE.md §4.1、§8.1。
 */
import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { checkAutomationGate } from '@/lib/server/guardrail'
import { requestDeliveryRollback, executeDeliveryRollback } from '@/lib/server/delivery-rollback-service'

interface RollbackRequestBody {
  reason?: string
  confirm?: boolean
  execute?: boolean
}

export const POST = withRBAC(async (req: Request, ctx: { workspaceId: string; userId?: string }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params
  let body: RollbackRequestBody = {}
  try { const text = await req.text(); if (text) body = JSON.parse(text) as RollbackRequestBody } catch {}

  if (!body.reason || typeof body.reason !== 'string' || body.reason.trim().length === 0) {
    return ApiResponse.apiError('回滚原因不能为空', 400, 'VALIDATION_ERROR')
  }

  // 审批门禁：回滚是高风险操作，必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: 'L3',
    riskLevel: 'high',
    confirmed: body.confirm === true,
    actionName: `交付回滚: ${id}`,
  })
  if (!gate.ok) return gate.response

  try {
    // 1. 请求回滚（创建 RollbackRecord + 审计 + 关联 task/workflow/traceId）
    const record = await requestDeliveryRollback({
      workflowRunId: id,
      workspaceId: ctx.workspaceId,
      reason: body.reason,
      requestedBy: ctx.userId || undefined,
    })

    // 2. 若 execute=true 且为 delivery-manual 类型，立即执行
    if (body.execute === true) {
      const executed = await executeDeliveryRollback(
        record.rollbackId,
        ctx.workspaceId,
        ctx.userId || undefined,
      )
      return ApiResponse.ok({ success: true, data: executed })
    }

    return ApiResponse.ok({ success: true, data: record })
  } catch (err) {
    const message = err instanceof Error ? err.message : '回滚操作失败'
    return ApiResponse.apiError(message, 400, 'ROLLBACK_ERROR')
  }
}, 'MEMBER')
