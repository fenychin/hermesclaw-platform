/**
 * Agent Execute Service
 *
 * ⚠️ B14 技术债标记（2026-07-19，审查报告 §六 P1-B14）：
 *   本服务未走 TaskEnvelope 契约（@hermesclaw/event-contracts），直接接受原始
 *   action 字符串调用 LLM。与 §3.5 四层日志链（AuditLog → ActionReceipt →
 *   ExecutionSummary → AgentLog 通过 workflowRunId 关联）的设计要求存在偏差：
 *
 *     1. opts.action 为自由 string，未经过 TaskEnvelopeSchema.parse 强校验
 *     2. resolvedTraceId 同时充当 workflowRunId（L49 prisma.executionEvent.create
 *        写入 workflowRunId: resolvedTraceId），语义混淆
 *     3. writeAgentLog (L44) 顶层 workflowRunId 字段缺失，无法被 §3.5 链路
 *        追踪（仅 traceId 一层关联）
 *     4. writeAuditLog (L45) 同上，无 workflowRunId 顶层绑定
 *
 *   后续重构方向：
 *     - 调用方传入合法 TaskEnvelope（taskId/workflowRunId/automationLevel/riskLevel
 *       均由上游 intent-service.parseIntentToTaskEnvelope 强校验）
 *     - assertWithinBoundary 改为消费 TaskEnvelope.input
 *     - writeAgentLog / writeAuditLog / executionEvent / storeReceipt 全部
 *       绑定 envelope.workflowRunId（顶层字段）
 *
 *   当前标记仅为技术债声明，不阻塞 P1 修复批次。完整重构需在 P2/P3 批次
 *   统一规划（涉及 B5 AgentLog 加 traceId、B6 workflowRunId 链接等）。
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { assertWithinBoundary } from "@/lib/server/boundary"
import { guardOutput } from "@/lib/server/output-guard"
import { writeAgentLog } from "@/lib/server/agent-log"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { selectModel } from "@/lib/server/model-router"
import { callLlmText } from "@/lib/server/llm-provider"
import { storeReceipt } from "@/lib/server/receipt-store"
import { loadIndustryPrompt } from "@hermesclaw/industry-pack-sdk"
import { logger } from "@/lib/logger"

export class AgentExecuteError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "AgentExecuteError" }
}

// TODO(B14): 见文件头技术债标记 — opts 应改为接受 TaskEnvelope
export async function executeAgentAction(opts: { agentId: string; workspaceId: string; industryId?: string; action: string; traceId?: string }) {
  const resolvedTraceId = opts.traceId ?? `trace-${randomUUID()}`
  const agent = await prisma.agent.findUnique({ where: { id: opts.agentId, workspaceId: opts.workspaceId } })
  if (!agent) throw new AgentExecuteError(404, "智能体不存在")
  const boundary = await assertWithinBoundary(opts.agentId, opts.action, opts.workspaceId)
  if (!boundary.allowed) {
    const actor = await actorFromSession()
    void writeAgentLog({ workspaceId: opts.workspaceId, source: "agent", taskName: `${agent.name}: 执行被拒绝`, status: "error", duration: "0s", detail: `越界: ${opts.action} → ${boundary.violation}`, riskLevel: "high" })
    void writeAuditLog({ actor, action: "agent.boundary_violation", targetType: "agent", targetId: opts.agentId, detail: `边界违规: ${boundary.violation}`, riskLevel: "high", workspaceId: opts.workspaceId, traceId: resolvedTraceId }).catch((err) => {
      logger.error("[agent-execute] agent.boundary_violation 审计写入失败", { agentId: opts.agentId, error: err instanceof Error ? err.message : String(err) })
    })
    return { status: "blocked" as const, violation: boundary.violation }
  }
  // 从 agent 记录推导 industryId，禁止硬编码默认行业。
  // 若 agent 无 industryId 则降级为通用 system prompt。
  const resolvedIndustryId = opts.industryId || agent.industryId || undefined
  const systemPrompt = resolvedIndustryId
    ? (loadIndustryPrompt(resolvedIndustryId, agent.role || "默认") ?? `你是 ${agent.name}，请用中文回复。`)
    : `你是 ${agent.name}，请用中文回复。`
  const decision = await selectModel({ taskType: "chat", riskLevel: "low", estimatedTokens: Math.ceil((systemPrompt.length + opts.action.length) / 4), workspaceId: opts.workspaceId })
  const result = await callLlmText({ provider: decision.provider, model: decision.model, systemPrompt, userPrompt: opts.action, maxTokens: 2048 })
  const guard = guardOutput(result, { minLength: 1, maxLength: 8000 })
  if (!guard.ok) return { status: "blocked" as const, violation: guard.reason }
  const actor = await actorFromSession()
  void writeAgentLog({ workspaceId: opts.workspaceId, source: "agent", taskName: `${agent.name}: 执行任务`, status: "success", duration: "1s", detail: opts.action.slice(0, 200), riskLevel: "low" })
  void writeAuditLog({ actor, action: "agent.execute", targetType: "agent", targetId: opts.agentId, detail: `执行 Agent: ${agent.name}`, riskLevel: "medium", workspaceId: opts.workspaceId, traceId: resolvedTraceId }).catch((err) => {
    logger.error("[agent-execute] agent.execute 审计写入失败", { agentId: opts.agentId, error: err instanceof Error ? err.message : String(err) })
  })
  // P0-4 修复：补 ExecutionEvent + ActionReceipt（外部 LLM 调用必须有执行事件与回执）
  void prisma.executionEvent.create({ data: { eventId: `evt-${resolvedTraceId}-${Date.now()}`, taskId: resolvedTraceId, workflowRunId: resolvedTraceId, runtimeId: "agent-execute", eventType: "run.completed", status: "completed", timestamp: new Date(), payload: { agentId: opts.agentId, action: opts.action.slice(0, 200), model: decision.model }, version: "1.0", workspaceId: opts.workspaceId } }).catch((err) => logger.error("[agent-execute] ExecutionEvent 写入失败", { error: err instanceof Error ? err.message : String(err) }))
  void storeReceipt({ receiptId: `rcpt-llm-${resolvedTraceId}-${Date.now()}`, taskId: resolvedTraceId, workflowRunId: resolvedTraceId, connectorId: `llm.${decision.provider}`, idempotencyKey: `idem-${resolvedTraceId}`, outcome: "success", executedAt: new Date().toISOString(), response: { model: decision.model, resultLength: result.length }, workspaceId: opts.workspaceId, traceId: resolvedTraceId, compensationStrategy: "none" }).catch((err) => logger.error("[agent-execute] Receipt 写入失败", { error: err instanceof Error ? err.message : String(err) }))
  return { status: "ok" as const, result, model: decision.model }
}
