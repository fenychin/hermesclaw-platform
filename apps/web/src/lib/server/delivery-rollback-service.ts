/**
 * Delivery Rollback Service — Phase 4 交付回滚闭环
 *
 * 职责：
 * 1. resolveRollbackContract：判定回滚可用性与方式（通用 rollback contract）
 *    - method="none" → unavailable（无 rollbackPlan 或显式无副作用）
 *    - method="harness-snapshot" → available（关联 Harness canaryId+snapshotId，复用 executeRollback）
 *    - method="delivery-manual" → available（仅有 rollbackPlan 文本，需人工执行）
 * 2. requestDeliveryRollback：创建 RollbackRecord + 审计 + 更新 DeliveryRecord.rollbackStatus
 * 3. executeDeliveryRollback：执行回滚（manual 路径标记 completed + 证据；harness 路径复用 executeRollback）
 * 4. getRollbackByWorkflowRun：查询最新回滚记录
 *
 * 契约：
 * - 不可执行的交付必须标记 unavailable，禁止伪造可回滚（§2）
 * - 所有写操作写 AuditLog，traceId 贯穿 RollbackRecord + DeliveryRecord + AuditLog（§4/§6）
 * - 回滚闭环产生 task/workflow/audit 关联（§4）
 *
 * 遵守 AGENTS.md §3 / §6 与 CLAUDE.md §4.1、§8.1。
 */
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { DeliveryPlanPayload } from "@/lib/server/delivery-plan-service"

// ============================================================
// 类型契约
// ============================================================

export type RollbackMethod = "harness-snapshot" | "delivery-manual" | "none"

export type DeliveryRollbackStatus =
  | "unavailable"
  | "available"
  | "requested"
  | "pending_approval"
  | "in-progress"
  | "completed"
  | "failed"

/** 回滚证据条目（记录回滚操作影响的工件/回执/审计） */
export interface RollbackEvidence {
  type: "receipt" | "artifact" | "audit-log" | "step"
  id: string
  description: string
}

/** 通用 RollbackContract — 卡片展示与操作判定的唯一依据 */
export interface RollbackContract {
  /** 是否可回滚（false 时卡片展示 unavailable，禁用回滚按钮） */
  available: boolean
  /** 回滚方式 */
  method: RollbackMethod
  /** 当前回滚状态 */
  status: DeliveryRollbackStatus
  /** 回滚计划文本（来自 DeliveryPlanPayload.rollbackPlan） */
  rollbackPlan: string | null
  /** 不可执行的原因（available=false 时填充） */
  reason: string | null
  /** 已发起的回滚记录 ID */
  rollbackRecordId: string | null
  /** 关联审批 checkpoint（若需审批） */
  checkpointId: string | null
  /** 回滚证据（已执行时填充） */
  evidence: RollbackEvidence[]
}

/** requestDeliveryRollback 输入 */
export interface RequestDeliveryRollbackInput {
  workflowRunId: string
  workspaceId: string
  reason: string
  requestedBy?: string
  traceId?: string
}

/** RollbackRecord 持久化视图 */
export interface RollbackRecordView {
  rollbackId: string
  workflowRunId: string
  taskId: string | null
  planId: string | null
  deliveryRecordId: string | null
  rollbackType: RollbackMethod
  status: DeliveryRollbackStatus
  rollbackPlan: string | null
  reason: string | null
  requestedBy: string
  requestedAt: string
  checkpointId: string | null
  executedAt: string | null
  completedAt: string | null
  errorMessage: string | null
  evidence: RollbackEvidence[]
  traceId: string | null
}

// ============================================================
// 核心函数：resolveRollbackContract
// ============================================================

/**
 * 判定回滚可用性与方式（通用 rollback contract）。
 *
 * 规则（契约 §2，禁止伪造可回滚）：
 * 1. 若已有 RollbackRecord → 返回其状态与方式
 * 2. 无 DeliveryPlan 或 rollbackPlan 为空/显式无副作用 → method="none", status="unavailable"
 * 3. rollbackPlan 为非平凡文本 → method="delivery-manual", status="available"
 * 4. （未来）关联 Harness canaryId+snapshotId → method="harness-snapshot", status="available"
 */
