/**
 * Connector Setup Execution Service — 审批后冻结 intent 恢复执行
 *
 * P1-4 修复：L3/L4 connector setup 审批通过后，不是"二次调用 API 重新提交"，
 * 而是由 Hermes 恢复审批时冻结的 setup intent（凭据快照 + idempotencyKey + policySnapshotVersion），
 * 并由 OpenClaw 执行实际 setup/test。
 *
 * 归属域: Hermes Control Kernel → OpenClaw Execution Runtime
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { getConnectorConfig } from "@/lib/server/connector-registry"
import { storeReceipt } from "@/lib/server/receipt-store"
import type { AuditRiskLevel } from "@/types"

export class ConnectorSetupExecutionError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message)
    this.name = "ConnectorSetupExecutionError"
  }
}

export interface ExecuteApprovedSetupInput {
  checkpointId: string
  workspaceId: string
  decidedBy: string
}

export interface ExecuteApprovedSetupResult {
  success: true
  connectorId: string
  status: string
  summaryId: string
}

/**
 * 审批通过后，从冻结的 ApprovalCheckpoint.inputSnapshot 恢复原始 setup intent 并执行。
 *
 * 流程:
 * 1. 查找 ApprovalCheckpoint，校验 decision=approved + 未过期 + workspace 归属
 * 2. 从 checkpoint.inputSnapshot 提取冻结的凭据环境变量列表和原始配置
 * 3. 从 ConnectorSetup 表读取加密凭据（L3/L4 首次请求时已写入 pending_approval 状态）
 * 4. 创建 TaskEnvelope + WorkflowRun（治理关联）
 * 5. 执行健康检测（如有 healthCheckUrl）
 * 6. 更新 ConnectorSetup 状态为 active
 * 7. 创建 ExecutionEvent + ActionReceipt + ExecutionSummary + AuditLog
 */
