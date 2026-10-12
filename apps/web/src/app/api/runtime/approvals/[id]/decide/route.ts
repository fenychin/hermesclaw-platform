/**
 * M8 API: Runtime 审批决策
 *
 * P2-4 修复：
 * - 改用 withRBAC 统一门禁（替代手动 auth() + role 检查）
 * - AGENTS.md §6.5 跨人防御：MEMBER 仅可审批自己发起的请求
 * - AGENTS.md §3.5 四层日志链顶层关联：workflowRunId 透传
 *
 * @module apps/web
 */

import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import { actorFromSession, writeAuditLog } from '@/lib/server/audit'
import { decideApprovalCheckpoint, ApprovalConfirmationRequiredError } from '@/lib/server/approval'
import { checkAutomationGate } from '@/lib/server/guardrail'
import {
  resolveRuntimeApproval,
  executeApprovedRuntimeAction,
  getRuntimeApprovalRequest,
} from '@/lib/server/runtime-approval-binding'
import { z } from 'zod'
import type { WorkspaceContext } from '@/lib/workspace'

const BodySchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().optional(),
  confirm: z.boolean().optional(),
})

export const POST = withRBAC<RouteContext<{ id: string }>>(
  async (request: Request, ctx: WorkspaceContext, routeCtx: RouteContext<{ id: string }>) => {
    const { id: checkpointId } = await routeCtx.params
    if (!checkpointId) {
      return ApiResponse.error('Missing checkpointId', 400)
    }

    const body = await request.json().catch(() => ({}))
    const parsed = BodySchema.safeParse(body)
    if (!parsed.success) {
      return ApiResponse.error('Invalid body: ' + parsed.error.issues.map((i) => i.message).join(', '), 400)
    }

    const actor = await actorFromSession()

    // AGENTS.md §6.5 跨人防御：MEMBER 仅可审批自己发起的请求
    // 通过 getRuntimeApprovalRequest 读取 requestedBy，与当前用户比对
    const existingReq = await getRuntimeApprovalRequest(checkpointId)
    if (!existingReq) {
      return ApiResponse.error(`未找到审批检查点: ${checkpointId}`, 404)
    }

    if (ctx.role === 'MEMBER') {
      // 比对 requestedBy（从 inputSnapshot 解析）与当前登录用户
      if (existingReq.requestedBy !== ctx.userId && existingReq.requestedBy !== actor) {
        // AGENTS.md §6.5：非本人发起的请求，MEMBER 无权审批
        await writeAuditLog({
          actor,
          action: 'approval.cross_person_denied',
          targetType: 'runtime_approval',
          targetId: checkpointId,
          detail: `MEMBER ${actor} 试图审批非本人发起的请求 (requestedBy=${existingReq.requestedBy})`,
          riskLevel: 'medium',
          workspaceId: ctx.workspaceId,
        })
        return ApiResponse.error('Forbidden: MEMBER 只能审批自己发起的请求', 403)
      }
    }

    // 1. 调用通用审批服务做决策（写入 ApprovalCheckpoint 表）
    let checkpoint;
    try {
      checkpoint = await decideApprovalCheckpoint(
        checkpointId,
        parsed.data.decision,
        actor,
        parsed.data.reason,
        {
          runL3Gate: async (input) => {
            const gate = await checkAutomationGate(input);
            return gate.ok ? { ok: true } : { ok: false, response: gate.response };
          },
          writeAuditLog: async (input) => {
            const { writeAuditLog } = await import('@/lib/server/audit')
            await writeAuditLog(input)
          },
        },
        { confirmed: parsed.data.confirm === true },
      )
    } catch (err) {
      if (err instanceof ApprovalConfirmationRequiredError) {
        return err.response
      }
      throw err
    }

    // 2. 同步更新 RuntimeApprovalExecution 表 + 自动触发执行
    let executionSummary: {
      domain: 'hermes' | 'openclaw'
      executionStatus: string
      async?: boolean
      error?: string
    } | null = null

    try {
      await resolveRuntimeApproval(
        checkpointId,
        parsed.data.decision,
        actor,
        parsed.data.reason,
      )

      if (parsed.data.decision === 'approved') {
        const domain = existingReq.domain ?? 'hermes'

        if (domain === 'openclaw') {
          // OpenClaw 异步触发：fire-and-forget
          executeApprovedRuntimeAction(checkpointId)
            .then(async (r) => {
              console.log(
                `[RuntimeApprovalDecide] OpenClaw 异步执行 ${r.success ? '成功' : '失败'}: ${checkpointId}`,
                r.error ?? '',
              )
            })
            .catch((err) => {
              console.error(`[RuntimeApprovalDecide] OpenClaw 异步执行异常: ${checkpointId}`, err)
            })
          executionSummary = { domain, executionStatus: 'executing', async: true }
        } else {
          // Hermes 同步执行：等待结果
          const execResult = await executeApprovedRuntimeAction(checkpointId)
          executionSummary = {
            domain,
            executionStatus: execResult.success ? 'executed' : 'failed',
            error: execResult.error,
          }
        }
      }
    } catch (execErr) {
      console.error(
        '[RuntimeApprovalDecide] RuntimeApprovalExecution sync failed (non-fatal):',
        execErr,
      )
    }

    return ApiResponse.ok({
      checkpointId,
      decision: parsed.data.decision,
      decidedBy: actor,
      riskLevel: checkpoint.riskLevel,
      automationLevel: checkpoint.automationLevel,
      execution: executionSummary,
    })
  },
  'MEMBER',
)
