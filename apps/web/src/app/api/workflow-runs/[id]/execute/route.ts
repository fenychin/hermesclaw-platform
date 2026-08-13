import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { actorFromSession } from '@/lib/server/audit'
import { dispatchWorkflowRunExecution } from '@/lib/server/workflow-execute-service'
import { checkAutomationGate } from '@/lib/server/guardrail'

export const POST = withRBAC(
  async (req: Request, ctx: any, routeCtx: any) => {
    const { id } = await routeCtx.params

    // P1-1 修复：审批门禁 — 所有工作流执行必须过自动化门禁
    let body: any = {}
    try { const text = await req.text(); if (text) body = JSON.parse(text) } catch {}
    const gate = await checkAutomationGate({
      automationLevel: 'L2',
      riskLevel: 'medium',
      confirmed: body.confirm === true,
      actionName: `工作流执行: ${id}`,
    })
    if (!gate.ok) return gate.response

    const actor = await actorFromSession()

    // P0-007: 返回 runId + auditId + status，确保前端可追溯审计与执行状态
    const { runId, auditId } = await dispatchWorkflowRunExecution({
      runId: id,
      workspaceId: ctx.workspaceId,
      actor,
    })

    return ApiResponse.ok({ runId, auditId, status: 'dispatched' })
  },
  'MEMBER'
)
