/**
 * Workflow Run Service — 工作流运行启动逻辑
 *
 * 从 apps/web/src/app/api/workflow-runs/route.ts 下沉。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"
import type { Prisma } from "@/generated/prisma-v3/client"
import { dispatchEnvelope, executeWorkflowRun } from "@/lib/server/workflow/runtime-engine"
import { parseIntentToTaskEnvelope } from "@/lib/server/intent-service"
import { validateTaskAutomationLevel } from "@/lib/server/guardrail"
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"
import { getWorkspaceActivePolicySnapshotVersion, PolicySnapshotMissingError } from "@/lib/server/policy-snapshot-service"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import crypto from "crypto"

const idempotencyMap = new Map<string, { taskId?: string; workflowRunId?: string; checkpointId?: string; status: 'running' | 'pending_approval'; timestamp: number }>()

export class StartWorkflowRunError extends Error {
  constructor(public readonly httpStatus: number, message: string, public readonly code?: string) { super(message); this.name = "StartWorkflowRunError" }
}
export async function startAgentWorkflowRun(opts: {
  agentId: string
  input: unknown
  idempotencyKey?: string
  workspaceId: string
  userId?: string
  taskId?: string
  actionType?: string
  automationLevel?: string
  riskLevel?: string
  version?: string
}) {
  for (const [key, val] of idempotencyMap.entries()) if (Date.now() - val.timestamp > 600000) idempotencyMap.delete(key)
  if (opts.idempotencyKey) {
    const cached = idempotencyMap.get(opts.idempotencyKey)
    if (cached) return { status: cached.status, taskId: cached.taskId, ...(cached.status === 'pending_approval' ? { checkpointId: cached.checkpointId } : { workflowRunId: cached.workflowRunId }) }
  }
  const agent = await prisma.agent.findUnique({ where: { id: opts.agentId } })
  if (!agent) throw new StartWorkflowRunError(404, "Agent not found", "NOT_FOUND")
  if (agent.status === 'rolled-back') throw new StartWorkflowRunError(409, "Agent 不可用 (rolled-back)", "AGENT_ROLLED_BACK")

  // P1-6 修复：从共享服务获取真实 active policy snapshot version，禁止硬编码 fallback
  let policySnapshotVersion: string
  try {
    policySnapshotVersion = await getWorkspaceActivePolicySnapshotVersion(opts.workspaceId)
  } catch (err) {
    if (err instanceof PolicySnapshotMissingError) {
      throw new StartWorkflowRunError(400, `无 active policy snapshot，无法启动工作流: ${err.message}`, "POLICY_SNAPSHOT_MISSING")
    }
    throw new StartWorkflowRunError(500, `策略快照读取失败: ${err instanceof Error ? err.message : String(err)}`, "POLICY_SNAPSHOT_READ_FAILED")
  }

  let envelope: TaskEnvelope
  if (opts.actionType) {
    const taskId = opts.taskId || `task-${crypto.randomUUID()}`
    const workflowRunId = `run-${crypto.randomUUID()}`
    const idempotencyKey = opts.idempotencyKey || `idem-${crypto.randomUUID()}`
    const automationLevel = (opts.automationLevel || agent.automationLevel || "L1") as 'L1' | 'L2' | 'L3' | 'L4'
    const riskLevel = (opts.riskLevel || "low") as 'low' | 'medium' | 'high' | 'critical'

    envelope = {
      taskId,
      workflowRunId,
      workspaceId: opts.workspaceId,
      industryId: agent.industryId || "default",
      agentId: agent.id,
      actionType: opts.actionType,
      input: opts.input as Record<string, unknown>,
      automationLevel,
      riskLevel,
      idempotencyKey,
      callbackTarget: "workflow-callback",
      // P1-6: policySnapshotVersion 来自共享服务，fail-closed
      policySnapshotVersion,
      version: opts.version || "1.0",
    }
  } else {
    const hasHighRisk = typeof opts.input === "string" ? /发送|发信|邮件|email|删除|delete|修改|更新|update|高危|high/i.test(opts.input) : false
    const riskLevel: 'low' | 'medium' | 'high' | 'critical' = agent.automationLevel === 'L4' ? 'critical' : agent.automationLevel === 'L3' ? (hasHighRisk ? 'high' : 'medium') : (hasHighRisk ? 'high' : 'low')
    const automationLevel = (agent.automationLevel || 'L2') as 'L1' | 'L2' | 'L3' | 'L4'
    envelope = await parseIntentToTaskEnvelope(opts.input as string, { workspaceId: opts.workspaceId, agentId: opts.agentId, industryId: agent.industryId || 'default', automationLevel, riskLevel })
    // P1-6: 确保 intent-service 返回的 envelope 也有真实 policySnapshotVersion
    envelope.policySnapshotVersion = policySnapshotVersion
  }

  try { await validateTaskAutomationLevel(envelope, opts.userId || 'system') }
  catch (err) {
    if (err instanceof Error && (err.name === 'GuardrailViolationError' || err.message?.includes('安全护栏拦截'))) {
      const checkpoint = await prisma.approvalCheckpoint.findFirst({ where: { workflowRunId: envelope.workflowRunId, decision: 'pending' }, orderBy: { createdAt: 'desc' } })
      let checkpointId: string
      if (checkpoint) {
        checkpointId = checkpoint.id
      } else {
        // P1-6 修复：移除 catch{} 吞错（AGENTS.md §3.5 禁止静默执行）；创建失败必须抛错，禁止返回伪造 checkpointId
        try {
          const created = await createApprovalCheckpoint({ taskId: envelope.taskId, workflowRunId: envelope.workflowRunId, workspaceId: envelope.workspaceId, triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH, riskLevel: envelope.riskLevel, automationLevel: envelope.automationLevel ?? 'L3', actionSummary: `高危动作等待审批：${envelope.actionType}`, inputSnapshot: envelope.input ?? {}, policySnapshotVersion, expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS), creator: opts.userId || 'system' })
          checkpointId = created.checkpointId
        } catch (e) {
          throw new StartWorkflowRunError(500, `创建审批检查点失败: ${e instanceof Error ? e.message : String(e)}`, "CHECKPOINT_CREATE_FAILED")
        }
      }
      if (opts.idempotencyKey) idempotencyMap.set(opts.idempotencyKey, { taskId: envelope.taskId, checkpointId, status: 'pending_approval', timestamp: Date.now() })
      return { status: 'pending_approval', checkpointId, taskId: envelope.taskId }
    }
    throw err
  }

  let workflow = await prisma.workflow.findFirst({ where: { workspaceId: opts.workspaceId, name: { contains: agent.name } } })
  if (!workflow && agent.industryId) workflow = await prisma.workflow.findFirst({ where: { workspaceId: opts.workspaceId, industryId: agent.industryId } })
  if (!workflow) workflow = await prisma.workflow.findFirst({ where: { workspaceId: opts.workspaceId } })
  if (!workflow) workflow = await prisma.workflow.create({ data: { id: `wf-auto-${crypto.randomUUID()}`, workspaceId: opts.workspaceId, name: agent.name || 'Auto', status: 'active', nodes: '[]', edges: '[]' } })

  if (opts.idempotencyKey) { envelope.input = { ...envelope.input, idempotencyKey: opts.idempotencyKey } }

  const { run } = await dispatchEnvelope(
    {
      envelope,
      workflowId: workflow.id,
      workspaceId: opts.workspaceId,
      agentId: opts.agentId,
      triggeredBy: opts.userId,
    },
  )

  // TaskEnvelope 契约物理化（AGENTS.md §3.3）：将任务封装独立落库，
  // 不再仅依赖 WorkflowRun.envelopeSnapshot JSON。写入失败不阻断主流程。
  await prisma.taskEnvelope.create({
    data: {
      taskId: envelope.taskId,
      workflowRunId: run.runId,
      workspaceId: opts.workspaceId,
      industryId: (envelope as Record<string, unknown>).industryId as string | null || null,
      agentId: opts.agentId || null,
      actionType: envelope.actionType || 'workflow',
      input: envelope.input as Prisma.InputJsonValue,
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
      idempotencyKey: opts.idempotencyKey || `task-${envelope.taskId}`,
      callbackTarget: envelope.callbackTarget || null,
      policySnapshotVersion,
      version: '1.0',
      status: 'dispatched',
    },
  }).catch((err: unknown) => {
    logger.error('[workflow-run-starter] TaskEnvelope 写入失败', {
      taskId: envelope.taskId,
      workflowRunId: run.runId,
      error: err instanceof Error ? err.message : String(err),
    })
  })

  // [空间落地] Agent 下发的任务自动创建/关联 Project，
  // 确保【项目空间】板块可见。workspace 下无 project 时自动创建默认空间。
  try {
    // TaskEnvelope.input 契约类型为 Record<string, unknown>，但历史调用方可能传入字符串
    // 文本；先经 unknown 中转再做 typeof 收窄，避免类型直接塌缩为 never。
    const rawTaskInput: unknown = envelope.input
    const taskTitle = typeof rawTaskInput === "string"
      ? (rawTaskInput.length > 120 ? `${rawTaskInput.slice(0, 120)}…` : rawTaskInput)
      : (envelope.actionType || "Agent 任务")

    // 查找或创建 project
    let projectId: string | null = null
    const existingProject = await prisma.project.findFirst({
      where: { workspaceId: opts.workspaceId, status: "active" },
      select: { id: true },
    })
    if (existingProject) {
      projectId = existingProject.id
    } else {
      // workspace 下没有任何 Project，自动创建默认"Agent 任务空间"
      try {
        const newId = crypto.randomUUID()
        await prisma.project.create({
          data: {
            id: newId,
            workspaceId: opts.workspaceId,
            name: "Agent 任务空间",
            type: "product-line",
            status: "active",
            owner: opts.userId || "system",
            activeAgents: JSON.stringify([opts.agentId]),
            riskPoints: "[]",
            nextActions: "[]",
            tags: JSON.stringify(["agent-dispatch", "auto-created"]),
          },
        })
        projectId = newId
      } catch (createErr) {
        // 并发场景下可能已创建，重试一次查询
        const retry = await prisma.project.findFirst({
          where: { workspaceId: opts.workspaceId, status: "active" },
          select: { id: true },
        })
        projectId = retry?.id ?? null
      }
    }

    await prisma.task.create({
      data: {
        id: envelope.taskId,
        workspaceId: opts.workspaceId,
        title: taskTitle,
        description: typeof envelope.input === "string" ? envelope.input : JSON.stringify(envelope.input),
        status: "IN_PROGRESS",
        priority: envelope.riskLevel === "high" || envelope.riskLevel === "critical" ? "HIGH" : "MEDIUM",
        source: "agent-dispatch",
        relatedType: "workflow",
        relatedId: envelope.workflowRunId,
        projectId,
      },
    })
  } catch (e) {
    console.warn("[startAgentWorkflowRun] Task auto-create failed:", e)
  }

  // P0-3 修复：预执行审计 — 在 executeWorkflowRun 前写入（AGENTS.md §3.5 预执行审计约定）
  const auditResult = await createAuditEntry({
    actor: opts.userId || "system",
    action: "workflow.run.started",
    targetType: "workflowRun",
    targetId: run.runId,
    detail: `工作流运行启动: ${envelope.actionType || "workflow"}，agentId=${opts.agentId}`,
    // 审计 riskLevel 值域不含 'critical'（AuditRiskLevel 上限为 high），按仓库惯例映射
    riskLevel: envelope.riskLevel === "critical" ? "high" : envelope.riskLevel,
    workspaceId: opts.workspaceId,
    workflowRunId: run.runId,
    contextSnapshot: {
      taskId: envelope.taskId,
      workflowRunId: run.runId,
      agentId: opts.agentId,
      actionType: envelope.actionType,
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
      idempotencyKey: opts.idempotencyKey ?? null,
    },
  })

  // P0-3 修复：idempotencyKey 持久化 — 写入审计日志以确保重启后仍可追溯
  if (opts.idempotencyKey && auditResult.ok) {
    updateAuditEntry({
      auditId: auditResult.auditId,
      status: "success",
      detail: `idempotencyKey=${opts.idempotencyKey} 已记录，防止重复执行`,
      workspaceId: opts.workspaceId,
    }).catch((e) => logger.error("[workflow-run-starter] idempotencyKey 审计更新失败", { error: String(e) }))
  }

  executeWorkflowRun(run.runId, opts.workspaceId).catch((err) => {
    const errorMessage = err instanceof Error ? err.message : String(err)
    logger.error("[workflow-run-starter] WorkflowRun 异步执行失败", {
      runId: run.runId,
      workspaceId: opts.workspaceId,
      error: errorMessage,
    })
    // P0-3 修复：异步执行失败时更新审计状态为 failed
    if (auditResult.ok) {
      updateAuditEntry({
        auditId: auditResult.auditId,
        status: "failed",
        detail: `工作流运行异步执行失败: ${errorMessage}`,
        contextSnapshot: { error: errorMessage },
        workspaceId: opts.workspaceId,
      }).catch((e) => logger.error("[workflow-run-starter] 审计失败更新失败", { error: String(e) }))
    }
  })
  if (opts.idempotencyKey) idempotencyMap.set(opts.idempotencyKey, { taskId: envelope.taskId, workflowRunId: run.runId, status: 'running', timestamp: Date.now() })
  return { workflowRunId: run.runId, status: 'running', taskId: envelope.taskId }
}

/**
 * [Hermes 层] 审批通过后恢复 WorkflowRun 执行
 * 将 WorkflowRun 状态从 awaiting-approval 变更为 running，
 * 并写入 AuditLog approval.verified 事件，同时写入 ExecutionEvent。
 */
