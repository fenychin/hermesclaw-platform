/**
 * Receipt Store — ActionReceipt 持久化与证据链查询 (Phase 6)
 *
 * 三域归属：OpenClaw Execution Runtime（回执存储）
 *
 * 职责：
 * - 存储连接器执行回执（ActionReceiptSchema → DB）
 * - 按 taskId / workflowRunId / connectorId 查询回执链
 * - 验证回执完整性（高危写操作必须有 receipt）
 *
 * M11.2 治理说明（v0.2 契约）：
 *   - 当前实现：写入时 receiptHash 自动生成（receipt-store.ts:38-50 SHA-256 前 16 字符）+
 *     findMissingReceipts 检测（仅测试使用）。
 *   - 读后核验路径（防止 receipt 篡改后被重哈希对齐）M12 议题。
 */
import { prisma } from "@/lib/prisma"
import { createHash } from "crypto"
import type { ActionReceipt as ActionReceiptContract } from "@hermesclaw/event-contracts"

// ─── 写入 ────────────────────────────────────────────────────────────────

export interface StoreReceiptInput {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable?: boolean
  durationMs?: number
  compensationStrategy?: string
  version?: string
  workspaceId: string
  // M11.1 发现#3：端到端 traceId（与 ConnectorLease.traceId / AuditLog.traceId 对齐）
  traceId?: string
}

/** 生成回执哈希（SHA-256），用于不可篡改验证 */
function generateReceiptHash(input: StoreReceiptInput): string {
  const payload = JSON.stringify({
    receiptId: input.receiptId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    connectorId: input.connectorId,
    outcome: input.outcome,
    executedAt: input.executedAt,
    response: input.response,
    errorCode: input.errorCode,
  })
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

export async function storeReceipt(input: StoreReceiptInput): Promise<void> {
  const receiptHash = generateReceiptHash(input)

  await prisma.actionReceipt.create({
    data: {
      receiptId: input.receiptId,
      receiptHash,
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey,
      outcome: input.outcome,
      executedAt: new Date(input.executedAt),
      response: input.response as any,
      errorCode: input.errorCode ?? null,
      failureReason: input.failureReason ?? null,
      retryable: input.retryable ?? false,
      durationMs: input.durationMs ?? null,
      compensationStrategy: input.compensationStrategy ?? null,
      version: input.version ?? "1.0.0",
      workspaceId: input.workspaceId,
      // M11.1 发现#3：端到端 traceId 透传到 ActionReceipt
      traceId: input.traceId ?? null,
    },
  })
}

// ─── 查询 ────────────────────────────────────────────────────────────────

export async function getReceiptsByTask(
  workspaceId: string,
  taskId: string,
): Promise<ActionReceiptContract[]> {
  const rows = await prisma.actionReceipt.findMany({
    where: { workspaceId, taskId },
    orderBy: { executedAt: "asc" },
  })

  return rows.map(mapRow)
}

export async function getReceiptsByWorkflowRun(
  workspaceId: string,
  workflowRunId: string,
): Promise<ActionReceiptContract[]> {
  const rows = await prisma.actionReceipt.findMany({
    where: { workspaceId, workflowRunId },
    orderBy: { executedAt: "asc" },
  })

  return rows.map(mapRow)
}

export async function getEnrichedReceiptsByWorkflowRun(
  workspaceId: string,
  workflowRunId: string,
): Promise<EnrichedReceipt[]> {
  const rows = await prisma.actionReceipt.findMany({
    where: { workspaceId, workflowRunId },
    orderBy: { executedAt: "asc" },
  })

  return rows.map(mapEnrichedRow)
}

/** 按连接器 ID 查询最近 N 条回执 */
export async function getReceiptsByConnector(
  workspaceId: string,
  connectorId: string,
  limit = 10,
): Promise<EnrichedReceipt[]> {
  const rows = await prisma.actionReceipt.findMany({
    where: { workspaceId, connectorId },
    orderBy: { executedAt: "desc" },
    take: limit,
  })

  return rows.map(mapEnrichedRow)
}

/**
 * §L.12 批次 C P2.2：workspace 全局最近 N 条 ActionReceipt（用于 /settings/audit/receipts 面板）
 */
export async function listRecentReceipts(
  workspaceId: string,
  limit = 50,
): Promise<EnrichedReceipt[]> {
  const rows = await prisma.actionReceipt.findMany({
    where: { workspaceId },
    orderBy: { executedAt: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
  })
  return rows.map(mapEnrichedRow)
}

/** 富化的 ActionReceipt 返回类型（供前端展示） */
export interface EnrichedReceipt {
  receiptId: string
  receiptHash: string | null
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable: boolean
  durationMs?: number
  compensationStrategy?: string
  version: string
  createdAt: string
}

export async function getReceiptById(
  receiptId: string,
): Promise<ActionReceiptContract | null> {
  const row = await prisma.actionReceipt.findUnique({ where: { receiptId } })
  return row ? mapRow(row) : null
}

// ─── 完整性检查 ──────────────────────────────────────────────────────────

export async function findMissingReceipts(
  workspaceId: string,
  workflowRunId: string,
  expectedConnectorIds: string[],
): Promise<string[]> {
  const existing = await prisma.actionReceipt.findMany({
    where: { workspaceId, workflowRunId },
    select: { connectorId: true },
  })

  const received = new Set(existing.map((r) => r.connectorId))
  return expectedConnectorIds.filter((cid) => !received.has(cid))
}

// ─── 映射 ────────────────────────────────────────────────────────────────

function mapRow(row: any): ActionReceiptContract {
  return {
    receiptId: row.receiptId,
    receiptHash: row.receiptHash ?? undefined,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome,
    executedAt: row.executedAt.toISOString(),
    response: row.response ?? {},
    errorCode: row.errorCode ?? undefined,
    failureReason: row.failureReason ?? undefined,
    retryable: row.retryable ?? undefined,
    durationMs: row.durationMs ?? undefined,
    compensationStrategy: row.compensationStrategy ?? undefined,
    // M11.2 治理字段：读出 traceId（与写入侧 storeReceipt 透传对齐）
    traceId: row.traceId ?? undefined,
    version: row.version,
  }
}

function mapEnrichedRow(row: any): EnrichedReceipt {
  return {
    receiptId: row.receiptId,
    receiptHash: row.receiptHash ?? null,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome,
    executedAt: row.executedAt.toISOString(),
    response: row.response ?? undefined,
    errorCode: row.errorCode ?? undefined,
    failureReason: row.failureReason ?? undefined,
    retryable: row.retryable ?? false,
    durationMs: row.durationMs ?? undefined,
    compensationStrategy: row.compensationStrategy ?? undefined,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  }
}
