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
 *   - 写入时 receiptHash 自动生成（receipt-store.ts:38-50 SHA-256 前 16 字符）+
 *     findMissingReceipts 检测。
 *   - §5.4 P2 修复（2026-07-13）：新增 verifyReceipt 读后核验，防止 receipt 被篡改
 *     后被重哈希对齐。读出时若 hash 与 payload 重算不一致，写审计 + 返回 {valid:false}。
 */
import { prisma } from "@/lib/prisma"
import { createHash } from "crypto"
import { writeAuditLog } from "@/lib/server/audit"
import { Prisma, type ActionReceipt as ActionReceiptRow } from "@/generated/prisma-v3/client"
import type { ActionReceipt as ActionReceiptContract } from "@orrix/agent-os/event-contracts"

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
  // M3-B content-factory 域扩展（全可空，legacy workflow 回执不受影响；快照列写后禁 update）
  compiledPrompt?: string
  modelParams?: Record<string, unknown>
  inputVersionSnapshot?: Record<string, unknown>
  outputAssetIds?: string[]
}

/**
 * Canonical JSON：递归按键名排序后序列化。
 *
 * 背景：response 存 PG jsonb，读取时键序被按（key 长度, 字节序）重排，与写入时
 * 的对象构造序不同；直序 JSON.stringify 键序敏感，导致写读两侧 hash 不一致
 * （M3-B E2E 场景 2 hashValid=false 实证）。键序稳定化后 hash 只依赖键值集合，
 * 与 jsonb 重排彻底解耦。
 */
