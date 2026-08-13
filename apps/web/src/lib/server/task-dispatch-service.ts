/**
 * Task Dispatch Service — Hermes 控制面聊天入口的任务调度闭环
 *
 * 职责：
 * 1. 接收用户聊天输入
 * 2. 通过 Hermes 意图解析生成 TaskEnvelope
 * 3. 创建 Task 数据库记录
 * 4. 派生 WorkflowRun
 * 5. 写入 AuditLog（action: task.dispatch）
 * 6. 失败时生成 fallback TaskEnvelope（L1 手动模式）并仍然留痕
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1。
 */

import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { parseIntentToTaskEnvelope, classifyChatIntent, type IntentDecision } from "@/lib/server/intent-service"
import { createDeliveryPlan, type DeliveryPlanPayload } from "@/lib/server/delivery-plan-service"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createAuditEntry, updateAuditEntry, actorFromSession, writeAuditLog } from "@/lib/server/audit"
import { dispatchEnvelope } from "@/lib/server/workflow/runtime-engine"
import { storeExecutionSummary, computeExecutionSummaryAggregates } from "@/lib/server/execution-summary-store"
import { mapAutomationToAuditRisk } from "@/types"
import { AuditAction } from "@hermesclaw/event-contracts"
import type { AutomationLevel, RiskLevel, TaskEnvelope } from "@hermesclaw/event-contracts"
import { TaskEnvelopeSchema } from "@hermesclaw/event-contracts"
import {
  createWebSearchAdapter,
  getWebSearchExecutionMode,
  type ExecutionAdapter,
} from "@hermesclaw/openclaw-adapter"
import { persistSearchReceipt } from "@/lib/server/search-receipt-projection"

export interface DispatchTaskInput {
  inputText: string
  workspaceId: string
  userId?: string
  industryId?: string
  automationLevel?: AutomationLevel
  idempotencyKey?: string
  confirmed?: boolean
  taskId?: string
  workflowRunId?: string
  /** Phase 1: 端到端 traceId（与 AuditLog/ConversationMessage.traceId 对齐） */
  traceId?: string
}

export interface DispatchTaskResult {
  /** 意图决策（answer | deliverable + actionType/riskLevel/requiresApproval/rationale） */
  intent: IntentDecision
  /** 是否实际派发了任务（answer=false, deliverable=true） */
  dispatched: boolean
  taskId: string | null
  workflowRunId: string | null
  status: "pending" | "running" | "pending_approval" | "failed" | "answer" | "blocked" | "completed"
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  actionType: string
  fallback: boolean
  checkpointId?: string
  /** Phase 2: 交付计划信息（deliverable 路径返回） */
  plan?: {
    planId: string
    version: number
    status: string
    approvalCheckpointId: string | null
    requiresApproval: boolean
    blocked: boolean
    blockReason?: string
  }
  /**
   * P1.2: 派发类型标识。
   * - answer：纯问答，不创建 Task（taskId=null）
   * - research.deliverable：研究型交付短路（fire-and-forget orchestrator）
   * - search.deliverable：联网搜索交付短路（P1.2b 同步 await OpenClaw dispatch）
   * - generic.deliverable：通用交付（走完整门禁 + parseIntent + Task + WorkflowRun 链路）
   */
  kind: "answer" | "research.deliverable" | "search.deliverable" | "generic.deliverable"
  /** P1.2b: search.deliverable 执行结果（仅 search.deliverable 路径返回） */
  searchOutcome?: "success" | "failure"
  searchFailureReason?: string | null
  searchResultCount?: number
  receiptId?: string | null
}

export class TaskDispatchError extends Error {
  constructor(
    public readonly httpStatus: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message)
    this.name = "TaskDispatchError"
  }
}

/**
 * P1.2b: web-search ExecutionAdapter 模块级单例。
 *
 * 通过 createWebSearchAdapter() 创建，强制 useMock=true 走 LocalExecutor 路径
 * （web-search 是 OpenClaw 内置 connector，不依赖外部 gateway）。
 *
 * 单例避免每次 dispatch 重新创建 adapter（subscribe/getStatus 状态需要持久化）。
 */
let webSearchAdapterSingleton: ExecutionAdapter | null = null
function getWebSearchAdapter(): ExecutionAdapter {
  let adapter = webSearchAdapterSingleton
  if (!adapter) {
    adapter = createWebSearchAdapter()
    webSearchAdapterSingleton = adapter
  }
  return adapter
}

/** 测试专用：重置 web-search adapter 单例（注入 mock） */
export function __resetWebSearchAdapterForTest(adapter?: ExecutionAdapter | null): void {
  webSearchAdapterSingleton = adapter ?? null
}

function truncateTitle(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\s+/g, " ").trim()
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

/**
 * 查找当前 workspace 中可用于执行任务的活跃 Agent。
 * 优先返回 running/idle 状态的 Agent；无可用 Agent 时返回 null。
 */
async function findActiveAgent(workspaceId: string) {
  const agents = await prisma.agent.findMany({
    where: { workspaceId },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  })
  return (
    agents.find((a) => a.status === "running" || a.status === "idle") ??
    agents[0] ??
    null
  )
}

/**
 * 创建 fallback TaskEnvelope。
 * 当 Hermes 意图解析失败时使用，强制降级为 L1 手动模式，保证用户输入不丢失。
 */
function buildFallbackTaskEnvelope(
  input: DispatchTaskInput,
  agentId: string,
): TaskEnvelope {
  const taskId = input.taskId || `task-${crypto.randomUUID()}`
  const workflowRunId = input.workflowRunId || `run-${crypto.randomUUID()}`
  const idempotencyKey = input.idempotencyKey || `idem-${crypto.randomUUID()}`

  return TaskEnvelopeSchema.parse({
    taskId,
    workflowRunId,
    workspaceId: input.workspaceId,
    industryId: input.industryId || "general",
    agentId,
    actionType: "chat.fallback",
    input: { text: input.inputText },
    automationLevel: "L1",
    riskLevel: "low",
    idempotencyKey,
    callbackTarget: "workflow-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
  })
}

