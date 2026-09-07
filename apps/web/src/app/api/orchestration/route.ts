import { ApiResponse } from '@/lib/server/api-response'; import { withRBAC } from '@/lib/server/api-handler'
import { runOrchestration } from '@/lib/server/orchestrator'; import { checkAutomationGate } from '@/lib/server/guardrail'
import { logger } from '@/lib/logger'; import { orchestrate } from '@orrix/agent-os/kernel'

export const POST = withRBAC(async (req: Request, ctx) => {
  let body: Record<string, unknown> = {}; try { const text = await req.text(); if (text) body = JSON.parse(text) } catch {}
  try {
    // 请求体为未约束 JSON（body: Record<string, unknown>），subAgentIds 等编排字段
    // 由前端在运行时提供、无法静态保证，故此处只做 workspaceId/createdBy 注入。
    // TS2352 桥接：先经 unknown 再收窄为 orchestrate 入参形态，不改动运行时值。
    const orchestrationInput = { ...body, workspaceId: ctx.workspaceId, createdBy: ctx.userId || 'system' } as unknown as { subAgentIds: string[]; [key: string]: unknown }
    const result = await orchestrate(async (input) => runOrchestration(input), async (gateInput) => { const res = await checkAutomationGate(gateInput); return { ok: res.ok, response: !res.ok ? res.response : undefined } }, orchestrationInput)
    if (!result.ok) return result.response
    return ApiResponse.ok({ sessionId: result.sessionId })
  } catch (err) { logger.error('POST /api/orchestration: failed'); return ApiResponse.apiError(err instanceof Error ? err.message : String(err), 400, 'ORCHESTRATION_FAILED') }
}, 'MEMBER')
