/**
 * useActionReceipts —— ActionReceipt 查询 Hook（TanStack Query，5s 轮询）
 *
 * 三域归属：OpenClaw 执行域（§3.4 物理回执证据，UI Projection 只读）
 */
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"

// ==============================
// 类型（与后端 action-receipt-service.ts 对齐）
// ==============================

export interface ActionReceiptItem {
  id: string
  receiptId: string
  receiptHash: string | null
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: string // 'success' | 'failure'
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

export interface RetryRollbackResult {
  rollbackId: string
  newRunId?: string
  status: string
  [key: string]: unknown
}

/**
 * v3.44.03-dev: Retry Receipt 结果（Receipt → 新 WorkflowRun 映射）。
 *
 * 替代旧 RetryRollbackResult，建立原失败回执与新执行回执的关联链。
 */
export interface RetryReceiptResult {
  originalReceiptId: string
  originalTaskId: string
  originalWorkflowRunId: string
  newTaskId: string
  newWorkflowRunId: string
  newIdempotencyKey: string
  newTraceId: string
  status: "dispatched" | "pending_approval"
  approvalCheckpointId?: string
}

// ==============================
// Query Keys
// ==============================

export const actionReceiptKeys = {
  all: ["action-receipts"] as const,
  byWorkflowRun: (workflowRunId: string) =>
    ["action-receipts", "workflow-run", workflowRunId] as const,
  byTask: (taskId: string) => ["action-receipts", "task", taskId] as const,
}

// ==============================
// Fetch helpers
// ==============================

async function fetchReceiptsByWorkflowRun(
  workflowRunId: string,
): Promise<ActionReceiptItem[]> {
  const res = await fetch(`/api/action-receipts?workflowRunId=${workflowRunId}`)
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
  }
  const json = await res.json()
  return json.data as ActionReceiptItem[]
}

async function retryRollback(retryInput: {
  rollbackId: string
}): Promise<RetryRollbackResult> {
  const res = await fetch(`/api/rollbacks/${retryInput.rollbackId}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
  }
  const json = await res.json()
  return json.data as RetryRollbackResult
}

/**
 * v3.44.03-dev: Retry Receipt → 新 WorkflowRun 映射。
 *
 * 替代 retryRollback，通过 receiptId 创建新 TaskEnvelope + 新 WorkflowRun。
 * 复审要求：不得用不明关联的 rollback ID 直接重试。
 */
async function retryReceipt(receiptId: string): Promise<RetryReceiptResult> {
  const res = await fetch(`/api/action-receipts/${receiptId}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
  }
  const json = await res.json()
  return json.data as RetryReceiptResult
}

// ==============================
// Hooks
// ==============================

/**
 * 按 workflowRunId 查询 ActionReceipts（5s 轮询）
 *
 * 轮询策略：WorkflowRun 处于终态（completed/failed/cancelled）时停止轮询，
 * 由调用方通过 enabled 控制启用。
 */
export function useActionReceipts(
  workflowRunId: string | null | undefined,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: workflowRunId
      ? actionReceiptKeys.byWorkflowRun(workflowRunId)
      : actionReceiptKeys.all,
    queryFn: () => fetchReceiptsByWorkflowRun(workflowRunId!),
    enabled: !!workflowRunId && (options?.enabled ?? true),
    refetchInterval: 5_000, // 5s 轮询
    staleTime: 2_000, // 2s 内不重复请求
  })
}

/**
 * 重试失败的回滚（POST /api/rollbacks/:id/retry，需 confirm=true）
 *
 * @deprecated v3.44.03-dev: 请使用 useRetryReceipt 替代。
 * Receipt 与 Rollback 是不同资源，不得用 rollbackId 直接重试。
 */
export function useRetryRollback() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: retryRollback,
    onSuccess: () => {
      // 重试成功后失效所有 action-receipts 缓存
      qc.invalidateQueries({ queryKey: actionReceiptKeys.all })
    },
  })
}

/**
 * v3.44.03-dev: Retry Receipt → 新 WorkflowRun 映射。
 *
 * 通过 receiptId 创建新 TaskEnvelope + 新 WorkflowRun + 新 idempotencyKey。
 * 由 Hermes 判断是否允许重试、是否需再审批。
 * OpenClaw 回传新 Event 与 Receipt，在 UI 上显示"原失败回执"和"新执行回执"的关联。
 */
export function useRetryReceipt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (receiptId: string) => retryReceipt(receiptId),
    onSuccess: () => {
      // 重试成功后失效所有 action-receipts 缓存
      qc.invalidateQueries({ queryKey: actionReceiptKeys.all })
    },
  })
}