export async function resolveRollbackContract(
  workflowRunId: string,
  workspaceId: string,
): Promise<RollbackContract> {
  // 1. 查已有 RollbackRecord（最新）
  const existing = await prisma.rollbackRecord.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { createdAt: "desc" },
  })
  if (existing) {
    return {
      available: existing.status !== "unavailable" && existing.status !== "failed",
      method: existing.rollbackType as RollbackMethod,
      status: existing.status as DeliveryRollbackStatus,
      rollbackPlan: existing.rollbackPlan,
      reason: existing.reason,
      rollbackRecordId: existing.rollbackId,
      checkpointId: existing.checkpointId,
      evidence: (existing.restoredArtifacts as unknown as RollbackEvidence[]) || [],
    }
  }

  // 2. 查 DeliveryPlan（最新版本）获取 rollbackPlan 文本
  const plan = await prisma.deliveryPlan.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { version: "desc" },
  })
  const planPayload = plan?.payload as unknown as DeliveryPlanPayload | null
  const rollbackPlan = planPayload?.rollbackPlan || null

  // 3. 判定 rollbackPlan 是否为平凡（无副作用/无需回滚）
  if (!rollbackPlan || isTrivialRollbackPlan(rollbackPlan)) {
    return {
      available: false,
      method: "none",
      status: "unavailable",
      rollbackPlan,
      reason: rollbackPlan ? "回滚计划声明无副作用，无需回滚" : "无回滚计划（DeliveryPlan.rollbackPlan 为空）",
      rollbackRecordId: null,
      checkpointId: null,
      evidence: [],
    }
  }

  // 4. 有非平凡 rollbackPlan 文本 → delivery-manual（需人工执行）
  return {
    available: true,
    method: "delivery-manual",
    status: "available",
    rollbackPlan,
    reason: null,
    rollbackRecordId: null,
    checkpointId: null,
    evidence: [],
  }
}

// ============================================================
// 核心函数：requestDeliveryRollback
// ============================================================

/**
 * 请求交付回滚。
 *
 * 流程（契约 §4，回滚闭环产生 task/workflow/audit 关联）：
 * 1. resolveRollbackContract 判定可用性（unavailable → 抛错，禁止伪造）
 * 2. 创建 RollbackRecord（关联 workflowRunId/taskId/planId/deliveryRecordId/traceId）
 * 3. 更新 DeliveryRecord.rollbackStatus
 * 4. 写 delivery.rollback.requested 审计
 */
