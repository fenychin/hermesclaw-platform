import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC } from '@/lib/server/api-handler'
import { startAgentWorkflowRun, StartWorkflowRunError } from '@/lib/server/workflow-run-starter'
import { prisma } from '@/lib/prisma'

export const GET = withRBAC(async (req: Request, ctx) => {
  const { searchParams } = new URL(req.url)
  const agentId = searchParams.get("agentId")
  const limit = parseInt(searchParams.get("limit") || "10", 10)
  try {
    const runs = await prisma.workflowRun.findMany({
      where: {
        workspaceId: ctx.workspaceId,
        ...(agentId ? { agentId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: Math.min(limit, 50),
      select: {
        id: true, runId: true, status: true, mode: true,
        startedAt: true, completedAt: true, durationMs: true,
        createdAt: true, triggerType: true,
      },
    })
    return ApiResponse.ok(runs.map((r) => ({
      id: r.id, runId: r.runId, status: r.status,
      createdAt: r.createdAt.toISOString(),
      startedAt: r.startedAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
      durationMs: r.durationMs,
    })))
  } catch (e) {
    return ApiResponse.error("服务器内部错误", 500)
  }
}, "MEMBER")

export const POST = withRBAC(async (req: Request, ctx) => {
  // 请求体解析：JSON.parse 返回 any，先声明最小字段契约再赋值，保留原 optional 透传语义
  let body: {
    agentId?: string
    input?: unknown
    idempotencyKey?: string
    taskId?: string
    actionType?: string
    automationLevel?: string
    riskLevel?: string
    version?: string
  } = {}; try { const t = await req.text(); if (t) body = JSON.parse(t) } catch {}
  
  const agentId = body.agentId;
  const input = body.input;

  if (!agentId || !input) return ApiResponse.apiError('Missing agentId or input', 400, 'BAD_REQUEST')
  try {
    const result = await startAgentWorkflowRun({
      agentId,
      input,
      idempotencyKey: body.idempotencyKey,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      taskId: body.taskId,
      actionType: body.actionType,
      automationLevel: body.automationLevel,
      riskLevel: body.riskLevel,
      version: body.version
    })
    return ApiResponse.ok(result)
  } catch (e) { if (e instanceof StartWorkflowRunError) return ApiResponse.apiError(e.message, e.httpStatus, e.code || 'ERROR'); throw e }
}, "MEMBER")
