/**
 * Delivery Plan Service — Hermes 控制面的交付计划生成/裁定/修订/审批联动/派发
 *
 * Phase 2 阶段 2 职责：
 * 1. 为 deliverable 请求生成版本化 DeliveryPlan（含 goal/scope/steps/acceptanceCriteria/risks/automationLevel/rollbackPlan）
 * 2. Hermes 唯一裁定计划；OpenClaw 不得自行决定执行
 * 3. L1/L2 按策略自动开始（status=dispatched）
 * 4. L3 在外部副作用前创建 ApprovalCheckpoint 阻断执行（status=proposed）；L4 硬拒绝
 * 5. 审批通过后恢复同一个 workflowRunId（resumeWorkflowRun），不得创建脱离原任务的新 run
 * 6. 计划修订产生版本差异（parentPlanId 链）+ AuditLog
 *
 * 遵守 AGENTS.md §3 / §4.7 / §6 与 CLAUDE.md §4.1、§8.1。
 */
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { resumeWorkflowRun } from "@/lib/server/workflow/runtime-engine"
import { ApprovalTriggerReason, AuditAction } from "@orrix/agent-os/event-contracts"
import type { AutomationLevel, RiskLevel } from "@orrix/agent-os/event-contracts"

// ============================================================
// 类型契约
// ============================================================

/** 计划 payload 结构（持久化为 JSON） */
export interface DeliveryPlanPayload {
  goal: string
  scope: string
  steps: Array<{
    id: string
    label: string
    actionType: string
    /** 是否产生外部副作用（用于判定是否需审批阻断） */
    hasExternalSideEffect: boolean
  }>
  acceptanceCriteria: string[]
  risks: Array<{ description: string; severity: "low" | "medium" | "high" }>
  automationLevel: AutomationLevel
  rollbackPlan: string
}

/** 计划状态机 */
export type DeliveryPlanStatus =
  | "draft"
  | "proposed"
  | "approved"
  | "rejected"
  | "superseded"
  | "dispatched"
  | "cancelled"

/** 创建计划输入 */
export interface CreateDeliveryPlanInput {
  workspaceId: string
  taskId: string
  workflowRunId?: string | null
  inputText: string
  goal: string
  scope: string
  steps: DeliveryPlanPayload["steps"]
  acceptanceCriteria: string[]
  risks: DeliveryPlanPayload["risks"]
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  rollbackPlan: string
  policySnapshotVersion: string
  traceId?: string
  /** L3 二次确认标志（由前端 dispatch 路由透传） */
  confirmed?: boolean
}

/** 修订计划输入 */
export interface ReviseDeliveryPlanInput {
  planId: string
  workspaceId: string
  revisedBy: string
  changes: Partial<Pick<DeliveryPlanPayload, "goal" | "scope" | "steps" | "acceptanceCriteria" | "risks" | "rollbackPlan">>
  traceId?: string
}

/** 创建计划结果 */
export interface CreateDeliveryPlanResult {
  planId: string
  version: number
  status: DeliveryPlanStatus
  approvalCheckpointId: string | null
  workflowRunId: string | null
  /** 是否需要审批（L3/L4=true） */
  requiresApproval: boolean
  /** 审批门禁是否阻断派发（L3 proposed / L4 拒绝） */
  blocked: boolean
  /** L4 硬拒绝时的错误信息 */
  blockReason?: string
  auditTraceId: string | null
}

/** 修订计划结果 */
export interface ReviseDeliveryPlanResult {
  planId: string
  version: number
  parentPlanId: string
  status: DeliveryPlanStatus
  diff: string[]
  auditTraceId: string | null
}

// ============================================================
// 核心函数
// ============================================================

/**
 * 生成交付计划（Hermes 唯一裁定入口）。
 *
 * 流程：
 * 1. 构造 payload
 * 2. checkAutomationGate 门禁判定
 *    - L1/L2 放行 → status=dispatched，可直接派发执行
 *    - L3 未 confirm → 创建 ApprovalCheckpoint 阻断，status=proposed
 *    - L4 → 硬拒绝，status=cancelled，不派发
 * 3. 写 delivery.plan.created 审计
 * 4. 持久化 DeliveryPlan 记录
 *
 * 注意：本函数不直接派发 WorkflowRun 执行；dispatchTaskFromChat 会在计划 approved 后
 *       通过 resumeWorkflowRun 恢复同一 runId。L1/L2 场景下 dispatchTaskFromChat
 *       会在计划创建后继续走原有派发链路。
 */