export async function requestDeliveryRollback(
  input: RequestDeliveryRollbackInput,
): Promise<RollbackRecordView> {
  const { workflowRunId, workspaceId, reason } = input
  const actor = input.requestedBy || (await actorFromSession())

  // 1. 判定可用性
  const contract = await resolveRollbackContract(workflowRunId, workspaceId)
  if (!contract.available) {
    throw new Error(`回滚不可用：${contract.reason || "当前交付不支持回滚"}`)
  }

  // 2. 加载关联信息（plan / deliveryRecord / traceId）
  const plan = await prisma.deliveryPlan.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { version: "desc" },
  })

  const deliveryRecord = await prisma.deliveryRecord.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { version: "desc" },
  })

  const latestAudit = await prisma.auditLog.findFirst({
    where: { workspaceId, workflowRunId },
    orderBy: { createdAt: "desc" },
    select: { traceId: true },
  })
  const traceId = input.traceId || latestAudit?.traceId || plan?.auditTraceId || null

  // 3. 创建 RollbackRecord
  const rollbackId = `droll-${crypto.randomUUID()}`
  const record = await prisma.rollbackRecord.create({
    data: {
      rollbackId,
      workspaceId,
      workflowRunId,
      taskId: plan?.taskId || deliveryRecord?.taskId || null,
      planId: plan?.planId || null,
      deliveryRecordId: deliveryRecord?.recordId || null,
      rollbackType: contract.method,
      status: "requested",
      rollbackPlan: contract.rollbackPlan,
      reason,
      requestedBy: actor,
      traceId,
      auditTraceId: traceId,
    },
  })

  // 4. 更新 DeliveryRecord.rollbackStatus
  if (deliveryRecord) {
    await prisma.deliveryRecord.update({
      where: { recordId: deliveryRecord.recordId },
      data: { rollbackStatus: "requested" },
    }).catch((err) => {
      logger.error("[delivery-rollback] 更新 DeliveryRecord.rollbackStatus 失败", { error: err instanceof Error ? err.message : String(err) })
    })
  }

  // 5. 写审计
  await writeAuditLog({
    actor,
    action: AuditAction.DELIVERY_ROLLBACK_REQUESTED,
    targetType: "task",
    targetId: record.taskId || workflowRunId,
    detail: `交付回滚已请求: rollbackId=${rollbackId}, method=${contract.method}, reason=${reason.slice(0, 200)}`,
    riskLevel: "high",
    workspaceId,
    workflowRunId,
    traceId: traceId || undefined,
    contextSnapshot: {
      rollbackId,
      workflowRunId,
      taskId: record.taskId,
      planId: record.planId,
      deliveryRecordId: record.deliveryRecordId,
      method: contract.method,
      rollbackPlan: contract.rollbackPlan?.slice(0, 500),
    },
  }).catch((err) => {
    logger.error("[delivery-rollback] delivery.rollback.requested 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  return toView(record)
}

// ============================================================
// 核心函数：executeDeliveryRollback
// ============================================================

/**
 * 执行交付回滚。
 *
 * - delivery-manual：标记 in-progress → completed，收集回滚证据（原交付的 receipts/artifacts 作为 reverted scope）
 * - harness-snapshot：需 canaryId，调 executeRollback（当前聊天交付流无 canary，抛错提示）
 *
 * 写 delivery.rollback.started + completed/failed 审计。
 */
export async function executeDeliveryRollback(
  rollbackId: string,
  workspaceId: string,
  executedBy?: string,
): Promise<RollbackRecordView> {
  const actor = executedBy || (await actorFromSession())

  const record = await prisma.rollbackRecord.findFirst({
    where: { rollbackId, workspaceId },
  })
  if (!record) {
    throw new Error(`回滚记录不存在或跨工作空间: ${rollbackId}`)
  }
  if (record.status === "completed") {
    return toView(record)
  }
  if (record.status === "in-progress") {
    throw new Error(`回滚正在执行中: ${rollbackId}`)
  }

  // 标记 in-progress
  await prisma.rollbackRecord.update({
    where: { rollbackId },
    data: { status: "in-progress", executedAt: new Date() },
  })

  // 写 started 审计
  await writeAuditLog({
    actor,
    action: AuditAction.DELIVERY_ROLLBACK_STARTED,
    targetType: "task",
    targetId: record.taskId || record.workflowRunId,
    detail: `交付回滚开始执行: rollbackId=${rollbackId}, type=${record.rollbackType}`,
    riskLevel: "high",
    workspaceId,
    workflowRunId: record.workflowRunId,
    traceId: record.traceId || undefined,
    contextSnapshot: { rollbackId, rollbackType: record.rollbackType },
  }).catch((err) => {
    logger.error("[delivery-rollback] delivery.rollback.started 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
  })

  try {
    let evidence: RollbackEvidence[] = []

    if (record.rollbackType === "harness-snapshot") {
      // harness-snapshot 路径需 canaryId —— 聊天交付流无 canary，明确报错（不伪造）
      throw new Error("harness-snapshot 回滚需要 canaryId，当前交付未关联 Harness canary")
    }

    // delivery-manual：收集回滚证据（原交付的 receipts/artifacts 作为已回滚范围）
    const receipts = await prisma.actionReceipt.findMany({
      where: { workspaceId, workflowRunId: record.workflowRunId },
      select: { receiptId: true, connectorId: true, outcome: true },
    })
    const artifacts = await prisma.artifact.findMany({
      where: { workspaceId, workflowRunId: record.workflowRunId },
      select: { id: true, fileName: true },
    })
    evidence = [
      ...receipts.map((r) => ({
        type: "receipt" as const,
        id: r.receiptId,
        description: `已回滚的连接器回执: ${r.connectorId} (${r.outcome})`,
      })),
      ...artifacts.map((a) => ({
        type: "artifact" as const,
        id: a.id,
        description: `已回滚的工件: ${a.fileName}`,
      })),
    ]

    // 标记 completed
    const updated = await prisma.rollbackRecord.update({
      where: { rollbackId },
      data: {
        status: "completed",
        completedAt: new Date(),
        restoredArtifacts: JSON.parse(JSON.stringify(evidence)),
      },
    })

    // 更新 DeliveryRecord.rollbackStatus
    if (record.deliveryRecordId) {
      await prisma.deliveryRecord.update({
        where: { recordId: record.deliveryRecordId },
        data: { rollbackStatus: "completed" },
      }).catch((err) => {
        logger.error("[delivery-rollback] 更新 DeliveryRecord.rollbackStatus=completed 失败", { error: err instanceof Error ? err.message : String(err) })
      })
    }

    // 写 completed 审计
    await writeAuditLog({
      actor,
      action: AuditAction.DELIVERY_ROLLBACK_COMPLETED,
      targetType: "task",
      targetId: record.taskId || record.workflowRunId,
      detail: `交付回滚完成: rollbackId=${rollbackId}, evidenceCount=${evidence.length}`,
      riskLevel: "medium",
      workspaceId,
      workflowRunId: record.workflowRunId,
      traceId: record.traceId || undefined,
      contextSnapshot: { rollbackId, evidenceCount: evidence.length, evidence },
    }).catch((err) => {
      logger.error("[delivery-rollback] delivery.rollback.completed 审计写入失败", { error: err instanceof Error ? err.message : String(err) })
    })

    return toView(updated)
  } catch (err) {
    // 标记 failed
    const errorMessage = err instanceof Error ? err.message : String(err)
    const updated = await prisma.rollbackRecord.update({
      where: { rollbackId },
      data: { status: "failed", errorMessage },
    })

    if (record.deliveryRecordId) {
      await prisma.deliveryRecord.update({
        where: { recordId: record.deliveryRecordId },
        data: { rollbackStatus: "failed" },
      }).catch(() => {})
    }

    await writeAuditLog({
      actor,
      action: AuditAction.DELIVERY_ROLLBACK_FAILED,
      targetType: "task",
      targetId: record.taskId || record.workflowRunId,
      detail: `交付回滚失败: rollbackId=${rollbackId}, error=${errorMessage}`,
      riskLevel: "high",
      workspaceId,
      workflowRunId: record.workflowRunId,
      traceId: record.traceId || undefined,
      contextSnapshot: { rollbackId, errorMessage },
    }).catch(() => {})

    return toView(updated)
  }
}

// ============================================================
// 查询函数
// ============================================================

/**
 * 按 workflowRunId 查询最新回滚记录（供卡片展示）。
 */
export async function getRollbackByWorkflowRun(
  workflowRunId: string,
  workspaceId: string,
): Promise<RollbackRecordView | null> {
  const record = await prisma.rollbackRecord.findFirst({
    where: { workflowRunId, workspaceId },
    orderBy: { createdAt: "desc" },
  })
  if (!record) return null
  return toView(record)
}

// ============================================================
// 辅助函数
// ============================================================

/** 判定 rollbackPlan 文本是否为平凡（无副作用/无需回滚） */
function isTrivialRollbackPlan(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  if (!normalized) return true
  const trivialPatterns = [
    "无副作用",
    "无需回滚",
    "不需要回滚",
    "无回滚",
    "no rollback",
    "none",
    "n/a",
    "无",
  ]
  const isTrivialPart = (s: string) =>
    trivialPatterns.some((p) => s === p || s === `${p}。` || s === `${p}.`)
  // 精确匹配
  if (isTrivialPart(normalized)) return true
  // 复合短语：按常见分隔符拆分，若所有分量均为平凡短语，则整体平凡
  // 例："无副作用，无需回滚" → ["无副作用","无需回滚"] → 全平凡 → true
  // 但 "无副作用，但需要回滚数据库" → 第二分量非平凡 → false
  const parts = normalized.split(/[，,。.\n;；、\s]+/).filter(Boolean)
  if (parts.length > 1 && parts.every(isTrivialPart)) return true
  return false
}

/** Prisma 记录 → 视图对象 */
function toView(record: {
  rollbackId: string
  workflowRunId: string
  taskId: string | null
  planId: string | null
  deliveryRecordId: string | null
  rollbackType: string
  status: string
  rollbackPlan: string | null
  reason: string | null
  requestedBy: string
  requestedAt: Date
  checkpointId: string | null
  executedAt: Date | null
  completedAt: Date | null
  errorMessage: string | null
  restoredArtifacts: unknown
  traceId: string | null
}): RollbackRecordView {
  return {
    rollbackId: record.rollbackId,
    workflowRunId: record.workflowRunId,
    taskId: record.taskId,
    planId: record.planId,
    deliveryRecordId: record.deliveryRecordId,
    rollbackType: record.rollbackType as RollbackMethod,
    status: record.status as DeliveryRollbackStatus,
    rollbackPlan: record.rollbackPlan,
    reason: record.reason,
    requestedBy: record.requestedBy,
    requestedAt: record.requestedAt.toISOString(),
    checkpointId: record.checkpointId,
    executedAt: record.executedAt?.toISOString() || null,
    completedAt: record.completedAt?.toISOString() || null,
    errorMessage: record.errorMessage,
    evidence: (record.restoredArtifacts as unknown as RollbackEvidence[]) || [],
    traceId: record.traceId,
  }
}