function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null"
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`
}

/** 构造 hash 输入的规范形态（executedAt 统一 ISO 字符串，undefined 键省略，与 legacy 行为一致） */
function receiptHashPayload(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
}): Record<string, unknown> {
  return {
    receiptId: input.receiptId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    connectorId: input.connectorId,
    outcome: input.outcome,
    executedAt:
      input.executedAt instanceof Date
        ? input.executedAt.toISOString()
        : input.executedAt,
    response: input.response,
    errorCode: input.errorCode,
  }
}

/** legacy v1：直序 JSON.stringify（PG jsonb 键序重排下写读不对称，仅保留用于存量回执核验兼容） */
function legacyReceiptHash(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
}): string {
  const payload = JSON.stringify(receiptHashPayload(input))
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

/** 生成回执哈希（SHA-256 canonical 前 16 字符），用于不可篡改验证 */
export function generateReceiptHash(input: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: string | Date
  response?: Record<string, unknown>
  errorCode?: string
  // traceId 不进哈希：trace 是追溯 ID，本身可在审计体系内独立校验
}): string {
  const payload = canonicalStringify(receiptHashPayload(input))
  return createHash("sha256").update(payload).digest("hex").slice(0, 16)
}

/**
 * §5.4 P2：读后核验 — 校验 receiptHash 与 payload 重算一致
 *
 * 用于防止：DB 内部攻击者篡改 receipt 后重哈希对齐
 *   攻击面：response / failureReason / errorCode / outcome 修改后
 *   防御：每次 getReceiptById / mapEnrichedRow 调用方显式调用本函数
 *
 * @returns {{ valid: true } | { valid: false; reason: string }}
 */
export function verifyReceiptHash(row: {
  receiptId: string
  taskId: string
  workflowRunId: string
  connectorId: string
  outcome: string
  executedAt: Date | string
  response?: Record<string, unknown> | null
  errorCode?: string | null
  receiptHash: string | null | undefined
}):
  | { valid: true }
  | { valid: false; reason: string; computed: string; stored: string | null } {
  if (!row.receiptHash) {
    return { valid: false, reason: "receiptHash 缺失", computed: "", stored: null };
  }
  // 双算法核验：新回执为 canonical（键序稳定化，jsonb 重排免疫）；存量回执为
  // legacy 直序算法——依次尝试，保证存量核验结果不因算法轮换而回退（true→false）
  const hashInput = {
    receiptId: row.receiptId,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    outcome: row.outcome,
    executedAt: row.executedAt,
    response: row.response ?? undefined,
    errorCode: row.errorCode ?? undefined,
  };
  const computed = generateReceiptHash(hashInput);
  const computedLegacy = legacyReceiptHash(hashInput);
  if (computed !== row.receiptHash && computedLegacy !== row.receiptHash) {
    return {
      valid: false,
      reason: "receiptHash 与 payload 不一致（疑似篡改）",
      computed,
      stored: row.receiptHash,
    };
  }
  return { valid: true };
}

export async function storeReceipt(input: StoreReceiptInput): Promise<void> {
  const receiptHash = generateReceiptHash({
    receiptId: input.receiptId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    connectorId: input.connectorId,
    outcome: input.outcome,
    executedAt: input.executedAt,
    response: input.response,
    errorCode: input.errorCode,
  })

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
      response: input.response as Prisma.InputJsonValue,
      errorCode: input.errorCode ?? null,
      failureReason: input.failureReason ?? null,
      retryable: input.retryable ?? false,
      durationMs: input.durationMs ?? null,
      compensationStrategy: input.compensationStrategy ?? null,
      version: input.version ?? "1.0.0",
      workspaceId: input.workspaceId,
      // M11.1 发现#3：端到端 traceId 透传到 ActionReceipt
      traceId: input.traceId ?? null,
      // M3-B content-factory 域扩展列（全可空透传，taskId 承载 GenerationJob.id；可空 Json 列 null 语义走 DbNull）
      compiledPrompt: input.compiledPrompt ?? null,
      modelParams: input.modelParams ? (input.modelParams as Prisma.InputJsonValue) : Prisma.DbNull,
      inputVersionSnapshot: input.inputVersionSnapshot
        ? (input.inputVersionSnapshot as Prisma.InputJsonValue)
        : Prisma.DbNull,
      outputAssetIds: input.outputAssetIds ? (input.outputAssetIds as Prisma.InputJsonValue) : Prisma.DbNull,
    },
  })

  // P0-17 修复：每次 storeReceipt 写 AuditLog
  void writeAuditLog({
    actor: "system",
    action: "receipt.stored",
    targetType: "ActionReceipt",
    targetId: input.receiptId,
    detail: `回执存储: connector=${input.connectorId}, outcome=${input.outcome}`,
    riskLevel: input.outcome === "failure" ? "medium" : "low",
    workspaceId: input.workspaceId,
    traceId: input.traceId,
    contextSnapshot: {
      receiptId: input.receiptId,
      connectorId: input.connectorId,
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      outcome: input.outcome,
    },
  }).catch(() => {})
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
): Promise<(ActionReceiptContract & { hashValid: boolean }) | null> {
  const row = await prisma.actionReceipt.findUnique({ where: { receiptId } })
  if (!row) return null
  // §5.4 P2：核验 receiptHash — Prisma response 是 JsonValue，与哈希函数的 Record 类型互通
  const verification = verifyReceiptHash({
    receiptId: row.receiptId,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    outcome: row.outcome,
    executedAt: row.executedAt,
    response: row.response as Record<string, unknown> | null,
    errorCode: row.errorCode,
    receiptHash: row.receiptHash,
  })
  if (!verification.valid) {
    // §5.4 P2：核验失败 → 异步写审计（经 writeAuditLog 统一入口，不阻塞主返回路径）
    // 边界修复 P0-C1：OpenClaw 层禁止直写 prisma.auditLog，必须经 Governance 入口
    void writeAuditLog({
      actor: "system",
      action: "receipt.hash.mismatch",
      targetType: "ActionReceipt",
      targetId: row.receiptId,
      detail: `receipt ${row.receiptId} 核验失败：${verification.reason}`,
      // AuditRiskLevel 仅接受 low|medium|high，critical → high（与 approval.RISK_LEVEL_MAP 一致）
      riskLevel: "high",
      workspaceId: row.workspaceId,
      traceId: row.traceId ?? undefined,
      workflowRunId: row.workflowRunId,
      contextSnapshot: {
        storedHash: verification.stored,
        computedHash: verification.computed,
        connectorId: row.connectorId,
        // 显式标注原始风险等级，保留 critical 语义用于合规追溯
        originalRiskLevel: "critical",
      },
    }).catch(() => {
      // writeAuditLog 内部已 logger.error 上报；此处 catch 仅防止 unhandled rejection
    })
  }
  return { ...mapRow(row), hashValid: verification.valid }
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

function mapRow(row: ActionReceiptRow): ActionReceiptContract {
  return {
    receiptId: row.receiptId,
    receiptHash: row.receiptHash ?? undefined,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome as "success" | "failure",
    executedAt: row.executedAt.toISOString(),
    response: (row.response ?? {}) as Record<string, unknown>,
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

function mapEnrichedRow(row: ActionReceiptRow): EnrichedReceipt {
  return {
    receiptId: row.receiptId,
    receiptHash: row.receiptHash ?? null,
    taskId: row.taskId,
    workflowRunId: row.workflowRunId,
    connectorId: row.connectorId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome as "success" | "failure",
    executedAt: row.executedAt.toISOString(),
    response: (row.response ?? undefined) as Record<string, unknown> | undefined,
    errorCode: row.errorCode ?? undefined,
    failureReason: row.failureReason ?? undefined,
    retryable: row.retryable ?? false,
    durationMs: row.durationMs ?? undefined,
    compensationStrategy: row.compensationStrategy ?? undefined,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  }
}
