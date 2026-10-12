/**
 * ActionReceipt 查询服务 + Retry 映射
 *
 * —— 提供 WorkflowRun / Task 级别的物理回执证据查询。
 * —— 符合 AGENTS.md §3.4（物理回执）、§3.2（Execution Truth Source）。
 * —— v3.44.03-dev: 新增 retryReceipt 方法，建立 Receipt → 新 WorkflowRun 映射。
 *
 * UIRR 结论：✅ 复用 L3 ActionReceipt Prisma 模型（最完整实现）。
 *            ✅ 复用 L5 workflow-run-starter.ts / guardrail.ts / approval.ts。
 *            🆕 新增 retryReceipt（原 Receipt 与 Rollback 是不同资源，不能用 rollbackId 直接重试）。
 */
import { prisma } from "@/lib/prisma"
import crypto from "crypto"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"
import type { Prisma } from "@/generated/prisma-v3/client"
import type { AuditRiskLevel } from "@/types"

// ==============================
// 类型
// ==============================

export interface ReceiptQueryInput {
  workspaceId: string
  workflowRunId?: string
  taskId?: string
}

export interface ActionReceiptItem {
  id: string
  receiptId: string
  receiptHash: string | null
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  /** 'success' | 'failure' */
  outcome: string
  executedAt: string
  response: unknown
  errorCode: string | null
  failureReason: string | null
  retryable: boolean
  durationMs: number | null
  compensationStrategy: string | null
  version: string
  traceId: string | null
  createdAt: string
}

/**
 * Retry 结果（v3.44.03-dev）。
 *
 * 建 Receipt → 新 WorkflowRun 的映射，不直接重试 rollback。
 * 包含原失败回执与新执行回执的关联链。
 */
export interface RetryReceiptResult {
  /** 原 ActionReceipt ID（关联链起点）。 */
  originalReceiptId: string
  /** 原失败 taskId。 */
  originalTaskId: string
  /** 原失败 workflowRunId。 */
  originalWorkflowRunId: string
  /** 新 TaskEnvelope taskId。 */
  newTaskId: string
  /** 新 WorkflowRun ID。 */
  newWorkflowRunId: string
  /** 新 idempotencyKey（§3.4 幂等保护）。 */
  newIdempotencyKey: string
  /** 新 traceId。 */
  newTraceId: string
  /** 状态：'dispatched' | 'pending_approval'。 */
  status: "dispatched" | "pending_approval"
  /** 若需审批，返回审批检查点 ID。 */
  approvalCheckpointId?: string
}

// ==============================
// 核心服务
// ==============================

export class ActionReceiptService {
  /**
   * 查询 ActionReceipt 列表
   *
   * 支持按 workflowRunId 或 taskId 过滤，按 executedAt 倒序返回。
   * 限制最多 100 条以防滥用。
   */
  static async listReceipts(input: ReceiptQueryInput): Promise<ActionReceiptItem[]> {
    const where: Record<string, unknown> = {
      workspaceId: input.workspaceId,
    }
    if (input.workflowRunId) {
      where.workflowRunId = input.workflowRunId
    }
    if (input.taskId) {
      where.taskId = input.taskId
    }

    const receipts = await prisma.actionReceipt.findMany({
      where,
      orderBy: { executedAt: "desc" },
      take: 100,
    })

    return receipts.map((r) => ({
      id: r.id,
      receiptId: r.receiptId,
      receiptHash: r.receiptHash,
      taskId: r.taskId,
      workflowRunId: r.workflowRunId,
      connectorId: r.connectorId,
      idempotencyKey: r.idempotencyKey,
      outcome: r.outcome,
      executedAt: r.executedAt.toISOString(),
      response: r.response,
      errorCode: r.errorCode,
      failureReason: r.failureReason,
      retryable: r.retryable,
      durationMs: r.durationMs,
      compensationStrategy: r.compensationStrategy,
      version: r.version,
      traceId: r.traceId,
      createdAt: r.createdAt.toISOString(),
    }))
  }

