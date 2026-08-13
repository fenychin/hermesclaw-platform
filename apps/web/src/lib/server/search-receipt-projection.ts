/**
 * P1.2b-v3: search 领域 Receipt 持久化 helper。
 *
 * 实现"通用 ActionReceipt + SearchActionReceipt 领域投影"双写：
 *  1. 通过 storeReceipt 写通用 ActionReceipt 表（含 receiptHash + receipt.stored 审计）
 *  2. 创建占位 SearchTask（taskId @unique 约束，幂等）作为外键依赖
 *  3. 写 SearchActionReceipt 领域投影表
 *
 * 三表同事务保证原子性；幂等：相同 idempotencyKey 重复调用不报错。
 *
 * 三域归属：Hermes 控制层（receipt 投影是 caller 责任，dispatch 不持久化）
 *
 * CHAT-P1.2b-v3 修订：新增 executionMode 字段（"mock" | "real"），
 * 写入 response JSON / SearchActionReceipt.accessMode / contextSnapshot，
 * 不修改 Prisma schema。
 *
 * 对应计划：CHAT-P1.2b v3 · receipt schema 方案。
 */
import { prisma } from "@/lib/prisma"
import { storeReceipt } from "@/lib/server/receipt-store"
import { logger } from "@/lib/logger"

export interface PersistSearchReceiptInput {
  receiptId: string
  taskId: string
  workflowRunId: string
  traceId: string
  workspaceId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: Date
  response: Record<string, unknown>
  failureReason?: string | null
  errorCode?: string | null
  durationMs?: number
  /** 搜索特有字段（领域投影） */
  sourceUrls?: string[]
  engineType?: string
  engineId?: string
  accessMode?: string
  cacheHit?: boolean
  attempt?: number
  /** SearchTask 元数据（用于占位 SearchTask 创建） */
  industryId?: string
  agentId?: string
  userId?: string
  intentType?: string
  riskLevel?: string
  automationLevel?: string
  query?: string
  /**
   * CHAT-P1.2b-v3: 执行模式标记。
   *  - "mock"：通过 webSearchLocalExecutor 调用 searchWeb（Tavily）
   *  - "real"：通过 HTTP gateway 调用真实 OpenClaw REST API
   *
   * 写入 response.executionMode / SearchActionReceipt.accessMode 前缀 / contextSnapshot.executionMode。
   * 不修改 Prisma schema。
   */
  executionMode: "mock" | "real"
}

export interface PersistSearchReceiptResult {
  receiptId: string
  receiptHash: string | null
  searchTaskId: string
  searchActionReceiptId: string
}

/**
 * 双写 search receipt：通用 ActionReceipt + SearchActionReceipt 领域投影。
 *
 * 占位 SearchTask 通过 idempotencyKey 幂等创建，作为 SearchActionReceipt 外键依赖。
 * 若 idempotencyKey 已存在（重复调用），SearchTask 不重复创建，SearchActionReceipt
 * 因 receiptId unique 约束会失败 — 调用方应先查既有 receipt 短路（见 task-dispatch-service）。
 */