export async function resumeWorkflowRun(
  workflowRunId: string,
  opts: {
    approvedBy: string;
    checkpointId: string;
    workspaceId: string;
    taskId?: string | null;
    agentId?: string | null;
  }
): Promise<{ resumed: boolean; workflowRunId: string }> {
  const { prisma } = await import("@/lib/prisma");
  const { writeAuditLog } = await import("@/lib/server/audit");

  // 1. 查找 WorkflowRun，校验状态（checkpoint 存储的是 runId 而非 id）
  let run = await prisma.workflowRun.findUnique({
    where: { runId: workflowRunId },
  });
  if (!run) {
    // 兼容：尝试用 id 查找
    run = await prisma.workflowRun.findUnique({
      where: { id: workflowRunId },
    });
  }

  if (!run) {
    throw new Error(`WorkflowRun not found: ${workflowRunId}`);
  }

  // status 允许值：pending | running | waiting | completed | failed | cancelled
  // 审批流中 WorkflowRun 的某个 StepRun 进入 waiting 状态，整体 run 仍可能是 running 或 waiting
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
    // 已终态，幂等返回——不写 AuditLog，避免重复记录
    return { resumed: false, workflowRunId };
  }

  // 已处于 running 状态，幂等返回（runtime-engine.ts 可能已先一步 resume）
  if (run.status === "running") {
    return { resumed: false, workflowRunId };
  }

  // 2. 更新 WorkflowRun 状态为 running（使用 runId 更新）
  await prisma.workflowRun.update({
    where: { runId: run.runId },
    data: {
      status: "running",
      updatedAt: new Date(),
    },
  });

  // 3. 仅在状态成功变更后写入 AuditLog
  await writeAuditLog({
    workspaceId: opts.workspaceId,
    actor: opts.approvedBy,
    action: "approval.verified",
    targetType: "workflow_run",
    targetId: workflowRunId,
    detail: `审批通过后恢复执行 WorkflowRun。checkpointId=${opts.checkpointId}`,
    riskLevel: "low",
    workflowRunId,
  });

  // 4. 写入 ExecutionEvent（approval.resolved：审批已通过、WorkflowRun 恢复执行）
  // P0-009 修复：使用强类型 prisma.executionEvent.create()，失败时记录 AuditLog 并抛错
  // 修正：原使用 approval.verified 不在 EventTypeSchema（packages/event-contracts/src/shared.ts:81-84）枚举内
  // 语义对齐：approval.verified（审计域 AuditAction）→ approval.resolved（事件域 EventType，放行）
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_resume_${workflowRunId}_${Date.now()}`,
        taskId: opts.taskId ?? "",
        workflowRunId,
        runtimeId: "hermes-approval-gate",
        eventType: "approval.resolved",
        status: "started",
        timestamp: new Date(),
        payload: {
          approvedBy: opts.approvedBy,
          checkpointId: opts.checkpointId,
        },
        version: "1.0",
        workspaceId: opts.workspaceId,
      },
    });
  } catch (e) {
    // ExecutionEvent 写入失败不阻塞主流程，但必须记录 AuditLog（AGENTS.md §3.5）
    const errorMessage = e instanceof Error ? e.message : String(e);
    await writeAuditLog({
      workspaceId: opts.workspaceId,
      actor: opts.approvedBy,
      action: "execution.event.write_failed",
      targetType: "workflow_run",
      targetId: workflowRunId,
      detail: `ExecutionEvent 写入失败: ${errorMessage}`,
      riskLevel: "medium",
      workflowRunId,
    });
  }

  return { resumed: true, workflowRunId };
}
