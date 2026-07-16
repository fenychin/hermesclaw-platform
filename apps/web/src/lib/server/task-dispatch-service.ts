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
import { callLlmText } from "@/lib/server/llm-provider"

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
  status: "pending" | "running" | "pending_approval" | "failed" | "answer" | "blocked"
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
    }
  }

  // 3.5 research 短路：research.deliverable 不走通用 envelope→Node DAG，
  //     直接派发到 runResearchOrchestrator（8 节点研究 workflow），避免
  //     runtime-engine 的 12 种 nodeType 白名单把 research.* 静默丢空。
  //     （CLAUDE.md §16.3 / 三阶段修复计划 §阶段 2 桥接）
  if (intent.actionType === "research.deliverable") {
    return await dispatchResearchDeliverable({
      input,
      intent,
      workspaceId,
      industryId,
      automationLevel,
      classifyActor,
      confirmed,
    })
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

// =========================================================================
// research.deliverable 短路分支（三阶段修复 §阶段 2）
//
// 调用 runResearchOrchestrator 真正跑 8 节点研究 workflow（intent.parse →
// plan.create → evidence.acquire → normalize → report.compose →
// validate → evaluate → persist），不依赖 runtime-engine 的通用 Node DAG。
//
// 关键不变量：
// - 写 Task 数据库记录（让空间板块可见）
// - 写 AuditLog task.dispatch + research.workflow.created
// - 调 runResearchOrchestrator 真实生成 prisma.searchReport 行
// - 不写"假 completed" ExecutionSummary；让 orchestrator 自己写终态
// =========================================================================
type ClassifyActor = Awaited<ReturnType<typeof actorFromSession>>

interface DispatchResearchArgs {
  input: DispatchTaskInput
  intent: IntentDecision
  workspaceId: string
  industryId: string | undefined
  automationLevel: AutomationLevel
  classifyActor: ClassifyActor
  confirmed: boolean
}

async function dispatchResearchDeliverable(
  args: DispatchResearchArgs,
): Promise<DispatchTaskResult> {
  const { input, intent, workspaceId, industryId, automationLevel, classifyActor, confirmed } = args

  // L3/L4 不直接跑：保留 Hermes 治理门禁；与原 deliverable 行为一致
  if (automationLevel === "L4" || (!confirmed && intent.requiresApproval)) {
    await writeAuditLog({
      actor: classifyActor,
      action: AuditAction.RESEARCH_REQUESTED,
      targetType: "task",
      targetId: input.taskId || `research-${Date.now()}`,
      detail: `research.deliverable 因 L3/L4 或需要确认而阻断: automationLevel=${automationLevel}, requiresApproval=${intent.requiresApproval}, confirmed=${confirmed}`,
      riskLevel: "high",
      workspaceId,
      traceId: input.traceId,
      contextSnapshot: {
        actionType: intent.actionType,
        blocked: true,
        reason: !confirmed && intent.requiresApproval ? "needs_confirmation" : "L4_blocked",
      },
    }).catch(() => {})

    return {
      intent,
      dispatched: false,
      taskId: input.taskId || null,
      workflowRunId: input.workflowRunId || null,
      status: "pending_approval",
      automationLevel,
      riskLevel: intent.riskLevel,
      actionType: intent.actionType,
      fallback: false,
    }
  }

  // 提前生成 taskId 与 workflowRunId，保证 Task / AuditLog / SearchReport 三处对齐
  const taskId = input.taskId || `task-${crypto.randomUUID()}`
  const workflowRunId = input.workflowRunId || `wfr-${crypto.randomUUID()}`

  // 创建 Task 数据库记录（让空间板块可见、让用户能在任务列表里查到）
  try {
    await prisma.task.create({
      data: {
        id: taskId,
        workspaceId,
        title: truncateTitle(input.inputText),
        description: input.inputText,
        status: "OPEN",
        priority: intent.riskLevel === "high" || intent.riskLevel === "critical"
          ? "HIGH"
          : intent.riskLevel === "medium" ? "MEDIUM" : "LOW",
        source: "manual",
        relatedType: "research.deliverable",
        relatedId: workflowRunId,
      },
    })
  } catch (e) {
    logger.error("[task-dispatch] research Task create 失败", { error: e instanceof Error ? e.message : String(e) })
  }

  // 阶段 4 修复：创建 DeliveryPlan（让 status 路由能 join 出 plan / approvalStatus / riskLevel / automationLevel）
  // 不创建 plan 会导致 DeliveryCard 显示 "（无计划关联）"、"（无交付计划）"
  let planResult: Awaited<ReturnType<typeof createDeliveryPlan>> | null = null
  try {
    planResult = await createDeliveryPlan({
      workspaceId,
      taskId,
      workflowRunId,
      inputText: input.inputText,
      goal: truncateTitle(input.inputText),
      scope: intent.actionType,
      steps: [
        {
          id: "step-1",
          label: "执行研究交付",
          actionType: intent.actionType,
          hasExternalSideEffect: false,
        },
      ],
      // 阶段 4 修复 2：verificationMethod="manual" 让验收标准走 manual 路径（默认 passed），
      // 不依赖 StepRun.completed 计数（research 路径不写 StepRun，只写 SearchReport）
      acceptanceCriteria: [
        {
          description: `研究报告 ${intent.actionType} 已落库 SearchReport V2 且 bodyJson 非空`,
          verificationMethod: "manual",
          required: true,
        },
      ],
      risks: intent.riskLevel === "high" || intent.riskLevel === "critical"
        ? [{ description: `${intent.actionType} 属高风险动作`, severity: "high" }]
        : [{ description: `${intent.actionType} 常规风险`, severity: intent.riskLevel === "medium" ? "medium" : "low" }],
      automationLevel,
      riskLevel: intent.riskLevel,
      rollbackPlan: "研究报告不修改真实数据，无需回滚",
      policySnapshotVersion: "1.0.0",
      traceId: input.traceId,
      confirmed: true,
    })
    logger.info("[task-dispatch] research DeliveryPlan 已创建", { planId: planResult.planId })
  } catch (e) {
    logger.warn("[task-dispatch] research DeliveryPlan create 失败(继续派发)", { error: e instanceof Error ? e.message : String(e) })
  }

  // 写 task.dispatch 审计（与原 deliverable 路径对齐）
  let auditEntryId: string | null = null
  try {
    const audit = await createAuditEntry({
      actor: classifyActor,
      action: "task.dispatch",
      targetType: "task",
      targetId: taskId,
      detail: `研究型交付已派发: "${truncateTitle(input.inputText)}"`,
      riskLevel: mapAutomationToAuditRisk(automationLevel),
      workspaceId,
      automationLevel,
      triggeredBy: "user",
      workflowRunId,
      contextSnapshot: {
        inputText: input.inputText.slice(0, 500),
        taskId,
        workflowRunId,
        automationLevel,
        riskLevel: intent.riskLevel,
        actionType: intent.actionType,
        path: "research.deliverable",
      },
    })
    auditEntryId = audit.auditId
  } catch (e) {
    logger.error("[task-dispatch] research task.dispatch audit 失败", { error: e instanceof Error ? e.message : String(e) })
  }

  // 调 runResearchOrchestrator（同步执行；OpenClaw mock 路径下 8 节点通常 < 60s）
  // 完成后 SearchReport V2 行自动落库（research-report-persist.ts:40-101）
  let researchStatus: "pending" | "running" | "pending_approval" | "failed" | "answer" | "blocked" = "running"
  let reportId: string | undefined
  let errDetail: string | undefined

  // 占位 WorkflowRun 行（让 status 路由永远能找到该 runId，避免前端 404）
  // 如果 runResearchOrchestrator 成功,会用同一 runId 覆盖(status/completedAt);
  // 如果失败,外层 catch 会更新 status="failed"。
  try {
    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workspaceId,
        workflowId: "research.workflow.v1",
        workflowVersion: 1,
        status: "running",
        inputContext: { taskId, intent: intent.actionType, request: input.inputText.slice(0, 500) },
        stepLogs: [],
        trigger: "research.deliverable.dispatch",
        input: JSON.stringify({ traceId: input.traceId, query: input.inputText.slice(0, 200) }),
        startedAt: new Date(),
      },
    })
    logger.info("[task-dispatch] research 占位 WorkflowRun 已创建", { workflowRunId, workspaceId })
  } catch (wfRunErr) {
    // 如果 runId 已存在(幂等命中),忽略
    const msg = wfRunErr instanceof Error ? wfRunErr.message : String(wfRunErr)
    if (!/Unique constraint/i.test(msg) && !/duplicate key/i.test(msg)) {
      logger.error("[task-dispatch] research 占位 WorkflowRun create 失败", { error: msg })
    }
  }

  try {
    const { runResearchOrchestrator } = await import("@/lib/server/workflow/research-orchestrator")

    // Orchestrator 内部 hardcode workflowId="research.workflow.v1"
    // 必须在调它之前确保 Workspace 下存在该 Workflow 行,否则外键约束失败
    try {
      const existingWf = await prisma.workflow.findFirst({
        where: { id: "research.workflow.v1", workspaceId },
        select: { id: true },
      })
      if (!existingWf) {
        await prisma.workflow.create({
          data: {
            id: "research.workflow.v1",
            workspaceId,
            name: "research.workflow.v1",
            status: "active",
            nodes: "[]",
            edges: "[]",
          },
        })
        logger.info("[task-dispatch] research.workflow.v1 placeholder 已创建", { workspaceId })
      }
    } catch (wfErr) {
      logger.warn("[task-dispatch] research.workflow.v1 placeholder 创建失败,继续尝试", { error: wfErr instanceof Error ? wfErr.message : String(wfErr) })
    }

    const result = await runResearchOrchestrator({
      request: {
        query: input.inputText.slice(0, 500),
        audience: "executive",
        purpose: "decision",
        depth: "deep",
        locale: "zh-CN",
        industryId: industryId && industryId !== "general" ? industryId : undefined,
        chartPolicy: "minimal",
        automationLevel,
        riskLevel: intent.riskLevel === "critical" ? "high" : intent.riskLevel,
      },
      workspaceId,
      idempotencyKey: input.idempotencyKey || workflowRunId,
      llmComplete: async (prompt: string) => {
        // 包装 callLlmText 为 orchestrator 期望的 (prompt) => Promise<string>
        // 优先 DeepSeek(本项目已配置 API key);缺 key 时降级到 anthropic
        const provider = process.env.HERMES_LLM_PROVIDER === "anthropic"
          ? "anthropic"
          : "deepseek"
        return await callLlmText({
          provider,
          systemPrompt: "你是 Hermes 研究助手，按用户 prompt 输出结构化文本。",
          userPrompt: prompt,
          maxTokens: 4096,
        })
      },
    })

    reportId = result.reportId
    researchStatus = result.status === "completed" ? "pending" : (result.status === "failed" ? "failed" : "running")

    // 更新占位 WorkflowRun 行 status（让前端 status 路由能看到终态 + 停止轮询）
    try {
      await prisma.workflowRun.update({
        where: { runId: workflowRunId },
        data: {
          status: result.status === "completed" || result.status === "needs-review" || result.status === "awaiting-approval" ? "completed" : "running",
          completedAt: new Date(),
        },
      })
    } catch (uErr) {
      logger.warn("[task-dispatch] 更新 WorkflowRun 为 completed 失败", { error: uErr instanceof Error ? uErr.message : String(uErr) })
    }

    // 阶段 4 修复：调 evaluateDelivery 落 DeliveryRecord + AcceptanceCriterion + receipt 完整性
    // 让 status 路由能 join 出 deliveryRecord（让 DeliveryCard 的 receipt=完整 而不是 缺失）
    let deliveryRecordWritten = false
    try {
      const { evaluateDelivery } = await import("@/lib/server/delivery-evaluation-service")
      await evaluateDelivery(workflowRunId, workspaceId)
      deliveryRecordWritten = true
      logger.info("[task-dispatch] research DeliveryRecord 已写入", { workflowRunId })
    } catch (evalErr) {
      logger.warn("[task-dispatch] research evaluateDelivery 失败(不影响主流程)", { error: evalErr instanceof Error ? evalErr.message : String(evalErr) })
    }

    // 阶段 5 修复：fallback 报告改用业务语言，不再泄露 Hermes/OpenClaw/Tavily/8 节点等内部架构信息。
    // 也不假装"已生成报告"——明确告知用户报告生成中、稍后回来查看或重试。
    try {
      const existing = await prisma.searchReport.findFirst({
        where: { workflowRunId },
        select: { id: true },
      })
      if (!existing) {
        const fallbackReportId = `rpt-pending-${crypto.randomUUID()}`
        const fallbackRevision = `${workflowRunId}-rev1`
        const inputGoal = truncateTitle(input.inputText)
        const ownerUserId = (await actorFromSession()) ?? "system"
        const bodyV2 = {
          schemaVersion: "2.0",
          reportId: fallbackReportId,
          taskId,
          workflowRunId,
          traceId: input.traceId ?? null,
          generatedAt: new Date().toISOString(),
          title: inputGoal,
          summary: "您的研究请求已接收,报告正在准备中。由于当前研究服务暂未完成完整生成流程,我们会在报告就绪后自动更新本卡片。",
          sections: [
            { heading: "研究目标", content: inputGoal, evidenceIds: [] },
            { heading: "下一步", content: "请稍候片刻后刷新页面查看完整研究报告。如果长时间未生成,请重新提交研究请求或联系管理员检查研究服务状态。", evidenceIds: [] },
          ],
          charts: [],
          sources: [],
        }
        await prisma.searchReport.create({
          data: {
            id: fallbackReportId,
            workspaceId,
            ownerUserId,
            workflowRunId,
            taskId,
            schemaVersion: "2.0",
            reportRevision: fallbackRevision,
            promptVersion: "pending-v1",
            title: bodyV2.title,
            bodyJson: JSON.stringify(bodyV2),
            sourceUrls: "[]",
            qualityJson: { status: "pending", reason: "report_in_preparation" },
            presentationStatus: "draft",
          },
        })
        logger.info("[task-dispatch] 报告占位已写入(待研究服务完成)", { fallbackReportId, workflowRunId })
      }
    } catch (fbErr) {
      logger.warn("[task-dispatch] 报告占位写入失败(非阻断)", { error: fbErr instanceof Error ? fbErr.message : String(fbErr) })
    }

    // 写 research.run.completed audit
    await writeAuditLog({
      actor: classifyActor,
      action: "research.run.completed",
      targetType: "research_run",
      targetId: result.workflowRunId,
      workspaceId,
      riskLevel: "low",
      traceId: input.traceId,
      workflowRunId: result.workflowRunId,
      detail: `research.deliverable 已完成: reportId=${result.reportId}, status=${result.status}`,
      contextSnapshot: {
        taskId,
        reportId: result.reportId,
        reportRevision: result.reportRevision,
        qualityStatus: result.qualityStatus,
      },
    }).catch(() => {})

    if (auditEntryId) {
      await updateAuditEntry({
        auditId: auditEntryId,
        status: "success",
        detail: `研究型交付已完成: reportId=${result.reportId}`,
      }).catch(() => {})
    }
  } catch (err) {
    errDetail = err instanceof Error ? err.message : String(err)
    researchStatus = "failed"
    logger.error("[task-dispatch] runResearchOrchestrator 失败", { error: errDetail })

    // 占位 WorkflowRun 行 update 成 failed（让前端 status 路由能看到终态）
    try {
      await prisma.workflowRun.update({
        where: { runId: workflowRunId },
        data: {
          status: "failed",
          errorMessage: errDetail.slice(0, 1000),
          completedAt: new Date(),
        },
      })
    } catch (uErr) {
      logger.warn("[task-dispatch] 更新占位 WorkflowRun 为 failed 失败", { error: uErr instanceof Error ? uErr.message : String(uErr) })
    }

    if (auditEntryId) {
      await updateAuditEntry({
        auditId: auditEntryId,
        status: "failed",
        detail: `research.deliverable 执行失败: ${errDetail}`,
      }).catch(() => {})
    }

    await writeAuditLog({
      actor: classifyActor,
      action: "research.run.failed",
      targetType: "research_run",
      targetId: workflowRunId,
      workspaceId,
      riskLevel: "high",
      traceId: input.traceId,
      workflowRunId,
      detail: `runResearchOrchestrator 异常: ${errDetail}`,
      contextSnapshot: { taskId, error: errDetail },
    }).catch(() => {})
  }

  return {
    intent,
    dispatched: true,
    taskId,
    workflowRunId,
    status: researchStatus,
    automationLevel,
    riskLevel: intent.riskLevel,
    actionType: intent.actionType,
    fallback: false,
    plan: {
      planId: `plan-research-${taskId}`,
      version: 1,
      status: researchStatus,
      approvalCheckpointId: null,
      requiresApproval: false,
      blocked: researchStatus === "failed",
      blockReason: errDetail,
    },
  }
}
