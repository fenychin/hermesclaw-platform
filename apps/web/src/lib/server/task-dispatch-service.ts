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
import { checkAutomationGate, validateTaskAutomationLevel } from "@/lib/server/guardrail"
import { GuardrailViolationError } from "@/lib/server/exceptions"
import { createAuditEntry, updateAuditEntry, actorFromSession, writeAuditLog } from "@/lib/server/audit"
import { dispatchEnvelope } from "@/lib/server/workflow/runtime-engine"
import { storeExecutionSummary, computeExecutionSummaryAggregates } from "@/lib/server/execution-summary-store"
import { mapAutomationToAuditRisk } from "@/types"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { AutomationLevel, RiskLevel, TaskEnvelope } from "@orrix/agent-os/event-contracts"
import { TaskEnvelopeSchema } from "@orrix/agent-os/event-contracts"

export interface DispatchTaskInput {
  inputText: string
  workspaceId: string
  userId?: string
  industryId?: string
  // P1-1 安全修复：automationLevel / confirmed 已从输入契约移除——
  // 等级由服务端从 workspace 配置读取（防提权），确认由 ApprovalCheckpoint 审批承载（防确认旁路）
  idempotencyKey?: string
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
  // 修复 v2：AGENTS.md §3.2 治理真相源必须是 Hermes 服务端。
  // 客户端传 taskId / workflowRunId 仅作幂等键引用，绝不能作为权威 taskId 写入数据库。
  // 若客户端未提供或提供的是临时占位（task- / run- 前缀），一律由服务端派生。
  const clientProvidedTaskId = input.taskId && !input.taskId.startsWith("task-") ? input.taskId : null
  const clientProvidedWorkflowRunId =
    input.workflowRunId && !input.workflowRunId.startsWith("run-") ? input.workflowRunId : null

  const taskId = clientProvidedTaskId || `task-${crypto.randomUUID()}`
  const workflowRunId = clientProvidedWorkflowRunId || `run-${crypto.randomUUID()}`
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
  const { inputText, workspaceId, industryId } = input

  // 1. 获取 workspace 默认自动化等级
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } })
  const workspaceAutomationLevel = (workspace?.automationLevel as AutomationLevel) || "L2"
  // P1-1 安全修复：等级强制封顶为 workspace 配置值——客户端无法通过请求体提权或降级
  const automationLevel = workspaceAutomationLevel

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
    // P1-1：confirmed 不再由客户端请求携带；L3 拦截后用户经 ApprovalCheckpoint 审批确认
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
      confirmed: false,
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

  // P1-2 安全修复：主派发链挂载 envelope 等级封顶校验（纵深防御）——
  // 即使上游（意图解析 / fallback / 未来新增路径）产生超出 workspace 等级的 envelope，
  // 在落库与派发前统一拦截：guardrail 内部写 guardrail.violation 审计 + 高危时创建 ApprovalCheckpoint
  try {
    const envelopeActor = await actorFromSession()
    await validateTaskAutomationLevel(envelope, envelopeActor)
  } catch (err) {
    if (err instanceof GuardrailViolationError) {
      throw new TaskDispatchError(403, err.message, "AUTOMATION_LEVEL_EXCEEDED")
    }
    throw err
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
