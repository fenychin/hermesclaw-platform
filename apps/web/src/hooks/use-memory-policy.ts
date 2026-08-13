/**
 * useMemoryPolicy —— MemoryPolicy 读取 + 更新 Hook（TanStack Query）
 *
 * 三域归属：Hermes 控制域（§8.2 /brain 独立管道，不复用 workspace.ts 会话接口）
 */
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"

// ==============================
// 类型（与后端 memory-policy-service.ts 对齐）
// ==============================

export interface MemoryPolicy {
  policyId: string
  shortTermTtl: number
  midTermTtl: number
  longTermRetention: "forever" | "prune" | "archive"
  retrievalStrategy: "hybrid" | "semantic" | "keyword"
  topK: number
  version: string
}

export interface MemoryRevisionItem {
  id: string
  memoryId: string
  version: number
  content: string
  summary: string
  editedBy: string
  reason: string | null
  proposalId: string | null
  tokenCount: number
  source: string
  createdAt: string
}

export interface MemoryPolicySnapshot {
  policy: MemoryPolicy
  revisions: MemoryRevisionItem[]
}

export interface UpdateMemoryPolicyResult {
  policy: MemoryPolicy
  auditTraceId: string
  approvalCheckpointId: string | null
  approvalStatus: "none" | "pending_approval"
}

// ==============================
// Query Keys
// ==============================

export const memoryPolicyKeys = {
  all: ["memory-policy"] as const,
  detail: (workspaceId: string) => ["memory-policy", workspaceId] as const,
}

// ==============================
// Fetch helpers
// ==============================

async function fetchPolicy(workspaceId: string): Promise<MemoryPolicySnapshot> {
  const res = await fetch(`/api/brain/memory/policy?workspaceId=${workspaceId}`)
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
  }
  const json = await res.json()
  return json.data as MemoryPolicySnapshot
}

async function patchPolicy(
  input: { topK?: number; retrievalStrategy?: string; workflowRunId?: string },
): Promise<UpdateMemoryPolicyResult> {
  const res = await fetch("/api/brain/memory/policy", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    throw new Error(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
  }
  const json = await res.json()
  return json.data as UpdateMemoryPolicyResult
}

// ==============================
// Hooks
// ==============================

/** 读取 MemoryPolicy + 最近修订列表 */
export function useMemoryPolicy(workspaceId: string = "default") {
  return useQuery({
    queryKey: memoryPolicyKeys.detail(workspaceId),
    queryFn: () => fetchPolicy(workspaceId),
    staleTime: 30_000, // 30s 内不重复请求
  })
}

/** 更新 MemoryPolicy（topK / retrievalStrategy） */
export function useUpdateMemoryPolicy() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: patchPolicy,
    onSuccess: () => {
      // 更新成功后失效缓存，触发重新拉取
      qc.invalidateQueries({ queryKey: memoryPolicyKeys.all })
    },
  })
}