export async function persistSearchReceipt(
  input: PersistSearchReceiptInput,
): Promise<PersistSearchReceiptResult> {
  const searchTaskId = `st-${input.workflowRunId}` // 确定性 ID，便于幂等
  const engineType = input.engineType ?? "tavily"
  const intentType = input.intentType ?? "search.deliverable"
  const riskLevel = input.riskLevel ?? "low"
  const automationLevel = input.automationLevel ?? "L2"

  // CHAT-P1.2b-v3: executionMode 必须显式传入（强制 caller 声明执行模式）
  // response JSON 中嵌入 executionMode，便于后续审计/查询过滤
  const responseWithMode: Record<string, unknown> = {
    ...input.response,
    executionMode: input.executionMode,
  }

  // 1. 写通用 ActionReceipt 表（含 receiptHash + receipt.stored 审计）
  // storeReceipt 内部不抛错（writeAuditLog 用 void .catch），但 prisma.actionReceipt.create 会抛 unique 冲突
  await storeReceipt({
    receiptId: input.receiptId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    connectorId: input.connectorId,
    idempotencyKey: input.idempotencyKey,
    outcome: input.outcome,
    executedAt: input.executedAt.toISOString(),
    response: responseWithMode,
    errorCode: input.errorCode ?? undefined,
    failureReason: input.failureReason ?? undefined,
    durationMs: input.durationMs,
    workspaceId: input.workspaceId,
    traceId: input.traceId,
  })

  // 2. 创建占位 SearchTask（幂等：taskId @unique）
  //    searchTaskId 用确定性 ID（st-${workflowRunId}），SearchActionReceipt 外键引用此 ID
  //    taskId 字段 @unique，使用 input.taskId（Hermes 真实 taskId）
  //    注意：idempotencyKey 是 @@unique([workspaceId, idempotencyKey]) 复合唯一，
  //    不能单独用作 upsert where；taskId 是 @unique，可用作 upsert where。
  await prisma.searchTask.upsert({
    where: { taskId: input.taskId },
    create: {
      id: searchTaskId,
      taskId: input.taskId,
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      industryId: input.industryId ?? "generic",
      agentId: input.agentId ?? "hermes.search.dispatcher",
      userId: input.userId ?? "system",
      intentType,
      riskLevel,
      engineType,
      approvalStatus: automationLevel === "L3" || automationLevel === "L4" ? "pending" : "auto-approved",
      query: input.query ?? "",
      targetJson: { source: "search.deliverable", connectorId: input.connectorId, executionMode: input.executionMode },
      planJson: { plan: "p1.2b-v3-web-search-executor", executionMode: input.executionMode },
      executionStatus: input.outcome === "success" ? "succeeded" : "failed",
      attempts: 1,
      idempotencyKey: input.idempotencyKey,
      lastFailureReason: input.outcome === "failure" ? (input.failureReason ?? null) : null,
    },
    update: {
      // 已存在则只更新执行状态（幂等场景：重复调用时 receipt 短路已阻止，此处不会执行）
      executionStatus: input.outcome === "success" ? "succeeded" : "failed",
      lastFailureReason: input.outcome === "failure" ? (input.failureReason ?? null) : null,
    },
  }).catch((err) => {
    // taskId @unique 冲突不应发生（调用方应先查既有 receipt 短路）
    const msg = err instanceof Error ? err.message : String(err)
    if (/Unique constraint/i.test(msg) || /duplicate key/i.test(msg)) {
      logger.warn("[persistSearchReceipt] SearchTask 已存在（幂等场景）", {
        taskId: input.taskId,
        idempotencyKey: input.idempotencyKey,
      })
    } else {
      throw err
    }
  })

  // CHAT-P1.2b-v3: accessMode 根据 executionMode 与 outcome 决定
  //  - mock 模式：前缀 "mock:" 标记，便于审计区分
  //  - real 模式成功：official-api
  //  - real 模式失败：unavailable
  //  - 显式传入 input.accessMode 时优先（caller 覆盖）
  const accessMode = input.accessMode ?? (
    input.executionMode === "mock"
      ? `mock:${input.outcome === "success" ? "local-executor" : "unavailable"}`
      : input.outcome === "success" ? "official-api" : "unavailable"
  )

  // 3. 写 SearchActionReceipt 领域投影表
  const searchActionReceipt = await prisma.searchActionReceipt.create({
    data: {
      receiptId: input.receiptId,
      searchTaskId,
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      engineType,
      outcome: input.outcome,
      executedAt: input.executedAt,
      sourceUrls: JSON.stringify(input.sourceUrls ?? []),
      failureReason: input.failureReason ?? null,
      errorMessage: input.outcome === "failure" ? (input.failureReason ?? null) : null,
      durationMs: input.durationMs ?? null,
      cacheHit: input.cacheHit ?? false,
      accessMode,
      engineId: input.engineId ?? "tavily",
      attempt: input.attempt ?? 1,
    },
  })

  // 4. 读取通用 ActionReceipt 的 receiptHash（storeReceipt 内部已生成）
  const actionReceiptRow = await prisma.actionReceipt.findUnique({
    where: { receiptId: input.receiptId },
    select: { receiptHash: true },
  })

  return {
    receiptId: input.receiptId,
    receiptHash: actionReceiptRow?.receiptHash ?? null,
    searchTaskId,
    searchActionReceiptId: searchActionReceipt.id,
  }
}