  /**
   * Retry 失败的 ActionReceipt（v3.44.03-dev）。
   *
   * 复审要求：Receipt 与 Rollback 是不同资源，不得用 rollbackId 直接重试。
   * 本方法建立 Receipt → 新 WorkflowRun 的映射：
   *
   * 1. 查询原 ActionReceipt（校验 retryable + outcome=failure）
   * 2. 获取原 WorkflowRun（提取 agentId / industryId / actionType）
   * 3. 创建新 TaskEnvelope（新 taskId / workflowRunId / idempotencyKey）
   *    — input 中携带 originalReceiptId / originalTaskId / originalWorkflowRunId 关联链
   * 4. 执行 validateTaskAutomationLevel 护栏检查
   * 5. 若需审批 → 创建 ApprovalCheckpoint（阻塞式，返回 pending_approval）
   * 6. 创建新 WorkflowRun（parentWorkflowRunId 关联原 Run）
   * 7. 写 AuditLog: receipt.retry.submitted
   * 8. 返回 RetryReceiptResult（前端可跳转到新 Run 查看）
   *
   * 注意：本方法仅创建任务上下文，不直接执行连接器动作。
   * 实际执行由 WorkflowRun 引擎驱动，OpenClaw 回传新 Event + Receipt。
   */
  static async retryReceipt(input: {
    receiptId: string
    workspaceId: string
    actor: string
  }): Promise<RetryReceiptResult> {
    const { writeAuditLog } = await import("@/lib/server/audit")
    const { validateTaskAutomationLevel } = await import("@/lib/server/guardrail")

    // ─── 1. 查询原 ActionReceipt ─────────────────────────────────────
    const receipt = await prisma.actionReceipt.findFirst({
      where: {
        receiptId: input.receiptId,
        workspaceId: input.workspaceId,
      },
    })

    if (!receipt) {
      throw new Error(`ActionReceipt ${input.receiptId} 不存在（workspaceId=${input.workspaceId}）`)
    }

    if (receipt.outcome !== "failure") {
      throw new Error(`ActionReceipt ${input.receiptId} outcome=${receipt.outcome}，仅 failure 可重试`)
    }

    if (!receipt.retryable) {
      throw new Error(`ActionReceipt ${input.receiptId} retryable=false，不允许重试`)
    }

    // ─── 2. 获取原 WorkflowRun（提取 agentId / industryId） ──────────
    const originalRun = await prisma.workflowRun.findFirst({
      where: {
        runId: receipt.workflowRunId,
        workspaceId: input.workspaceId,
      },
      include: { workflow: true },
    })

    if (!originalRun) {
      throw new Error(`原 WorkflowRun ${receipt.workflowRunId} 不存在`)
    }

    // 从原 envelopeSnapshot 提取 actionType / agentId / industryId
    const originalEnvelope = (originalRun.envelopeSnapshot ?? {}) as Record<string, unknown>
    const actionType = (originalEnvelope.actionType as string) ?? "retry"
    const agentId = (originalEnvelope.agentId as string) ?? originalRun.agentId ?? "system"
    const industryId = (originalEnvelope.industryId as string) ?? "default"
    const originalAutomationLevel = (originalEnvelope.automationLevel as string) ?? "L2"
    const originalRiskLevel = (originalEnvelope.riskLevel as string) ?? "medium"
    const policySnapshotVersion = (originalEnvelope.policySnapshotVersion as string) ?? "1.0.0"

    // ─── 3. 创建新 TaskEnvelope（新 taskId / workflowRunId / idempotencyKey） ───
    const newTaskId = `task-${crypto.randomUUID()}`
    const newWorkflowRunId = `run-${crypto.randomUUID()}`
    const newIdempotencyKey = `idem-${crypto.randomUUID()}`
    const newTraceId = crypto.randomUUID()

    // Retry 默认升一级风险（原 medium → high），由护栏判定是否需审批
    const riskLevel = originalRiskLevel === "low" ? "medium" : originalRiskLevel === "medium" ? "high" : originalRiskLevel
    // AuditRiskLevel 排除 'critical'，写 AuditLog 时需 cap 到 'high'
    const auditRiskLevel: AuditRiskLevel = riskLevel === "critical" ? "high" : riskLevel as AuditRiskLevel
    const automationLevel = originalAutomationLevel

    const envelope: TaskEnvelope = {
      taskId: newTaskId,
      workflowRunId: newWorkflowRunId,
      workspaceId: input.workspaceId,
      industryId,
      agentId,
      actionType: `${actionType}.retry`,
      input: {
        // 关联链：原失败回执信息
        originalReceiptId: receipt.receiptId,
        originalTaskId: receipt.taskId,
        originalWorkflowRunId: receipt.workflowRunId,
        // 原执行参数
        connectorId: receipt.connectorId,
        originalResponse: receipt.response,
        originalFailureReason: receipt.failureReason,
        originalCompensationStrategy: receipt.compensationStrategy,
      } as Record<string, unknown>,
      automationLevel: automationLevel as 'L1' | 'L2' | 'L3' | 'L4',
      riskLevel: riskLevel as 'low' | 'medium' | 'high' | 'critical',
      idempotencyKey: newIdempotencyKey,
      callbackTarget: "workflow-callback",
      policySnapshotVersion,
      version: "1.0",
    }

    // ─── 4. 执行护栏检查（§5.2 automation gate） ────────────────────
    try {
      await validateTaskAutomationLevel(envelope, input.actor)
    } catch (err) {
      // ─── 5. GuardrailViolationError → 创建 ApprovalCheckpoint（阻塞式） ───
      if (err instanceof Error && (err.name === "GuardrailViolationError" || err.message?.includes("安全护栏拦截"))) {
        const { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } = await import("@/lib/server/approval")

        const checkpoint = await createApprovalCheckpoint({
          workspaceId: input.workspaceId,
          taskId: newTaskId,
          workflowRunId: newWorkflowRunId,
          triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
          riskLevel: riskLevel as 'low' | 'medium' | 'high' | 'critical',
          automationLevel: automationLevel as 'L1' | 'L2' | 'L3' | 'L4',
          actionSummary: `Retry receipt ${receipt.receiptId} (原失败: ${receipt.failureReason ?? "unknown"})`,
          inputSnapshot: envelope.input,
          policySnapshotVersion,
          expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
          creator: input.actor,
        })

        await writeAuditLog({
          actor: input.actor,
          action: "receipt.retry.submitted",
          targetType: "action_receipt",
          targetId: receipt.receiptId,
          detail: `Retry pending approval: originalReceipt=${receipt.receiptId}, newTask=${newTaskId}, checkpoint=${checkpoint.checkpointId}`,
          riskLevel: auditRiskLevel,
          workspaceId: input.workspaceId,
          workflowRunId: newWorkflowRunId,
          traceId: newTraceId,
        })

        return {
          originalReceiptId: receipt.receiptId,
          originalTaskId: receipt.taskId,
          originalWorkflowRunId: receipt.workflowRunId,
          newTaskId,
          newWorkflowRunId,
          newIdempotencyKey,
          newTraceId,
          status: "pending_approval",
          approvalCheckpointId: checkpoint.checkpointId,
        }
      }
      throw err
    }

    // ─── 6. 创建新 WorkflowRun（parentWorkflowRunId 关联原 Run） ──────
    // 查找或创建关联 Workflow（复用原 Workflow）
    const workflowId = originalRun.workflowId
    let workflow = await prisma.workflow.findUnique({ where: { id: workflowId } })
    if (!workflow) {
      workflow = await prisma.workflow.create({
        data: {
          id: `wf-retry-${crypto.randomUUID()}`,
          workspaceId: input.workspaceId,
          name: `${originalRun.workflow?.name ?? "retry"}-retry`,
          status: "active",
          nodes: JSON.stringify([{ id: "retry", type: "data-write" }]),
          edges: "[]",
        },
      })
    }

    await prisma.workflowRun.create({
      data: {
        runId: newWorkflowRunId,
        workspaceId: input.workspaceId,
        workflowId: workflow.id,
        status: "pending",
        mode: "sequential",
        triggeredBy: input.actor,
        triggerType: "manual",
        envelopeSnapshot: envelope as Prisma.InputJsonValue,
        agentId,
        startedAt: new Date(),
      },
    })

    // ─── 7. 写 AuditLog: receipt.retry.submitted ─────────────────────
    await writeAuditLog({
      actor: input.actor,
      action: "receipt.retry.submitted",
      targetType: "action_receipt",
      targetId: receipt.receiptId,
      detail: `Retry dispatched: originalReceipt=${receipt.receiptId}, newWorkflowRun=${newWorkflowRunId}, connector=${receipt.connectorId}`,
      riskLevel: auditRiskLevel,
      workspaceId: input.workspaceId,
      workflowRunId: newWorkflowRunId,
      traceId: newTraceId,
    })

    // ─── 8. 返回 RetryReceiptResult ──────────────────────────────────
    return {
      originalReceiptId: receipt.receiptId,
      originalTaskId: receipt.taskId,
      originalWorkflowRunId: receipt.workflowRunId,
      newTaskId,
      newWorkflowRunId,
      newIdempotencyKey,
      newTraceId,
      status: "dispatched",
    }
  }
}
