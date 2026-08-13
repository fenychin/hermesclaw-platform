import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { stringifyJsonField } from "@/lib/api-utils"
import { parseWizardIntent, type ParsedIntent } from "@/lib/server/intent-service"
import { captureSnapshot } from "@/lib/server/harness-snapshot"
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"
import { startCanary } from "@/lib/server/canary"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createTrace, withTraceStep, finalizeTrace } from "@/lib/server/reasoning-trace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { storeReceipt } from "@/lib/server/receipt-store"
import { getWorkspaceActivePolicySnapshotVersion, PolicySnapshotMissingError } from "@/lib/server/policy-snapshot-service"
import { AuditAction } from "@hermesclaw/event-contracts"
import type { AutomationLevel, RiskLevel, TaskEnvelope } from "@hermesclaw/event-contracts"
import type { AuditRiskLevel } from "@/types/harness"
import { TASK_ENVELOPE_CONTRACT_VERSION } from "@/lib/server/contract-versions"

export interface AgentWizardCreateInput {
  goal: string
  selectedSkillIds: string[]
  humanGates: string[]
  workspaceId: string
  industryId: string
  requestedBy: string
}

export interface AgentWizardCreateResult {
  agentId: string
  harnessId: string
  taskId: string
  workflowRunId: string
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  harnessStatus: "draft"
  approvalRequired: boolean
  approvalCheckpointId: string | null
  canaryStatus: "started" | "pending_approval"
  auditTraceId: string
  executionSummary: { summaryId: string } | null
}

export class AgentWizardServiceError extends Error {
  constructor(
    public readonly httpStatus: number,
    message: string,
    public readonly response?: Response
  ) {
    super(message)
    this.name = "AgentWizardServiceError"
  }
}