export async function createDeliveryPlan(
  input: CreateDeliveryPlanInput,
): Promise<CreateDeliveryPlanResult> {
  const actor = await actorFromSession()
  const traceId = input.traceId || null

  // 1. 构造 payload
  const payload: DeliveryPlanPayload = {
    goal: input.goal,
    scope: input.scope,
    steps: input.steps,
    acceptanceCriteria: input.acceptanceCriteria,
    risks: input.risks,
    automationLevel: input.automationLevel,
    rollbackPlan: input.rollbackPlan,
  }

  // 2. 审批门禁判定（L1/L2 放行，L3 需 confirm，L4 硬拒绝）
  const gate = await checkAutomationGate(
    {
      automationLevel: input.automationLevel,
      riskLevel: input.riskLevel,
      confirmed: input.confirmed ?? false,
      actionName: "交付计划生成",
    },
    undefined,
  )

  let status: DeliveryPlanStatus
  let approvalCheckpointId: string | null = null
  let blocked = false
  let blockReason: string | undefined

  if (!gate.ok) {
    // L4 硬拒绝或 L3 未 confirm
    if (input.automationLevel === "L4") {
      // L4：计划取消，不得派发
      status = "cancelled"
      blocked = true
      blockReason = "L4 动作禁止系统自动审批，须在源业务系统人工发起"
    } else {
      // L3 未 confirm：创建 ApprovalCheckpoint 阻断执行
      status = "proposed"
      blocked = true
      blockReason = "L3 高风险操作需二次确认，已创建审批检查点阻断执行"
      const checkpoint = await createApprovalCheckpoint({
        taskId: input.taskId,
        workflowRunId: input.workflowRunId ?? undefined,
        triggerReason: ApprovalTriggerReason.PLAN_DELIVERY_PROPOSED,
        riskLevel: input.riskLevel,
        automationLevel: input.automationLevel,
        actionSummary: `交付计划审批: ${input.goal.slice(0, 100)}`,
        inputSnapshot: payload as unknown as Record<string, unknown>,
        policySnapshotVersion: input.policySnapshotVersion,
        expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
        workspaceId: input.workspaceId,
      })
      approvalCheckpointId = checkpoint.checkpointId
    }
  } else {
    // L1/L2 放行（或 L3 已 confirm）
    status = "dispatched"
  }

  // 3. 持久化 DeliveryPlan
  const planId = `plan-${crypto.randomUUID()}`
  await prisma.deliveryPlan.create({
    data: {
      planId,
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      workflowRunId: input.workflowRunId || null,
      version: 1,
      parentPlanId: null,
      status,
      payload: JSON.parse(JSON.stringify(payload)),
      riskLevel: input.riskLevel,
      automationLevel: input.automationLevel,
      approvalCheckpointId,
      policySnapshotVersion: input.policySnapshotVersion,
      auditTraceId: traceId,
      createdBy: actor,
    },
  })

  // 4. 写 delivery.plan.created 审计
  await writeAuditLog({
    actor,
    action: AuditAction.DELIVERY_PLAN_CREATED,
    targetType: "task",
    targetId: input.taskId,
    detail: `交付计划生成: planId=${planId}, version=1, status=${status}, automationLevel=${input.automationLevel}, riskLevel=${input.riskLevel}${blockReason ? ` (${blockReason})` : ""}`,
    riskLevel: (input.riskLevel === "critical" ? "high" : input.riskLevel) as "low" | "medium" | "high",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId ?? undefined,
    traceId: input.traceId,
    contextSnapshot: {
      planId,
      version: 1,
      status,
      automationLevel: input.automationLevel,
      riskLevel: input.riskLevel,
      approvalCheckpointId,
      goal: input.goal.slice(0, 200),
      blocked,
      blockReason,
    },
  }).catch((err) => {
    logger.error("[delivery-plan] delivery.plan.created 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  return {
    planId,
    version: 1,
    status,
    approvalCheckpointId,
    workflowRunId: input.workflowRunId || null,
    requiresApproval: input.automationLevel === "L3" || input.automationLevel === "L4",
    blocked,
    blockReason,
    auditTraceId: traceId,
  }
}

/**
 * 修订交付计划（产生版本差异）。
 *
 * - 读取原计划，构造新 payload（合并 changes）
 * - 旧版本 status=superseded
 * - 新版本 version=旧+1，parentPlanId=旧 planId，status=draft
 * - 写 delivery.plan.revised 审计（含 diff 字段列表）
 */
export async function reviseDeliveryPlan(
  input: ReviseDeliveryPlanInput,
): Promise<ReviseDeliveryPlanResult> {
  const actor = input.revisedBy || (await actorFromSession())

  // 1. 读取原计划
  const oldPlan = await prisma.deliveryPlan.findUnique({
    where: { planId: input.planId },
  })
  if (!oldPlan) {
    throw new Error(`修订失败：计划 ${input.planId} 不存在`)
  }
  if (oldPlan.workspaceId !== input.workspaceId) {
    throw new Error(`修订失败：跨工作空间访问被拒绝`)
  }

  // 2. 合并 changes 构造新 payload
  const oldPayload = oldPlan.payload as unknown as DeliveryPlanPayload
  const newPayload: DeliveryPlanPayload = {
    ...oldPayload,
    ...input.changes,
    automationLevel: oldPayload.automationLevel, // automationLevel 不可通过 revise 修改
  }

  // 3. 计算 diff 字段
  const diff: string[] = []
  for (const key of ["goal", "scope", "steps", "acceptanceCriteria", "risks", "rollbackPlan"] as const) {
    if (JSON.stringify(oldPayload[key]) !== JSON.stringify(newPayload[key])) {
      diff.push(key)
    }
  }

  // 4. 旧版本 superseded
  await prisma.deliveryPlan.update({
    where: { planId: input.planId },
    data: { status: "superseded" },
  })

  // 5. 创建新版本
  const newPlanId = `plan-${crypto.randomUUID()}`
  const newVersion = oldPlan.version + 1
  await prisma.deliveryPlan.create({
    data: {
      planId: newPlanId,
      workspaceId: input.workspaceId,
      taskId: oldPlan.taskId,
      workflowRunId: oldPlan.workflowRunId,
      version: newVersion,
      parentPlanId: oldPlan.planId,
      status: "draft",
      payload: JSON.parse(JSON.stringify(newPayload)),
      riskLevel: oldPlan.riskLevel,
      automationLevel: oldPlan.automationLevel,
      approvalCheckpointId: null, // 新版本需重新审批
      policySnapshotVersion: oldPlan.policySnapshotVersion,
      auditTraceId: input.traceId || oldPlan.auditTraceId,
      createdBy: actor,
      revisedBy: actor,
    },
  })

  // 6. 写 delivery.plan.revised 审计
  await writeAuditLog({
    actor,
    action: AuditAction.DELIVERY_PLAN_REVISED,
    targetType: "task",
    targetId: oldPlan.taskId || oldPlan.planId,
    detail: `交付计划修订: ${oldPlan.planId} v${oldPlan.version} → ${newPlanId} v${newVersion}, diff=[${diff.join(",")}]`,
    riskLevel: "low",
    workspaceId: input.workspaceId,
    workflowRunId: oldPlan.workflowRunId ?? undefined,
    traceId: input.traceId,
    contextSnapshot: {
      oldPlanId: oldPlan.planId,
      newPlanId,
      oldVersion: oldPlan.version,
      newVersion,
      diff,
    },
  }).catch((err) => {
    logger.error("[delivery-plan] delivery.plan.revised 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  return {
    planId: newPlanId,
    version: newVersion,
    parentPlanId: oldPlan.planId,
    status: "draft",
    diff,
    auditTraceId: input.traceId || oldPlan.auditTraceId,
  }
}

/**
 * 审批通过后派发计划（恢复同一 workflowRunId）。
 *
 * 由 ApprovalCheckpoint approved 回调或显式调用触发：
 * 1. 更新 DeliveryPlan status=dispatched
 * 2. resumeWorkflowRun(workflowRunId, approved=true) 恢复执行
 * 3. 写 delivery.plan.dispatched 审计
 *
 * 关键：恢复同一个 workflowRunId，不得创建脱离原任务的新 run。
 */
export async function dispatchApprovedPlan(params: {
  planId: string
  workspaceId: string
  resumedBy: string
  traceId?: string
}): Promise<{ planId: string; workflowRunId: string | null; status: DeliveryPlanStatus }> {
  const { planId, workspaceId, resumedBy, traceId } = params

  const plan = await prisma.deliveryPlan.findUnique({ where: { planId } })
  if (!plan) {
    throw new Error(`派发失败：计划 ${planId} 不存在`)
  }
  if (plan.workspaceId !== workspaceId) {
    throw new Error(`派发失败：跨工作空间访问被拒绝`)
  }
  if (plan.status !== "proposed" && plan.status !== "approved") {
    throw new Error(`派发失败：计划状态为 ${plan.status}，仅 proposed/approved 可派发`)
  }

  // 1. 更新计划状态为 dispatched
  await prisma.deliveryPlan.update({
    where: { planId },
    data: { status: "dispatched" },
  })

  // 2. 恢复同一 workflowRunId（若存在）
  if (plan.workflowRunId) {
    try {
      await resumeWorkflowRun(plan.workflowRunId, workspaceId, true, resumedBy)
    } catch (err) {
      logger.error("[delivery-plan] resumeWorkflowRun 恢复失败", {
        planId,
        workflowRunId: plan.workflowRunId,
        error: err instanceof Error ? err.message : String(err),
      })
      // 恢复失败仍标记 dispatched，由 ExecutionSummary 兜底记录失败
    }
  }

  // 3. 写 delivery.plan.dispatched 审计
  await writeAuditLog({
    actor: resumedBy,
    action: AuditAction.DELIVERY_PLAN_DISPATCHED,
    targetType: "task",
    targetId: plan.taskId || plan.planId,
    detail: `交付计划派发: planId=${planId}, workflowRunId=${plan.workflowRunId || "null"}, 恢复同一 runId`,
    riskLevel: (plan.riskLevel === "critical" ? "high" : (plan.riskLevel as "low" | "medium" | "high")),
    workspaceId,
    workflowRunId: plan.workflowRunId ?? undefined,
    traceId,
    contextSnapshot: {
      planId,
      workflowRunId: plan.workflowRunId,
      approvalCheckpointId: plan.approvalCheckpointId,
      resumedBy,
    },
  }).catch((err) => {
    logger.error("[delivery-plan] delivery.plan.dispatched 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  return {
    planId,
    workflowRunId: plan.workflowRunId,
    status: "dispatched",
  }
}

/**
 * 审批拒绝后取消计划。
 *
 * 由 ApprovalCheckpoint rejected 回调触发：
 * 1. 更新 DeliveryPlan status=rejected
 * 2. resumeWorkflowRun(workflowRunId, approved=false) 取消 WorkflowRun
 * 3. 写审计（复用 approval.rejected，此处不重复写）
 */
export async function rejectPlan(params: {
  planId: string
  workspaceId: string
  rejectedBy: string
  traceId?: string
}): Promise<{ planId: string; status: DeliveryPlanStatus }> {
  const { planId, workspaceId, rejectedBy, traceId } = params

  const plan = await prisma.deliveryPlan.findUnique({ where: { planId } })
  if (!plan) {
    throw new Error(`拒绝失败：计划 ${planId} 不存在`)
  }
  if (plan.workspaceId !== workspaceId) {
    throw new Error(`拒绝失败：跨工作空间访问被拒绝`)
  }

  // 1. 更新计划状态为 rejected
  await prisma.deliveryPlan.update({
    where: { planId },
    data: { status: "rejected" },
  })

  // 2. 取消同一 workflowRunId（若存在）
  if (plan.workflowRunId) {
    try {
      await resumeWorkflowRun(plan.workflowRunId, workspaceId, false, rejectedBy)
    } catch (err) {
      logger.error("[delivery-plan] resumeWorkflowRun 取消失败", {
        planId,
        workflowRunId: plan.workflowRunId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // 3. 写审计（approval.rejected 由 approval.ts 已写，此处补 delivery 维度）
  await writeAuditLog({
    actor: rejectedBy,
    action: AuditAction.DELIVERY_PLAN_DISPATCHED,
    targetType: "task",
    targetId: plan.taskId || plan.planId,
    detail: `交付计划被拒绝: planId=${planId}, workflowRunId=${plan.workflowRunId || "null"} 已取消`,
    riskLevel: "low",
    workspaceId,
    workflowRunId: plan.workflowRunId ?? undefined,
    traceId,
    contextSnapshot: {
      planId,
      workflowRunId: plan.workflowRunId,
      rejectedBy,
    },
  }).catch((err) => {
    logger.error("[delivery-plan] 计划拒绝审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  return { planId, status: "rejected" }
}

/**
 * 按 workflowRunId 查询关联的交付计划（供 workflow status API 展示）。
 */
export async function getDeliveryPlanByWorkflowRun(
  workflowRunId: string,
  workspaceId: string,
): Promise<{
  planId: string
  version: number
  status: DeliveryPlanStatus
  payload: DeliveryPlanPayload
  riskLevel: string
  automationLevel: string
  approvalCheckpointId: string | null
  auditTraceId: string | null
} | null> {
  const plan = await prisma.deliveryPlan.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { version: "desc" },
  })
  if (!plan) return null
  return {
    planId: plan.planId,
    version: plan.version,
    status: plan.status as DeliveryPlanStatus,
    payload: plan.payload as unknown as DeliveryPlanPayload,
    riskLevel: plan.riskLevel,
    automationLevel: plan.automationLevel,
    approvalCheckpointId: plan.approvalCheckpointId,
    auditTraceId: plan.auditTraceId,
  }
}
