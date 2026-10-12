/**
 * useMemoryPolicy —— MemoryPolicy 读取 + 更新 Hook（TanStack Query）
 *
 * 三域归属：Hermes 控制域（§8.2 /brain 独立管道，不复用 workspace.ts 会话接口）
 *
 * P1 修复：fetch 全部改为 fetchWithWorkspace，统一注入 x-workspace-id header。
 *   后端 withRBAC 不读 query string 中的 workspaceId，仅从 header + session 解析；
 *   之前直接用 fetch 会导致多 workspace 用户会话推导出错。
 *   workspaceId 参数仍保留作 TanStack Query Key，确保跨 workspace 缓存隔离。
 */
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { fetchWithWorkspace } from "@/lib/api-client"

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
  // workspaceId 仅作 Query Key 隔离用途；实际 workspace 隔离由 fetchWithWorkspace
  // 注入的 x-workspace-id header + 后端 withRBAC 强制执行。
  // 若 workspaceId 为空（useUser store 异步未就绪），跳过请求。
  if (!workspaceId) {
    throw new Error("workspaceId 未就绪")
  }
  const res = await fetchWithWorkspace(`/api/brain/memory/policy?workspaceId=${encodeURIComponent(workspaceId)}`)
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
  const res = await fetchWithWorkspace("/api/brain/memory/policy", {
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

/**
 * 读取 MemoryPolicy + 最近修订列表
 *
 * @param workspaceId 当前 workspaceId（必传，从 useUser 获取）。
 *   - 用作 Query Key 隔离不同 workspace 的缓存
 *   - 空字符串/null 时禁用查询（enabled: false），避免在 useUser 异步加载期间发起错误请求
 *   - 默认值 "default" 已移除（硬编码会污染跨 workspace 缓存）
 */
export function useMemoryPolicy(workspaceId: string) {
  return useQuery({
    queryKey: memoryPolicyKeys.detail(workspaceId || "__unready__"),
    queryFn: () => fetchPolicy(workspaceId),
    enabled: !!workspaceId,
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