export async function createAgentFromWizard(
  input: AgentWizardCreateInput
): Promise<AgentWizardCreateResult> {
  const { goal, selectedSkillIds, humanGates, workspaceId, industryId } = input
  const actor = await actorFromSession()
  const agentId = crypto.randomUUID()
  const taskId = crypto.randomUUID()
  // P1-1 修复（AGENTS.md §3.1/§3.2/§3.4）：生成真实 workflowRunId，替代占位符 wizard-${taskId}-pending
  const runId = `run-${crypto.randomUUID()}`

  // P1-6 修复：从共享服务获取真实 active policy snapshot version，fail-closed
  let activePolicyVersion: string
  try {
    activePolicyVersion = await getWorkspaceActivePolicySnapshotVersion(workspaceId)
  } catch (err) {
    if (err instanceof PolicySnapshotMissingError) {
      throw new AgentWizardServiceError(
        400,
        "no active policy snapshot, cannot create agent",
        new Response(
          JSON.stringify({ success: false, error: { message: "no active policy snapshot, cannot create agent", code: "NO_ACTIVE_POLICY_SNAPSHOT" } }),
          { status: 400 }
        )
      )
    }
    throw new AgentWizardServiceError(500, `策略快照读取失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  const trace = createTrace({
    conversationId: taskId,
    workspaceId,
    agentId,
  })

  let parsedEnvelope: ParsedIntent
  try {
    parsedEnvelope = await withTraceStep(
      trace,
      {
        type: "intent.parse",
        label: "wizard.intent.parse",
        inputs: { goal, selectedSkillIds, humanGates, industryId },
      },
      async () =>
        parseWizardIntent({
          goal,
          selectedSkillIds,
          humanGates,
          workspaceId,
          industryId,
          agentId,
          taskId,
          workflowRunId: runId,
        })
    )
  } catch (err) {
    logger.error("agent-wizard-service: 意图解析失败", {
      workspaceId,
      error: err instanceof Error ? err.message : "未知错误",
    })
    throw new AgentWizardServiceError(
      500,
      err instanceof Error ? err.message : "意图解析失败"
    )
  } finally {
    finalizeTrace(trace)
  }

  await writeAuditLog({
    actor,
    action: AuditAction.AGENT_WIZARD_INTENT_PARSED,
    targetType: "task",
    targetId: taskId,
    detail: `Wizard 意图解析完成: actionType=${parsedEnvelope.actionType}, riskLevel=${parsedEnvelope.riskLevel}`,
    riskLevel: parsedEnvelope.riskLevel === "critical" ? "high" : (parsedEnvelope.riskLevel as AuditRiskLevel),
    workspaceId,
    traceId: trace.traceId,
  })

  const taskEnvelope: TaskEnvelope = {
    taskId,
    workflowRunId: runId,
    workspaceId,
    industryId,
    agentId,
    actionType: parsedEnvelope.actionType,
    input: { goal, skills: selectedSkillIds, humanGates },
    automationLevel: "L2",
    riskLevel: parsedEnvelope.riskLevel,
    idempotencyKey: `wizard-${workspaceId}-${Date.now()}`,
    callbackTarget: "/api/agents/wizard-create/callback",
    policySnapshotVersion: activePolicyVersion,
    version: TASK_ENVELOPE_CONTRACT_VERSION,
  }

  const gateResult = await checkAutomationGate(
    {
      automationLevel: null,
      riskLevel: taskEnvelope.riskLevel,
      confirmed: false,
      actionName: "创建智能体",
    },
    trace
  )

  let checkpointId: string | undefined
  if (!gateResult.ok) {
    if (gateResult.level === "L4") {
      throw new AgentWizardServiceError(
        403,
        "L4 自动化等级禁止创建",
        gateResult.response
      )
    }

    const checkpoint = await createApprovalCheckpoint({
      workspaceId,
      taskId,
      creator: input.requestedBy,
      triggerReason: "automation.level.l3_l4",
      riskLevel: taskEnvelope.riskLevel,
      automationLevel: (gateResult.level ?? "L3") as AutomationLevel,
      actionSummary: `智能体 ${agentId} 创建申请 ${gateResult.level ?? "L3"} 自动化授权`,
      inputSnapshot: taskEnvelope as Record<string, unknown>,
      policySnapshotVersion: activePolicyVersion,
      expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
    })
    checkpointId = checkpoint.checkpointId

    await writeAuditLog({
      actor,
      action: AuditAction.APPROVAL_REQUESTED,
      targetType: "approval",
      targetId: checkpointId,
      detail: `智能体创建需审批: ${gateResult.level ?? "L3"} 授权`,
      riskLevel: taskEnvelope.riskLevel === "critical" ? "high" : (taskEnvelope.riskLevel as AuditRiskLevel),
      workspaceId,
      workflowRunId: taskEnvelope.workflowRunId,
      traceId: trace.traceId,
    })
  }

  const bundleBase = buildHarnessBundle({
    agentId,
    workspaceId,
    industryId,
    goal,
    selectedSkillIds,
    humanGates,
    automationLevel: taskEnvelope.automationLevel,
    riskLevel: taskEnvelope.riskLevel,
    policySnapshotVersion: activePolicyVersion,
  })
  const harnessBundle = { ...bundleBase, status: "draft" as const }

  await prisma.agent.create({
    data: {
      id: agentId,
      workspaceId,
      name: goal.slice(0, 50),
      role: "AI 数字员工",
      description: goal,
      status: "draft",
      source: "custom",
      category: stringifyJsonField([industryId]),
      bindSkills: stringifyJsonField(selectedSkillIds),
      bindConnectors: stringifyJsonField([]),
      memoryPermission: "read",
      harnessVersion: "1.0.0",
      automationLevel: taskEnvelope.automationLevel,
      canDo: stringifyJsonField([goal, ...selectedSkillIds]),
      cannotDo: stringifyJsonField(
        humanGates.length > 0 ? humanGates.map((g) => `未经审批: ${g}`) : ["越权操作"]
      ),
      statsJson: stringifyJsonField({}),
      lastActive: new Date().toISOString(),
      industryId,
    },
  })

  // P1-1 修复（AGENTS.md §3.1/§3.2/§3.4）：创建真实的 WorkflowRun/ExecutionEvent/ActionReceipt
  // fail-closed: WorkflowRun 创建失败 → TaskEnvelope 标 failed，不创建 agent
  const wfTemplate = harnessBundle.workflowTemplates[0]
  const workflowId = wfTemplate.templateId
  try {
    await prisma.workflow.create({
      data: {
        id: workflowId,
        workspaceId,
        name: wfTemplate.name,
        description: wfTemplate.description,
        status: "active",
        nodes: JSON.stringify(wfTemplate.nodes),
        edges: JSON.stringify(wfTemplate.edges),
        industryId,
        templateId: workflowId,
      },
    })

    await prisma.workflowRun.create({
      data: {
        runId,
        workspaceId,
        workflowId,
        status: "pending",
        mode: "sequential",
        triggeredBy: actor,
        triggerType: "manual",
        inputContext: { goal, skills: selectedSkillIds, humanGates, taskId },
        envelopeSnapshot: JSON.parse(JSON.stringify(taskEnvelope)),
        agentId,
      },
    })
  } catch (workflowErr) {
    // P1-1 fail-closed: WorkflowRun 创建失败 → 删除已创建的 agent，终止流程
    logger.error("agent-wizard-service: WorkflowRun 创建失败，fail-closed", {
      agentId,
      workflowRunId: runId,
      workspaceId,
      error: workflowErr instanceof Error ? workflowErr.message : "未知错误",
    })
    // 尝试清理已创建的 agent
    try {
      await prisma.agent.delete({ where: { id: agentId } })
    } catch {
      // agent 可能尚未创建，忽略
    }
    await writeAuditLog({
      actor,
      action: "agent.wizard.workflow_run_create_failed",
      targetType: "agent",
      targetId: agentId,
      detail: `Wizard 创建 WorkflowRun 失败，agent 未激活: ${workflowErr instanceof Error ? workflowErr.message : "未知错误"}`,
      riskLevel: "high",
      workspaceId,
      workflowRunId: runId,
      traceId: trace.traceId,
    })
    throw new AgentWizardServiceError(
      500,
      `WorkflowRun 创建失败: ${workflowErr instanceof Error ? workflowErr.message : "未知错误"}`,
      new Response(
        JSON.stringify({ success: false, error: { message: "WorkflowRun creation failed", code: "WORKFLOW_RUN_CREATE_FAILED" } }),
        { status: 500 }
      )
    )
  }

  // ExecutionEvent + ActionReceipt 创建（fail-closed: 失败标记 run failed）
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-wizard-${taskId}-${Date.now()}`,
        taskId,
        workflowRunId: runId,
        runtimeId: "hermes-kernel",
        eventType: "run.started",
        status: "started",
        timestamp: new Date(),
        payload: { actionType: parsedEnvelope.actionType, agentId, source: "wizard-create" },
        version: "1.0.0",
        workspaceId,
      },
    })

    // P0-19 修复：改用 storeReceipt 以自动生成 receiptHash
    await storeReceipt({
      receiptId: `rcpt-wizard-${taskId}-${Date.now()}`,
      taskId,
      workflowRunId: runId,
      connectorId: "hermes.kernel",
      idempotencyKey: taskEnvelope.idempotencyKey,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: { agentId, status: "draft", message: "智能体创建完成，待激活" },
      retryable: false,
      compensationStrategy: "delete_agent_on_rollback",
      version: "1.0.0",
      workspaceId,
      traceId: trace.traceId,
    })
  } catch (execErr) {
    logger.error("agent-wizard-service: ExecutionEvent/ActionReceipt 创建失败", {
      agentId,
      workflowRunId: runId,
      workspaceId,
      error: execErr instanceof Error ? execErr.message : "未知错误",
    })
    // 标记 WorkflowRun 为 failed
    try {
      await prisma.workflowRun.update({
        where: { runId },
        data: { status: "failed", errorMessage: `ExecutionEvent/ActionReceipt creation failed: ${execErr instanceof Error ? execErr.message : "未知错误"}` },
      })
    } catch {
      // ignore
    }
    await writeAuditLog({
      actor,
      action: "agent.wizard.execution_event_create_failed",
      targetType: "agent",
      targetId: agentId,
      detail: `Wizard 创建 ExecutionEvent/ActionReceipt 失败: ${execErr instanceof Error ? execErr.message : "未知错误"}`,
      riskLevel: "high",
      workspaceId,
      workflowRunId: runId,
      traceId: trace.traceId,
    })
    throw new AgentWizardServiceError(
      500,
      `ExecutionEvent/ActionReceipt 创建失败: ${execErr instanceof Error ? execErr.message : "未知错误"}`,
      new Response(
        JSON.stringify({ success: false, error: { message: "ExecutionEvent creation failed", code: "EXECUTION_EVENT_CREATE_FAILED" } }),
        { status: 500 }
      )
    )
  }

  const snapshot = await captureSnapshot({
    workspaceId,
    agentId,
    snapshotType: "manual",
    createdBy: actor,
    policySnapshotVersion: activePolicyVersion,
  })

  await writeAuditLog({
    actor,
    action: AuditAction.HARNESS_SNAPSHOT_CREATED,
    targetType: "harness",
    targetId: snapshot.snapshotId,
    detail: `Wizard 创建智能体时生成 Harness 快照`,
    riskLevel: taskEnvelope.riskLevel === "critical" ? "high" : (taskEnvelope.riskLevel as AuditRiskLevel),
    workspaceId,
    workflowRunId: taskEnvelope.workflowRunId,
    traceId: trace.traceId,
  })

  await prisma.agent.update({
    where: { id: agentId },
    data: { harnessVersion: snapshot.snapshotId },
  })

  let canaryStatus: "started" | "pending_approval" = gateResult.ok ? "started" : "pending_approval"

  if (gateResult.ok) {
    try {
      await startCanary({
        proposalId: `wizard-${agentId}`,
        workspaceId,
        agentId,
        snapshotId: snapshot.snapshotId,
        startedBy: actor,
      })
      await writeAuditLog({
        actor,
        action: AuditAction.CANARY_STARTED,
        targetType: "canary",
        targetId: snapshot.snapshotId,
        detail: `智能体 ${agentId} 创建后自动进入 Canary 观察期`,
        riskLevel: "medium",
        workspaceId,
        workflowRunId: taskEnvelope.workflowRunId,
        traceId: trace.traceId,
      })
    } catch (canaryErr) {
      logger.error("agent-wizard-service: Canary 启动失败", {
        agentId,
        workspaceId,
        error: canaryErr instanceof Error ? canaryErr.message : "未知错误",
      })
      canaryStatus = "pending_approval"
    }
  }

  await writeAuditLog({
    actor,
    action: AuditAction.AGENT_CREATED,
    targetType: "agent",
    targetId: agentId,
    detail: `智能体已创建（draft）: ${goal.slice(0, 50)}`,
    riskLevel: taskEnvelope.riskLevel === "critical" ? "high" : (taskEnvelope.riskLevel as AuditRiskLevel),
    workspaceId,
    workflowRunId: taskEnvelope.workflowRunId,
    traceId: trace.traceId,
  })

  // P1-1 补齐：生成 ExecutionSummary（Wizard 创建含外部动作，必须有 Summary）
  let wizardSummaryId: string | null = null
  try {
    wizardSummaryId = `sum-wizard-${taskId}-${Date.now()}`
    const wizardEventCount = await prisma.executionEvent.count({
      where: { workspaceId, workflowRunId: runId },
    })
    const wizardReceiptHashes = await prisma.actionReceipt.findMany({
      where: { workspaceId, workflowRunId: runId },
      select: { receiptHash: true },
    }).then((receipts: Array<{ receiptHash: string | null }>) =>
      receipts.map((r: { receiptHash: string | null }) => r.receiptHash).filter(Boolean) as string[]
    )

    await prisma.executionSummary.create({
      data: {
        summaryId: wizardSummaryId,
        taskId,
        workflowRunId: runId,
        workspaceId,
        finalStatus: "completed",
        startedAt: new Date(),
        completedAt: new Date(),
        eventCount: wizardEventCount,
        receiptHashes: JSON.stringify(wizardReceiptHashes),
        version: "1.0.0",
      },
    })
  } catch (summaryErr) {
    logger.error("agent-wizard-service: ExecutionSummary 创建失败", {
      agentId,
      workflowRunId: runId,
      workspaceId,
      error: summaryErr instanceof Error ? summaryErr.message : "未知错误",
    })
    wizardSummaryId = null
  }

  return {
    agentId,
    harnessId: snapshot.snapshotId,
    taskId,
    workflowRunId: runId,
    automationLevel: taskEnvelope.automationLevel,
    riskLevel: taskEnvelope.riskLevel,
    harnessStatus: "draft",
    approvalRequired: !gateResult.ok,
    approvalCheckpointId: checkpointId ?? null,
    canaryStatus,
    auditTraceId: trace.traceId,
    executionSummary: wizardSummaryId ? { summaryId: wizardSummaryId } : null,
  }
}

