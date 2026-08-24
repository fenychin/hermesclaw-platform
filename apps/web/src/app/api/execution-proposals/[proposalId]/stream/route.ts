/* eslint-disable max-lines */
/**
 * GET /api/execution-proposals/[proposalId]/stream
 * Domain: Hermes
 * Role: VIEWER
 *
 * SSE 事件流 —— 推送执行提案状态变更与事件。
 *
 * 安全规则：
 * - 不发送 raw ExecutionEvent payload、raw receipt response、secret、内部 reasoning
 * - eventPayload 中敏感字段（authorization/cookie/token/secret/password/apiKey/credential）已脱敏
 * - 不在 localStorage 保存 proposal、receipt、event、trace
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { ExecutionProposal } from "@orrix/agent-os/event-contracts"
import {
  getExecutionProposal,
  listExecutionProposalEvents,
} from "@/lib/server/execution-proposal-service"
import { logger } from "@/lib/logger"

const encoder = new TextEncoder()
const POLL_INTERVAL_MS = 3_000
const KEEPALIVE_INTERVAL_MS = 30_000

/** 安全投影：仅暴露非敏感字段，排除 rationale（内部 reasoning）与 steps 细节 */
function projectProposal(p: ExecutionProposal) {
  return {
    proposalId: p.proposalId,
    status: p.status,
    automationLevel: p.automationLevel,
    riskLevel: p.riskLevel,
    requiresHumanApproval: p.requiresHumanApproval,
    approvalStatus: p.approvalStatus,
    approvalCheckpointId: p.approvalCheckpointId,
    blockedReason: p.blockedReason,
    failureReason: p.failureReason,
    rollbackReason: p.rollbackReason,
    taskId: p.taskId,
    workflowRunId: p.workflowRunId,
    auditTraceId: p.auditTraceId,
    stepCount: p.steps.length,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    dispatchedAt: p.dispatchedAt,
    completedAt: p.completedAt,
  }
}

function sseFrame(data: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
}

export const GET = withRBAC<RouteContext<{ proposalId: string }>>(
  async (_request, ctx, routeContext) => {
    const { proposalId } = await routeContext.params

    const proposal = await getExecutionProposal({
      workspaceId: ctx.workspaceId,
      proposalId,
    })

    if (!proposal) {
      return Response.json(
        { success: false, error: "PROPOSAL_NOT_FOUND" },
        { status: 404 },
      )
    }

    let cleanupRef: (() => void) | null = null

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // 首帧：proposal snapshot（安全投影）
        controller.enqueue(sseFrame({ type: "snapshot", proposal: projectProposal(proposal) }))

        let lastEventTime = new Date()
        let closed = false

        // 定期轮询 ExecutionProposalEvent 表
        const pollTimer = setInterval(async () => {
          if (closed) return
          try {
            const events = await listExecutionProposalEvents({
              workspaceId: ctx.workspaceId,
              proposalId,
              afterCreatedAt: lastEventTime,
              limit: 100,
            })
            for (const evt of events) {
              if (closed) break
              controller.enqueue(
                sseFrame({
                  type: "event",
                  eventType: evt.eventType,
                  eventPayload: evt.eventPayload,
                  createdAt: evt.createdAt,
                  traceId: evt.traceId,
                }),
              )
              lastEventTime = new Date(evt.createdAt)
            }
          } catch (err) {
            logger.warn("[proposal-stream] poll error", {
              proposalId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }, POLL_INTERVAL_MS)

        // 30s keepalive
        const keepaliveTimer = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(":keepalive\n\n"))
          } catch {
            // controller 已关闭，忽略
          }
        }, KEEPALIVE_INTERVAL_MS)

        // 存储清理函数供 cancel 调用
        cleanupRef = () => {
          closed = true
          clearInterval(pollTimer)
          clearInterval(keepaliveTimer)
        }
      },
      cancel() {
        if (cleanupRef) cleanupRef()
        logger.info("[proposal-stream] connection closed", { proposalId })
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    })
  },
  "VIEWER",
)