/**
 * 获取或创建与 Agent / 行业匹配的 Workflow 定义。
 */
async function ensureWorkflow(
  workspaceId: string,
  agentId: string,
  industryId: string,
  agentName?: string | null,
) {
  let workflow = await prisma.workflow.findFirst({
    where: { workspaceId, name: { contains: agentName || "" } },
  })
  if (!workflow && industryId && industryId !== "general") {
    workflow = await prisma.workflow.findFirst({
      where: { workspaceId, industryId },
    })
  }
  if (!workflow) {
    workflow = await prisma.workflow.findFirst({ where: { workspaceId } })
  }
  if (!workflow) {
    workflow = await prisma.workflow.create({
      data: {
        id: `wf-auto-${crypto.randomUUID()}`,
        workspaceId,
        name: agentName || "Auto",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    })
  }
  return workflow
}

/**
 * 将 TaskEnvelope 派发到 WorkflowRun。
 * 如果 workflow 为空（无节点），则只创建 WorkflowRun 记录并标记为 pending，不实际执行。
 */
async function envelopeToWorkflowRun(
  envelope: TaskEnvelope,
  workspaceId: string,
  agentId: string,
  industryId: string,
  agentName: string | null | undefined,
  /** 可选的审计条目 ID，用于异步执行失败时更新状态 */
  auditEntryId?: string,
): Promise<{ runId: string; status: "pending" | "running" }> {
  const workflow = await ensureWorkflow(workspaceId, agentId, industryId, agentName)

  // 空 workflow 保护：若没有任何节点，则创建 pending 运行记录，避免 executeWorkflowRun 空转
  const nodes = JSON.parse(workflow.nodes || "[]") as unknown[]
  const { run } = await dispatchEnvelope(
    {
      envelope,
      workflowId: workflow.id,
      workspaceId,
      agentId,
      triggeredBy: "user",
      mode: "sequential",
    },
    undefined,
  )

  if (nodes.length === 0) {
    await prisma.workflowRun.update({
      where: { runId: run.runId },
      data: { status: "pending" },
    })
    return { runId: run.runId, status: "pending" }
  }

  // 非空 workflow 异步触发执行（不阻塞 API 响应）
  const { executeWorkflowRun } = await import("@/lib/server/workflow/runtime-engine")
  executeWorkflowRun(run.runId, workspaceId).catch((err) => {
    // 异步执行失败必须更新 AuditLog 状态，防止审计记录遗留假 success
    console.error(`[task-dispatch] WorkflowRun ${run.runId} 异步执行失败:`, err)
    if (auditEntryId) {
      updateAuditEntry({
        auditId: auditEntryId,
        status: "failed",
        detail: `WorkflowRun 异步执行失败: ${err instanceof Error ? err.message : String(err)}`,
      }).catch((auditErr) => {
        logger.error("[task-dispatch] 审计更新失败", { auditEntryId, error: auditErr instanceof Error ? auditErr.message : String(auditErr) })
      })
    }
  })
  return { runId: run.runId, status: "running" }
}

/**
 * 核心调度函数：聊天输入 → 意图分类 → (answer 短路 | deliverable: TaskEnvelope → Task → WorkflowRun → AuditLog)
 *
 * Phase 1：先 classifyChatIntent 判定 answer/deliverable；
 * - answer：不创建任务，返回 intent 决策，前端走纯 chat 流
 * - deliverable：复用现有派发链路（门禁 → 意图解析 → Task → WorkflowRun → 审计）
 */
export async function dispatchTaskFromChat(
  input: DispatchTaskInput,
): Promise<DispatchTaskResult> {
  const { inputText, workspaceId, industryId, confirmed = false } = input

  // 1. 获取 workspace 默认自动化等级
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } })
  const workspaceAutomationLevel = (workspace?.automationLevel as AutomationLevel) || "L2"
  const automationLevel = input.automationLevel || workspaceAutomationLevel

  // 2. 意图分类（Industry Pack 层，规则型，零 LLM 延迟）
  const intent = classifyChatIntent(inputText, { automationLevel, workspaceAutomationLevel })

  // 写入 task.intent.classified 审计（所有请求都写，answer/deliverable 均留痕）
  const classifyActor = await actorFromSession()
  await writeAuditLog({
    actor: classifyActor,
    action: AuditAction.TASK_INTENT_CLASSIFIED,
    targetType: "task",
    targetId: input.taskId || `intent-${Date.now()}`,
    detail: `意图分类: ${intent.decision} (${intent.actionType}) — ${intent.rationale}`,
    riskLevel: (intent.riskLevel === "critical" ? "high" : intent.riskLevel) as "low" | "medium" | "high",
    workspaceId,
    traceId: input.traceId,
    contextSnapshot: {
      decision: intent.decision,
      actionType: intent.actionType,
      automationLevel: intent.automationLevel,
      riskLevel: intent.riskLevel,
      requiresApproval: intent.requiresApproval,
      inputText: inputText.slice(0, 500),
    },
  }).catch((err) => {
    logger.error("[task-dispatch] task.intent.classified 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  // 3. answer 短路：纯问答不创建任务，直接返回
  if (intent.decision === "answer") {
    return {
      intent,
      dispatched: false,
      taskId: null,
      workflowRunId: null,
      status: "answer",
      automationLevel: intent.automationLevel,
      riskLevel: intent.riskLevel,
      actionType: intent.actionType,
      fallback: false,
      kind: "answer" as const,
    }
  }

  // ──────────────────────────────────────────────────────────────
  // P1.2: research.deliverable / search.deliverable 短路分支
  // ──────────────────────────────────────────────────────────────
  // 这两类交付由 Hermes dispatch 在此统一生成真实 taskId/workflowRunId，
  // chat/route 不再自行生成 chat-${UUID} / task-${UUID} 伪 ID。
  //
  // 共同特征：
  //   - 真实 taskId/workflowRunId 由 dispatch 一处生成（一处真相源）
  //   - 占位 WorkflowRun 让 status 路由不 404
  //   - 写 task.dispatch 审计（含真实 taskId）
  //   - 异步执行（fire-and-forget）由 dispatch 内部发起
  //
  // 差异：
  //   - research.deliverable → 调 runResearchOrchestrator（8 节点深度研究）
  //   - search.deliverable   → 发射 ExecutionEvent started（P1.3 接入真实搜索 connector）
  //
  // L3/L4 阻断：在短路前由 createDeliveryPlan 判定，blocked 时返回 status=blocked，
  // 不创建 WorkflowRun、不发起异步执行。
  // ──────────────────────────────────────────────────────────────
  if (intent.decision === "deliverable" &&
      (intent.actionType === "research.deliverable" || intent.actionType === "search.deliverable")) {
    // P1.2: 真实 taskId/workflowRunId 生成（唯一一处，复用 input 或新生成）
    const taskId = input.taskId || `task-${crypto.randomUUID()}`
    const workflowRunId = input.workflowRunId || `wfr-${crypto.randomUUID()}`
    const traceId = input.traceId || `trace-${crypto.randomUUID()}`

    // 写入 chat.delivery.requested 审计（与其他 deliverable 路径对齐）
    await writeAuditLog({
      actor: classifyActor,
      action: AuditAction.CHAT_DELIVERY_REQUESTED,
      targetType: "task",
      targetId: taskId,
      detail: `交付型请求已发起: actionType=${intent.actionType}, requiresApproval=${intent.requiresApproval}`,
      riskLevel: (intent.riskLevel === "critical" ? "high" : intent.riskLevel) as "low" | "medium" | "high",
      workspaceId,
      traceId,
      contextSnapshot: {
        actionType: intent.actionType,
        riskLevel: intent.riskLevel,
        requiresApproval: intent.requiresApproval,
        inputText: inputText.slice(0, 500),
      },
    }).catch((err) => {
      logger.error("[task-dispatch] chat.delivery.requested 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
    })

    // L3/L4 门禁 + 交付计划（与 generic.deliverable 路径一致）
    const planPayload: DeliveryPlanPayload = {
      goal: truncateTitle(inputText),
      scope: intent.actionType,
      steps: [
        {
          id: "step-1",
          label: intent.actionType === "research.deliverable" ? "执行深度研究" : "执行联网搜索",
          actionType: intent.actionType,
          hasExternalSideEffect: false,
        },
      ],
      acceptanceCriteria: [`${intent.actionType} 执行成功且 ExecutionEvent 留痕`],
      risks: intent.riskLevel === "high" || intent.riskLevel === "critical"
        ? [{ description: `${intent.actionType} 属高风险动作`, severity: "high" }]
        : [{ description: `${intent.actionType} 常规风险`, severity: intent.riskLevel === "medium" ? "medium" : "low" }],
      automationLevel,
      rollbackPlan: "无副作用，无需回滚",
    }

    const planResult = await createDeliveryPlan({
      workspaceId,
      taskId,
      workflowRunId,
      inputText,
      goal: planPayload.goal,
      scope: planPayload.scope,
      steps: planPayload.steps,
      acceptanceCriteria: planPayload.acceptanceCriteria,
      risks: planPayload.risks,
      automationLevel,
      riskLevel: intent.riskLevel,
      rollbackPlan: planPayload.rollbackPlan,
      policySnapshotVersion: "1.0.0",
      traceId,
      confirmed,
    })

    // L3/L4 阻断：返回 blocked，不创建 WorkflowRun、不发起异步执行
    if (planResult.blocked) {
      return {
        intent,
        dispatched: false,
        taskId,
        workflowRunId,
        status: "blocked",
        automationLevel,
        riskLevel: intent.riskLevel,
        actionType: intent.actionType,
        fallback: false,
        kind: intent.actionType as "research.deliverable" | "search.deliverable",
        checkpointId: planResult.approvalCheckpointId || undefined,
        plan: {
          planId: planResult.planId,
          version: planResult.version,
          status: planResult.status,
          approvalCheckpointId: planResult.approvalCheckpointId,
          requiresApproval: planResult.requiresApproval,
          blocked: planResult.blocked,
          blockReason: planResult.blockReason,
        },
      }
    }

    // L1/L2 放行：创建占位 WorkflowRun（避免 status 路由 404）
    try {
      await prisma.workflowRun.create({
        data: {
          runId: workflowRunId,
          workspaceId,
          workflowId: intent.actionType === "research.deliverable"
            ? "research.workflow.v1"
            : "search.workflow.v1",
          workflowVersion: 1,
          status: "running",
          inputContext: { taskId, intent: intent.actionType, request: inputText.slice(0, 500) },
          stepLogs: [],
          trigger: `${intent.actionType}.dispatch`,
          input: JSON.stringify({ traceId, query: inputText.slice(0, 200) }),
          startedAt: new Date(),
        },
      })
    } catch (wfErr) {
      const msg = wfErr instanceof Error ? wfErr.message : String(wfErr)
      if (!/Unique constraint/i.test(msg) && !/duplicate key/i.test(msg)) {
        logger.error("[task-dispatch] 占位 WorkflowRun create 失败", { error: msg })
      }
      // 唯一约束冲突 = 已存在（幂等），不阻断
    }

    // P1.2b: search.deliverable 幂等检查 — 相同 idempotencyKey 不重复执行 connector
    // 在 dispatch 前查既有 ActionReceipt，若已存在则短路返回既有结果
    // 注意：ActionReceipt.idempotencyKey 只有 @@index（非 @unique），必须用 findFirst
    if (intent.actionType === "search.deliverable") {
      const existingReceipt = await prisma.actionReceipt.findFirst({
        where: { idempotencyKey: workflowRunId, workspaceId },
        select: {
          receiptId: true,
          outcome: true,
          failureReason: true,
          taskId: true,
          workflowRunId: true,
          response: true,
        },
      }).catch(() => null)

      if (existingReceipt) {
        // 幂等命中：返回既有 receipt 结果，不调用 dispatch
        await writeAuditLog({
          actor: classifyActor,
          action: AuditAction.TASK_DISPATCH,
          targetType: "task",
          targetId: taskId,
          detail: `search.deliverable 幂等命中: idempotencyKey=${workflowRunId}, 跳过重复 dispatch`,
          riskLevel: "low",
          workspaceId,
          workflowRunId,
          traceId,
          contextSnapshot: {
            idempotent: true,
            existingReceiptId: existingReceipt.receiptId,
            existingOutcome: existingReceipt.outcome,
          },
        }).catch(() => {})

        const searchResultCount = (existingReceipt.response as { resultCount?: number })?.resultCount ?? 0
        return {
          intent,
          dispatched: true,
          taskId,
          workflowRunId,
          status: existingReceipt.outcome === "success" ? "completed" : "failed",
          automationLevel,
          riskLevel: intent.riskLevel,
          actionType: intent.actionType,
          fallback: false,
          kind: "search.deliverable" as const,
          plan: {
            planId: planResult.planId,
            version: planResult.version,
            status: planResult.status,
            approvalCheckpointId: planResult.approvalCheckpointId,
            requiresApproval: planResult.requiresApproval,
            blocked: planResult.blocked,
          },
          searchOutcome: existingReceipt.outcome as "success" | "failure",
          searchFailureReason: existingReceipt.failureReason,
          searchResultCount,
          receiptId: existingReceipt.receiptId,
        }
      }
    }

    // 写 task.dispatch 审计（与 chat/route 原分支 A 行为对齐）
    await writeAuditLog({
      actor: classifyActor,
      action: AuditAction.TASK_DISPATCH,
      targetType: "task",
      targetId: taskId,
      detail: `${intent.actionType === "research.deliverable" ? "研究型" : "搜索型"}交付已派发(fire-and-forget): "${inputText.slice(0, 80)}"`,
      riskLevel: (intent.riskLevel === "critical" ? "high" : intent.riskLevel) as "low" | "medium" | "high",
      workspaceId,
      workflowRunId,
      traceId,
      contextSnapshot: {
        path: `${intent.actionType}.async`,
        actionType: intent.actionType,
        automationLevel,
      },
    }).catch(() => {})

    // 异步执行（fire-and-forget）
    if (intent.actionType === "research.deliverable") {
      // P1.1: orchestrator 复用 dispatch 生成的 taskId/workflowRunId/traceId
      ;(async () => {
        try {
          const { runResearchOrchestrator } = await import("@/lib/server/workflow/research-orchestrator")
          const { callLlmText } = await import("@/lib/server/llm-provider")
          const { emitEvent } = await import("@hermesclaw/openclaw-adapter")
          const { randomUUID } = await import("crypto")

          const result = await runResearchOrchestrator({
            request: {
              query: inputText.slice(0, 500),
              audience: "executive",
              purpose: "decision",
              depth: "deep",
              locale: "zh-CN",
              industryId: industryId && industryId !== "general" ? industryId : undefined,
              chartPolicy: "evidence-only",
              automationLevel,
              riskLevel: intent.riskLevel === "critical" ? "high" : intent.riskLevel,
            },
            workspaceId,
            idempotencyKey: workflowRunId,
            // P1.1: 复用 dispatch 生成的真实 ID
            taskId,
            workflowRunId,
            traceId,
            llmComplete: async (prompt: string) => {
              const provider = process.env.HERMES_LLM_PROVIDER === "anthropic" ? "anthropic" : "deepseek"
              return await callLlmText({
                provider,
                model: process.env.HERMES_LLM_MODEL || "deepseek-chat",
                systemPrompt: "你是 Hermes 研究助手，按用户 prompt 输出结构化文本。",
                userPrompt: prompt,
              })
            },
          })

          await prisma.workflowRun.update({
            where: { runId: workflowRunId },
            data: { status: "completed", completedAt: new Date() },
          }).catch(() => {})

          emitEvent({
            eventId: `evt-${randomUUID()}`,
            taskId,
            workflowRunId,
            runtimeId: "research-orchestrator",
            eventType: "run.completed",
            status: "completed",
            timestamp: new Date().toISOString(),
            payload: {
              workflowRunId,
              reportId: result.reportId,
              reportRevision: result.reportRevision,
              qualityStatus: result.qualityStatus,
            },
            version: "1.0.0",
          })
        } catch (err) {
          await prisma.workflowRun.update({
            where: { runId: workflowRunId },
            data: {
              status: "failed",
              errorMessage: err instanceof Error ? err.message.slice(0, 1000) : String(err),
              completedAt: new Date(),
            },
          }).catch(() => {})

          const { emitEvent } = await import("@hermesclaw/openclaw-adapter")
          const { randomUUID } = await import("crypto")
          emitEvent({
            eventId: `evt-${randomUUID()}`,
            taskId,
            workflowRunId,
            runtimeId: "research-orchestrator",
            eventType: "run.failed",
            status: "failed",
            timestamp: new Date().toISOString(),
            payload: { workflowRunId, error: err instanceof Error ? err.message : String(err) },
            version: "1.0.0",
          })
          logger.error("[task-dispatch] runResearchOrchestrator (fire-and-forget) 失败", { error: err instanceof Error ? err.message : String(err) })
        }
      })()
    } else {
      // P1.2b-v3: search.deliverable 真实执行闭环
      // 通过 OpenClaw ExecutionAdapter 同步调用 web-search connector
      // 1. Hermes 直接构造完整 TaskEnvelope（不调用 createTaskEnvelope，不在执行层覆盖 ID）
      // 2. await adapter.dispatch(env) 触发 OpenClaw 内部执行
      //    - OPENCLAW_WEB_SEARCH_MODE="mock"：webSearchLocalExecutor → searchWeb (Tavily)
      //    - OPENCLAW_WEB_SEARCH_MODE="real"/未设置：HTTP gateway → 真实 OpenClaw REST API
      // 3. dispatch 返回后，caller 负责 receipt 持久化 + WorkflowRun 终态 + ExecutionSummary
      const searchStartedAt = new Date()
      // 读取执行模式（mock / real），写入 receipt/summary/audit contextSnapshot
      const executionMode = getWebSearchExecutionMode()
      try {
        // 1. Hermes 直接构造完整 TaskEnvelope（所有字段由 Hermes 决定，执行层不得改写）
        //    不再调用 createTaskEnvelope + 覆盖 ID（v3 修订点 #2）
        const env: TaskEnvelope = {
          taskId,                                   // Hermes 真实 ID
          workflowRunId,                             // Hermes 真实 ID
          workspaceId,
          industryId: industryId && industryId !== "general" ? industryId : "generic",
          agentId: "hermes.search.dispatcher",
          actionType: "search.web",
          input: {
            query: inputText.slice(0, 500),
            maxResults: 5,
            traceId, // traceId 放 input（TaskEnvelope schema 无独立 traceId 字段）
          } as Record<string, unknown>,
          automationLevel,                           // 不改写
          riskLevel: intent.riskLevel,               // 不改写
          idempotencyKey: workflowRunId,             // idempotencyKey = workflowRunId（Hermes 决定）
          callbackTarget: "search.openclaw",
          policySnapshotVersion: "v1.0.0",
          version: "1.0.0",
        }

        // 2. 通过 ExecutionAdapter 调用 OpenClaw
        const adapter = getWebSearchAdapter()
        const dispatchResult = await adapter.dispatch(env)
        const finalStatus = await adapter.getStatus(taskId)
        const searchCompletedAt = new Date()
        const durationMs = searchCompletedAt.getTime() - searchStartedAt.getTime()

        // 3. 判定 outcome + failureReason
        const outcome: "success" | "failure" =
          finalStatus === "completed" ? "success" : "failure"
        const failureReason: string | null =
          finalStatus === "failed" ? "openclaw_search_failed"
          : finalStatus === null ? "openclaw_status_unknown"
          : finalStatus === "cancelled" ? "openclaw_search_cancelled"
          : null

        // 4. 提取搜索结果（从 dispatch 事件 payload，简化：从 OpenClawTaskResult.outputs）
        //    注意：dispatch 返回 { eventId }，真实 outputs 在 LocalExecutor 返回的 OpenClawTaskResult 中
        //    这里通过 adapter.getStatus 已拿到终态，但 outputs 需要从 ExecutionEvent payload 获取
        //    为简化 P1.2b，resultCount 从 dispatch payload 不获取（留空），由后续 P2 通过事件订阅补全
        const resultCount = 0 // 占位；P2 可通过 subscribe(taskId) 获取 tool.call.completed.payload.result.resultCount
        const sourceUrls: string[] = [] // 占位；同上
        const receiptId = `rcpt-${crypto.randomUUID()}`

        // 5. Receipt 持久化（通用 ActionReceipt + SearchActionReceipt 领域投影双写）
        //    v3: 传入 executionMode，写入 response.executionMode / SearchActionReceipt.accessMode
        //    注意：不显式传入 accessMode，由 persistSearchReceipt 根据 executionMode+outcome 推导
        //    （mock:mock:local-executor / mock:unavailable / real:official-api / real:unavailable）
        await persistSearchReceipt({
          receiptId,
          taskId,
          workflowRunId,
          traceId,
          workspaceId,
          connectorId: "search",
          idempotencyKey: workflowRunId,
          outcome,
          executedAt: searchCompletedAt,
          response: {
            eventId: dispatchResult.eventId,
            finalStatus,
            resultCount,
            sourceUrls,
            durationMs,
          },
          failureReason,
          errorCode: outcome === "failure" ? failureReason ?? undefined : undefined,
          durationMs,
          sourceUrls,
          engineType: "tavily",
          engineId: "tavily",
          // accessMode 不传入，由 persistSearchReceipt 根据 executionMode 推导
          cacheHit: false,
          attempt: 1,
          industryId: industryId && industryId !== "general" ? industryId : "generic",
          agentId: "hermes.search.dispatcher",
          userId: classifyActor,
          intentType: "search.deliverable",
          riskLevel: intent.riskLevel,
          automationLevel,
          query: inputText.slice(0, 500),
          executionMode,
        })

        // 6. WorkflowRun 终态
        await prisma.workflowRun.update({
          where: { runId: workflowRunId },
          data: {
            status: outcome === "success" ? "completed" : "failed",
            completedAt: searchCompletedAt,
            ...(failureReason && { errorMessage: failureReason }),
          },
        }).catch((err) => {
          logger.error("[task-dispatch] WorkflowRun 终态更新失败", { error: err instanceof Error ? err.message : String(err) })
        })

        // 7. ExecutionSummary
        //    v3: 传入 executionMode（mock 模式下 error 加 [mock-mode] 前缀）
        //    eventCount=4：run.started + tool.call.started + tool.call.completed/failed + run.completed/failed
        await storeExecutionSummary({
          summaryId: `es-${workflowRunId}`,
          taskId,
          workflowRunId,
          workspaceId,
          finalStatus: outcome === "success" ? "completed" : "failed",
          startedAt: searchStartedAt,
          completedAt: searchCompletedAt,
          eventCount: 4, // v3: 4 事件链
          receiptHashes: [],
          ...(failureReason && { error: failureReason }),
          executionMode,
        })

        // 8. 审计
        await writeAuditLog({
          actor: classifyActor,
          action: outcome === "success" ? "task.completed" : "task.failed",
          targetType: "task",
          targetId: taskId,
          detail: outcome === "success"
            ? `联网搜索完成: receiptId=${receiptId}, durationMs=${durationMs}, mode=${executionMode}`
            : `联网搜索失败: ${failureReason}, receiptId=${receiptId}, mode=${executionMode}`,
          riskLevel: outcome === "success" ? "low" : "high",
          workspaceId,
          workflowRunId,
          traceId,
          contextSnapshot: {
            receiptId,
            eventId: dispatchResult.eventId,
            finalStatus,
            durationMs,
            outcome,
            failureReason,
            executionMode,
            eventCount: 4,
          },
        }).catch(() => {})

        return {
          intent,
          dispatched: true,
          taskId,
          workflowRunId,
          status: outcome === "success" ? "completed" : "failed",
          automationLevel,
          riskLevel: intent.riskLevel,
          actionType: intent.actionType,
          fallback: false,
          kind: "search.deliverable" as const,
          plan: {
            planId: planResult.planId,
            version: planResult.version,
            status: planResult.status,
            approvalCheckpointId: planResult.approvalCheckpointId,
            requiresApproval: planResult.requiresApproval,
            blocked: planResult.blocked,
          },
          searchOutcome: outcome,
          searchFailureReason: failureReason,
          searchResultCount: resultCount,
          receiptId,
        }
      } catch (err) {
        // P1.2b-v3: 未预期异常 → 受控 failed 返回（不遗留 pending，不抛错到 chat/route）
        const errMsg = err instanceof Error ? err.message : String(err)
        const searchCompletedAt = new Date()
        const durationMs = searchCompletedAt.getTime() - searchStartedAt.getTime()
        logger.error("[task-dispatch] executeSearchViaOpenClaw 未捕获异常", { error: errMsg, executionMode })

        // WorkflowRun 终态
        await prisma.workflowRun.update({
          where: { runId: workflowRunId },
          data: {
            status: "failed",
            errorMessage: `search_unexpected_error: ${errMsg.slice(0, 1000)}`,
            completedAt: searchCompletedAt,
          },
        }).catch(() => {})

        // ExecutionSummary（mock 模式下 error 加 [mock-mode] 前缀）
        await storeExecutionSummary({
          summaryId: `es-${workflowRunId}`,
          taskId,
          workflowRunId,
          workspaceId,
          finalStatus: "failed",
          startedAt: searchStartedAt,
          completedAt: searchCompletedAt,
          eventCount: 0, // 异常前可能未发射事件
          receiptHashes: [],
          error: `search_unexpected_error: ${errMsg}`,
          executionMode,
        }).catch(() => {})

        return {
          intent,
          dispatched: true,
          taskId,
          workflowRunId,
          status: "failed",
          automationLevel,
          riskLevel: intent.riskLevel,
          actionType: intent.actionType,
          fallback: false,
          kind: "search.deliverable" as const,
          plan: {
            planId: planResult.planId,
            version: planResult.version,
            status: planResult.status,
            approvalCheckpointId: planResult.approvalCheckpointId,
            requiresApproval: planResult.requiresApproval,
            blocked: planResult.blocked,
          },
          searchOutcome: "failure",
          searchFailureReason: `search_unexpected_error: ${errMsg}`,
          searchResultCount: 0,
          receiptId: null,
        }
      }
    }

    return {
      intent,
      dispatched: true,
      taskId,
      workflowRunId,
      status: "running",
      automationLevel,
      riskLevel: intent.riskLevel,
      actionType: intent.actionType,
      fallback: false,
      kind: intent.actionType as "research.deliverable" | "search.deliverable",
      plan: {
        planId: planResult.planId,
        version: planResult.version,
        status: planResult.status,
        approvalCheckpointId: planResult.approvalCheckpointId,
        requiresApproval: planResult.requiresApproval,
        blocked: planResult.blocked,
      },
    }
  }

  // 4. deliverable：幂等检查 — 同一 taskId 已存在 Task 则不重复派发
  if (input.taskId) {
    const existingTask = await prisma.task.findFirst({
      where: { id: input.taskId, workspaceId },
      select: { id: true, relatedId: true, status: true },
    })
    if (existingTask) {
      // 幂等命中：返回已有结果，不重复创建 Task/WorkflowRun
      const existingRunId = existingTask.relatedId || null
      await writeAuditLog({
        actor: classifyActor,
        action: AuditAction.TASK_DISPATCH,
        targetType: "task",
        targetId: existingTask.id,
        detail: `幂等命中: taskId=${existingTask.id} 已存在，跳过重复派发`,
        riskLevel: "low",
        workspaceId,
        traceId: input.traceId,
        contextSnapshot: { idempotent: true, existingRunId },
      }).catch(() => {})
      return {
        intent,
        dispatched: true,
        taskId: existingTask.id,
        workflowRunId: existingRunId,
        status: existingTask.status === "DONE" ? "pending" : (existingTask.status === "CANCELLED" ? "failed" : "running"),
        automationLevel: intent.automationLevel,
        riskLevel: intent.riskLevel,
        actionType: intent.actionType,
        fallback: false,
        kind: "generic.deliverable" as const,
      }
    }
  }

  // 5. 写入 chat.delivery.requested 审计（仅 deliverable，派发前留痕）
  await writeAuditLog({
    actor: classifyActor,
    action: AuditAction.CHAT_DELIVERY_REQUESTED,
    targetType: "task",
    targetId: input.taskId || `delivery-${Date.now()}`,
    detail: `交付型请求已发起: actionType=${intent.actionType}, requiresApproval=${intent.requiresApproval}`,
    riskLevel: (intent.riskLevel === "critical" ? "high" : intent.riskLevel) as "low" | "medium" | "high",
    workspaceId,
    traceId: input.traceId,
    contextSnapshot: {
      actionType: intent.actionType,
      riskLevel: intent.riskLevel,
      requiresApproval: intent.requiresApproval,
      inputText: inputText.slice(0, 500),
    },
  }).catch((err) => {
    logger.error("[task-dispatch] chat.delivery.requested 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  // 6. 生成交付计划（Phase 2：Hermes 唯一裁定，L1/L2 dispatched / L3 proposed+ApprovalCheckpoint / L4 cancelled）
  //    计划内部调用 checkAutomationGate 门禁判定；L3/L4 阻断实际执行，不创建 Task/WorkflowRun
  const planPayload: DeliveryPlanPayload = {
    goal: truncateTitle(inputText),
    scope: intent.actionType,
    steps: [
      {
        id: "step-1",
        label: "执行交付动作",
        actionType: intent.actionType,
        hasExternalSideEffect: ["email.send", "data.write", "deploy", "connector.call"].includes(intent.actionType),
      },
    ],
    acceptanceCriteria: [`动作 ${intent.actionType} 执行成功且 AuditLog 留痕`],
    risks: intent.riskLevel === "high" || intent.riskLevel === "critical"
      ? [{ description: `${intent.actionType} 属高风险动作`, severity: "high" }]
      : [{ description: `${intent.actionType} 常规风险`, severity: intent.riskLevel === "medium" ? "medium" : "low" }],
    automationLevel,
    rollbackPlan: intent.actionType === "data.write" ? "通过数据库事务回滚" : "无副作用，无需回滚",
  }

  const planResult = await createDeliveryPlan({
    workspaceId,
    taskId: input.taskId || `task-${crypto.randomUUID()}`,
    workflowRunId: input.workflowRunId,
    inputText,
    goal: planPayload.goal,
    scope: planPayload.scope,
    steps: planPayload.steps,
    acceptanceCriteria: planPayload.acceptanceCriteria,
    risks: planPayload.risks,
    automationLevel,
    riskLevel: intent.riskLevel,
    rollbackPlan: planPayload.rollbackPlan,
    policySnapshotVersion: "1.0.0",
    traceId: input.traceId,
    confirmed,
  })

  // 7. L3/L4 阻断：返回 blocked 结果，不创建 Task/WorkflowRun，等待审批或人工处理
  if (planResult.blocked) {
    return {
      intent,
      dispatched: false,
      taskId: input.taskId || null,
      workflowRunId: input.workflowRunId || null,
      status: "blocked",
      automationLevel,
      riskLevel: intent.riskLevel,
      actionType: intent.actionType,
      fallback: false,
      kind: "generic.deliverable" as const,
      checkpointId: planResult.approvalCheckpointId || undefined,
      plan: {
        planId: planResult.planId,
        version: planResult.version,
        status: planResult.status,
        approvalCheckpointId: planResult.approvalCheckpointId,
        requiresApproval: planResult.requiresApproval,
        blocked: planResult.blocked,
        blockReason: planResult.blockReason,
      },
    }
  }

  // 8. L1/L2 放行：继续现有派发链路（findActiveAgent → parseIntent → Task → WorkflowRun → 审计）
  const agent = await findActiveAgent(workspaceId)
  if (!agent) {
    throw new TaskDispatchError(400, "当前工作空间没有可用智能体，无法调度任务", "NO_ACTIVE_AGENT")
  }

  // 9. 风险等级派生（复用意图分类结果）
  const riskLevel = intent.riskLevel

  // 10. 自动化门禁（AGENTS.md §4.7）— L1/L2 放行；L3 已在 createDeliveryPlan 创建 checkpoint 短路；L4 已在 plan 阶段取消
  const gate = await checkAutomationGate(
    {
      automationLevel,
      riskLevel,
      confirmed,
      actionName: "调度任务",
    },
    undefined,
  )

  if (!gate.ok) {
    // 防御性兜底：理论上 L1/L2 不会走到这里；若走到则记审计并抛错
    const actor = await actorFromSession()
    await createAuditEntry({
      actor,
      action: "task.dispatch",
      targetType: "task",
      targetId: `blocked-${Date.now()}`,
      detail: `任务调度被门禁拦截: "${truncateTitle(inputText)}"`,
      riskLevel: mapAutomationToAuditRisk(automationLevel),
      workspaceId,
      automationLevel,
      triggeredBy: "user",
      contextSnapshot: {
        inputText: inputText.slice(0, 500),
        automationLevel,
        riskLevel,
        blockedReason: automationLevel === "L4" ? "L4 绝对禁止自动执行" : "L3 需二次确认",
      },
    })

    if (automationLevel === "L4") {
      throw new TaskDispatchError(
        403,
        "L4 动作禁止系统自动审批，须在源业务系统人工发起",
        "L4_FORBIDDEN",
      )
    }
    throw new TaskDispatchError(
      409,
      "L3 高风险操作需二次确认",
      "REQUIRES_CONFIRMATION",
    )
  }

  // 11. 意图解析（可能失败，失败则 fallback）
  let envelope: TaskEnvelope
  let fallback = false
  let parseError: Error | undefined

  try {
    envelope = await parseIntentToTaskEnvelope(
      inputText,
      {
        workspaceId,
        agentId: agent.id,
        // Workspace 无 industryId；优先使用请求参数，回退到 agent 的行业绑定
        industryId: industryId || agent.industryId || "general",
        automationLevel,
        riskLevel,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
      },
      undefined,
    )
  } catch (err) {
    parseError = err instanceof Error ? err : new Error(String(err))
    envelope = buildFallbackTaskEnvelope(input, agent.id)
    fallback = true
  }

  // 6. 创建 Task 数据库记录（自动关联 Project，使空间板块可见）
  const taskTitle = truncateTitle(inputText)

  // 查找或创建 workspace 默认 Project
  let projectId: string | null = null
  try {
    const existingProject = await prisma.project.findFirst({
      where: { workspaceId, status: "active" },
      select: { id: true },
    })
    if (existingProject) {
      projectId = existingProject.id
    } else {
      // workspace 下没有任何 Project，自动创建默认"Agent 任务空间"
      const newId = crypto.randomUUID()
      await prisma.project.create({
        data: {
          id: newId,
          workspaceId,
          name: "Agent 任务空间",
          type: "product-line",
          status: "active",
          owner: gate.actor,
          activeAgents: JSON.stringify([agent.id]),
          riskPoints: "[]",
          nextActions: "[]",
          tags: JSON.stringify(["agent-dispatch", "auto-created"]),
        },
      })
      projectId = newId
    }
  } catch (e) {
    console.warn("[dispatchTaskFromChat] Project auto-create failed:", e)
  }

  const task = await prisma.task.create({
    data: {
      id: envelope.taskId,
      workspaceId,
      title: taskTitle,
      description: inputText,
      status: "OPEN",
      priority: riskLevel === "high" || riskLevel === "critical" ? "HIGH" : riskLevel === "medium" ? "MEDIUM" : "LOW",
      source: "manual",
      relatedType: "task-envelope",
      relatedId: envelope.taskId,
      projectId,
    },
  })

  // 7. 写入 AuditLog 预记录（task.dispatch）
  const actor = gate.actor
  const auditEntry = await createAuditEntry({
    actor,
    action: "task.dispatch",
    targetType: "task",
    targetId: envelope.taskId,
    detail: `从聊天入口调度任务: "${truncateTitle(inputText)}"${fallback ? " (fallback)" : ""}`,
    riskLevel: mapAutomationToAuditRisk(envelope.automationLevel),
    workspaceId,
    automationLevel: envelope.automationLevel,
    triggeredBy: "user",
    workflowRunId: envelope.workflowRunId,
    contextSnapshot: {
      inputText: inputText.slice(0, 500),
      taskId: envelope.taskId,
      workflowRunId: envelope.workflowRunId,
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
      actionType: envelope.actionType,
      fallback,
      parseError: parseError ? parseError.message : undefined,
    },
  })

  // 8. 派生 WorkflowRun
  const dispatchStartedAt = new Date()
  let runResult: { runId: string; status: "pending" | "running" } | null = null
  try {
    runResult = await envelopeToWorkflowRun(
      envelope,
      workspaceId,
      agent.id,
      envelope.industryId,
      agent.name,
      auditEntry.auditId,  // 传入 auditEntryId，异步执行失败时更新审计状态
    )
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      contextSnapshot: {
        taskId: envelope.taskId,
        workflowRunId: runResult.runId,
        status: runResult.status,
      },
    })
  } catch (runErr) {
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: `WorkflowRun 派生失败: ${runErr instanceof Error ? runErr.message : "未知错误"}`,
    })
    // P2 治理闭环：派生失败也写 ExecutionSummary 留痕（finalStatus=failed）
    // M11 任务3.2：派生失败时 workflowRunId 还不存在，aggregates 会返回 0/[]，这是预期行为
    const failedAggregates = await computeExecutionSummaryAggregates(
      workspaceId,
      envelope.workflowRunId,
    )
    await storeExecutionSummary({
      summaryId: `es-${envelope.taskId}`,
      taskId: envelope.taskId,
      workflowRunId: envelope.workflowRunId,
      workspaceId,
      finalStatus: "failed",
      startedAt: dispatchStartedAt,
      completedAt: new Date(),
      eventCount: failedAggregates.eventCount,
      receiptHashes: failedAggregates.receiptHashes,
      error: runErr instanceof Error ? runErr.message : String(runErr),
    })
    // Task 已创建，但 WorkflowRun 失败；返回失败状态，前端可重试或展示
    return {
      intent,
      dispatched: true,
      taskId: envelope.taskId,
      workflowRunId: null,
      status: "failed",
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
      actionType: envelope.actionType,
      fallback,
      kind: "generic.deliverable" as const,
      plan: {
        planId: planResult.planId,
        version: planResult.version,
        status: planResult.status,
        approvalCheckpointId: planResult.approvalCheckpointId,
        requiresApproval: planResult.requiresApproval,
        blocked: planResult.blocked,
      },
    }
  }

  // P2 治理闭环：成功派生也写 ExecutionSummary（finalStatus=completed 表示派发成功，
  // 异步执行结果由 executeWorkflowRun 自己再补一次终态汇总）
  // M11 任务3.2：派发成功时 runResult.runId 已存在，aggregates 真实计算
  const successAggregates = await computeExecutionSummaryAggregates(
    workspaceId,
    runResult.runId,
  )
  await storeExecutionSummary({
    summaryId: `es-${runResult.runId}`,
    taskId: envelope.taskId,
    workflowRunId: runResult.runId,
    workspaceId,
    finalStatus: "completed",
    startedAt: dispatchStartedAt,
    completedAt: new Date(),
    eventCount: successAggregates.eventCount,
    receiptHashes: successAggregates.receiptHashes,
  })

  return {
    intent,
    dispatched: true,
    taskId: envelope.taskId,
    workflowRunId: runResult.runId,
    status: runResult.status,
    automationLevel: envelope.automationLevel,
    riskLevel: envelope.riskLevel,
    actionType: envelope.actionType,
    fallback,
    kind: "generic.deliverable" as const,
    plan: {
      planId: planResult.planId,
      version: planResult.version,
      status: planResult.status,
      approvalCheckpointId: planResult.approvalCheckpointId,
      requiresApproval: planResult.requiresApproval,
      blocked: planResult.blocked,
    },
  }
}