interface BuildHarnessBundleInput {
  agentId: string
  workspaceId: string
  industryId: string
  goal: string
  selectedSkillIds: string[]
  humanGates: string[]
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  policySnapshotVersion: string
}

function buildHarnessBundle(input: BuildHarnessBundleInput) {
  const {
    agentId,
    workspaceId,
    industryId,
    goal,
    selectedSkillIds,
    humanGates,
    automationLevel,
    riskLevel,
    policySnapshotVersion,
  } = input

  const now = new Date().toISOString()
  const workflowTemplateId = `wf-${crypto.randomUUID()}`

  const nodes: Record<string, unknown>[] = [
    { id: "start", kind: "noop", config: { label: "开始", agentId, industryId } },
  ]
  const edges: Record<string, unknown>[] = []
  let prevNodeId = "start"

  selectedSkillIds.forEach((skillId, idx) => {
    const nodeId = `skill-${idx}`
    nodes.push({
      id: nodeId,
      kind: "skill",
      config: { skillId, capabilityId: skillId, agentId, industryId },
    })
    edges.push({ id: `e-${prevNodeId}-${nodeId}`, source: prevNodeId, target: nodeId })
    prevNodeId = nodeId
  })

  humanGates.forEach((gate, idx) => {
    const nodeId = `human-${idx}`
    nodes.push({
      id: nodeId,
      kind: "human-approval",
      config: { label: gate, description: gate, agentId, industryId },
    })
    edges.push({ id: `e-${prevNodeId}-${nodeId}`, source: prevNodeId, target: nodeId })
    prevNodeId = nodeId
  })

  nodes.push({ id: "end", kind: "noop", config: { label: "结束", agentId, industryId } })
  edges.push({ id: `e-${prevNodeId}-end`, source: prevNodeId, target: "end" })

  return {
    bundleId: `hb-${agentId}`,
    workspaceId,
    version: "1.0.0",
    agentPolicy: {
      policyId: `ap-${agentId}`,
      agentId,
      canDo: [goal, ...selectedSkillIds],
      cannotDo: humanGates.length > 0 ? humanGates.map((g) => `未经审批: ${g}`) : ["越权操作"],
      automationLevel,
      bindSkills: selectedSkillIds,
      bindConnectors: [],
      memoryPermission: "read-write",
      version: "1.0.0",
    },
    workflowTemplates: [
      {
        templateId: workflowTemplateId,
        name: `${goal.slice(0, 20)} 工作流`,
        description: goal,
        nodes,
        edges,
        version: "1.0.0",
      },
    ],
    skillBindings: selectedSkillIds.map((skillId) => ({
      bindingId: `sb-${agentId}-${skillId}`,
      skillId,
      targetType: "agent",
      targetId: agentId,
      version: "1.0.0",
    })),
    connectorPolicies: [],
    memoryPolicy: {
      policyId: `mp-${agentId}`,
      shortTermTtl: 3600,
      midTermTtl: 86400,
      longTermRetention: "forever",
      retrievalStrategy: "hybrid",
      version: "1.0.0",
    },
    evalRuleSet: {
      ruleSetId: `ers-${agentId}`,
      failureRateThreshold: 0.15,
      evaluationWindowHours: 72,
      minSampleSize: 5,
      connectorSuccessRateFloor: 0.85,
      version: "1.0.0",
    },
    contextPolicy: {
      policyId: `ctx-${agentId}`,
      maxTokens: 200000,
      compressionThreshold: 150000,
      compressionStrategy: "hybrid",
      recentMessageCount: 20,
      version: "1.0.0",
      systemPrompt: buildWizardSystemPrompt(industryId, goal, selectedSkillIds, humanGates),
    },
    createdAt: now,
    updatedAt: now,
    policySnapshotVersion,
    riskLevel,
  }
}

function buildWizardSystemPrompt(
  industryId: string,
  goal: string,
  selectedSkillIds: string[],
  humanGates: string[]
): string {
  return `你是 HermesClaw 的 AI 数字员工，服务于「${industryId}」行业。
核心任务：${goal}
可自动执行动作：${selectedSkillIds.join("、") || "无"}
必须人工审批的决策：${humanGates.join("、") || "无"}
请严格遵守自动化等级与人工审批边界；遇到不确定或超出授权范围的情况，必须请求人类确认，禁止擅自执行高危动作。`
}