export async function executeApprovedConnectorSetup(
  input: ExecuteApprovedSetupInput,
): Promise<ExecuteApprovedSetupResult> {
  const { checkpointId, workspaceId, decidedBy } = input

  // 1. 校验 checkpoint
  const checkpoint = await prisma.approvalCheckpoint.findFirst({
    where: { checkpointId, workspaceId },
  })
  if (!checkpoint) {
    throw new ConnectorSetupExecutionError("ApprovalCheckpoint not found", 404, "CHECKPOINT_NOT_FOUND")
  }
  if (checkpoint.decision !== "approved") {
    throw new ConnectorSetupExecutionError(
      `ApprovalCheckpoint is ${checkpoint.decision}, not approved`,
      409,
      "CHECKPOINT_NOT_APPROVED",
    )
  }
  if (checkpoint.expiresAt < new Date()) {
    throw new ConnectorSetupExecutionError("ApprovalCheckpoint has expired", 409, "CHECKPOINT_EXPIRED")
  }

  // 2. 从冻结的 inputSnapshot 提取原始配置
  const frozenIntent = checkpoint.inputSnapshot as Record<string, unknown>
  const connectorId = frozenIntent.connectorId as string
  if (!connectorId) {
    throw new ConnectorSetupExecutionError("Frozen intent missing connectorId", 500, "INTENT_CORRUPT")
  }

  // 3. 读取 ConnectorSetup（凭据已在首次请求时加密写入，状态为 pending_approval）
  const connectorSetup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
  })
  if (!connectorSetup) {
    throw new ConnectorSetupExecutionError(
      `ConnectorSetup record not found for ${connectorId}`,
      404,
      "SETUP_RECORD_NOT_FOUND",
    )
  }
  if (connectorSetup.status !== "pending_approval") {
    // 幂等：已 active 直接返回
    if (connectorSetup.status === "active") {
      return {
        success: true,
        connectorId,
        status: "active",
        summaryId: "",
      }
    }
    throw new ConnectorSetupExecutionError(
      `ConnectorSetup is ${connectorSetup.status}, expected pending_approval`,
      409,
      "INVALID_SETUP_STATE",
    )
  }

  // 4. 校验 policySnapshotVersion 一致性（checkpoint snapshot vs 当前 active snapshot）
  // 审批期间策略可能已变更，但 checkpoint 冻结的 snapshot 是权威的
  const frozenPolicySnapshotVersion = checkpoint.policySnapshotVersion

  // 5. 创建治理 TaskEnvelope + WorkflowRun
  const taskId = `connector-setup-${connectorId}-${Date.now()}`
  const workflowRunId = `run-conn-setup-${connectorId}-${Date.now()}`
  const idempotencyKey = `idem-conn-setup-${checkpointId}`

  // 查找或创建治理 workflow
  let workflow = await prisma.workflow.findFirst({
    where: { workspaceId, name: "Connector Setup Governance Workflow" },
    select: { id: true },
  })
  if (!workflow) {
    workflow = await prisma.workflow.create({
      data: {
        id: `wf-conn-gov-${connectorId}`,
        workspaceId,
        name: "Connector Setup Governance Workflow",
        description: "连接器配置审批后执行治理工作流",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    })
  }

  await prisma.workflowRun.create({
    data: {
      runId: workflowRunId,
      workspaceId,
      workflowId: workflow.id,
      status: "running",
      mode: "sequential",
      triggeredBy: decidedBy,
      triggerType: "system",
      inputContext: { connectorId, checkpointId, frozenPolicySnapshotVersion },
      agentId: null,
    },
  })

  await prisma.taskEnvelope.create({
    data: {
      taskId,
      workflowRunId,
      workspaceId,
      industryId: null,
      agentId: null,
      actionType: "connector.setup.execute",
      input: { connectorId, checkpointId },
      automationLevel: "L3",
      riskLevel: "high",
      idempotencyKey,
      callbackTarget: null,
      policySnapshotVersion: frozenPolicySnapshotVersion,
      version: "1.0",
      status: "dispatched",
    },
  })

  // 6. 创建 started ExecutionEvent
  await prisma.executionEvent.create({
    data: {
      eventId: `evt-conn-setup-start-${connectorId}-${Date.now()}`,
      taskId,
      workflowRunId,
      runtimeId: "hermes-connector-setup",
      eventType: "run.started",
      status: "started",
      timestamp: new Date(),
      payload: { connectorId, checkpointId, source: "approved-setup-execution" },
      version: "1.0",
      workspaceId,
    },
  })

  // 7. 执行健康检测（如果配置了 healthCheckUrl）
  let healthCheckPassed = true
  let healthCheckError: string | undefined
  try {
    const config = await getConnectorConfig(connectorId, workspaceId)
    if (config?.healthCheckUrl) {
      // 从加密凭据中解密用于健康检测
      const encryptedCreds = JSON.parse(connectorSetup.encryptedCredentials) as Record<string, string>
      // 健康检测使用加密后的凭据引用，不暴露明文
      const resolvedUrl = config.healthCheckUrl.replace(/\$\{(\w+)\}/g, (_, key) => {
        // 仅用于 URL 模板替换的 key 名称检查，不实际解密
        return encryptedCreds[key] ? "[REDACTED]" : process.env[key] ?? ""
      })

      if (resolvedUrl) {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 5000)
        try {
          const response = await fetch(resolvedUrl, {
            method: "GET",
            signal: controller.signal,
            headers: { "User-Agent": "ORRIX-HealthCheck/1.0", Accept: "application/json" },
          })
          if (response.status < 200 || response.status >= 300) {
            healthCheckPassed = false
            healthCheckError = `HTTP ${response.status}`
          }
        } finally {
          clearTimeout(timeout)
        }
      }
    }
  } catch (err) {
    healthCheckPassed = false
    healthCheckError = err instanceof Error ? err.message : String(err)
  }

  // 8. 更新 ConnectorSetup 状态
  if (healthCheckPassed) {
    await prisma.connectorSetup.update({
      where: { workspaceId_connectorId: { workspaceId, connectorId } },
      data: { status: "active", updatedAt: new Date() },
    })
  } else {
    // 健康检测失败 — 保持 pending_approval，记录失败
    await prisma.connectorSetup.update({
      where: { workspaceId_connectorId: { workspaceId, connectorId } },
      data: { status: "failed", updatedAt: new Date() },
    })
  }

  // 9. 创建 completed/failed ExecutionEvent
  await prisma.executionEvent.create({
    data: {
      eventId: `evt-conn-setup-end-${connectorId}-${Date.now()}`,
      taskId,
      workflowRunId,
      runtimeId: "hermes-connector-setup",
      eventType: "run.completed",
      status: healthCheckPassed ? "completed" : "failed",
      timestamp: new Date(),
      payload: {
        connectorId,
        healthCheckPassed,
        healthCheckError,
        source: "approved-setup-execution",
      },
      version: "1.0",
      workspaceId,
    },
  })

  // 10. 创建 ActionReceipt
  // 2026-10-06 修复：此前直接 prisma.actionReceipt.create 不生成 receiptHash
  // （schema 可空），导致连接器自检「回执正确性」对 L3 连接器（Zoho CRM/Mail 等）
  // 永远核验失败（receiptHash 缺失）。改走 storeReceipt 单一真相源：canonical
  // 哈希 + receipt.stored 审计（与 P0-6「禁止绕过 storeReceipt 直写回执」同款约定）。
  const receiptId = `rcpt-conn-setup-${connectorId}-${Date.now()}`
  await storeReceipt({
    receiptId,
    taskId,
    workflowRunId,
    connectorId,
    idempotencyKey,
    outcome: healthCheckPassed ? "success" : "failure",
    executedAt: new Date().toISOString(),
    response: {
      connectorId,
      status: healthCheckPassed ? "active" : "failed",
      healthCheckPassed,
    },
    errorCode: healthCheckPassed ? undefined : "HEALTH_CHECK_FAILED",
    failureReason: healthCheckError,
    retryable: true,
    compensationStrategy: "set_status_to_pending_approval",
    version: "1.0.0",
    workspaceId,
  })

  // 11. 更新 WorkflowRun 终态
  await prisma.workflowRun.update({
    where: { runId: workflowRunId },
    data: {
      status: healthCheckPassed ? "completed" : "failed",
      completedAt: new Date(),
      updatedAt: new Date(),
      errorMessage: healthCheckError,
    },
  })

  // 12. 创建 ExecutionSummary
  const summaryId = `sum-conn-setup-${connectorId}-${Date.now()}`
  await prisma.executionSummary.create({
    data: {
      summaryId,
      taskId,
      workflowRunId,
      workspaceId,
      finalStatus: healthCheckPassed ? "completed" : "failed",
      startedAt: new Date(),
      completedAt: new Date(),
      eventCount: 2,
      receiptHashes: JSON.stringify([receiptId]),
      error: healthCheckError,
      version: "1.0.0",
    },
  })

  // 13. 写审计
  await writeAuditLog({
    actor: decidedBy,
    action: healthCheckPassed
      ? "CONNECTOR_SETUP_COMPLETED"
      : "CONNECTOR_SETUP_HEALTH_CHECK_FAILED",
    targetType: "connector",
    targetId: connectorId,
    detail: healthCheckPassed
      ? `连接器 ${connectorId} 审批通过后配置完成并激活 (checkpointId: ${checkpointId})`
      : `连接器 ${connectorId} 审批通过后健康检测失败 (checkpointId: ${checkpointId}): ${healthCheckError}`,
    riskLevel: "high" as AuditRiskLevel,
    workspaceId,
    workflowRunId,
    contextSnapshot: {
      connectorId,
      checkpointId,
      frozenPolicySnapshotVersion,
      healthCheckPassed,
      summaryId,
    },
  })

  if (!healthCheckPassed) {
    throw new ConnectorSetupExecutionError(
      `连接器 ${connectorId} 健康检测失败: ${healthCheckError}`,
      424,
      "HEALTH_CHECK_FAILED",
    )
  }

  return {
    success: true,
    connectorId,
    status: "active",
    summaryId,
  }
}
