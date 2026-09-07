import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { cancelWorkflowRun } from '@/lib/server/workflow/runtime-engine'
import type { WorkspaceContext } from '@/lib/workspace'
import { writeAuditLog } from '@/lib/server/audit'
import { checkAutomationGate } from '@/lib/server/guardrail'

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params
  let body: { confirm?: unknown; reason?: string } = {}
  try { const text = await req.text(); if (text) body = JSON.parse(text) } catch {}

  // P1-5 修复：审批门禁 — 取消工作流必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: 'L2',
    riskLevel: 'medium',
    confirmed: body.confirm === true,
    actionName: `取消工作流: ${id}`,
  })
  if (!gate.ok) return gate.response

  try {
    const run = await cancelWorkflowRun(id, ctx.workspaceId, ctx.userId || 'system')
    // AGENTS.md §3.5 四层日志链顶层关联：workflowRunId 必须作为顶层字段
    void writeAuditLog({
      actor: ctx.userId || 'system',
      action: 'task.cancel',
      targetType: 'workflowRun',
      targetId: run.id ?? id,
      detail: `取消工作流: ${body.reason || '用户取消'}`,
      riskLevel: 'low',
      workspaceId: ctx.workspaceId,
      workflowRunId: id,
    })
    return ApiResponse.ok(run)
  } catch (err) { return ApiResponse.error(err instanceof Error ? err.message : String(err), 400) }
}, 'MEMBER')
