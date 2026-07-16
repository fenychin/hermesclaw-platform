/**
 * useConversationProjection —— 对话投影查询 Hook
 *
 * 方案 A：Hermes ConversationProjection —— Typed Blocks 架构。
 *
 * 查询 GET /api/conversations/[id]/messages/[messageId]/projection
 * 返回 ConversationProjection（4 类 block 的结构化数组）。
 *
 * 前端通过此 hook 获取结构化 block，按 kind 分流渲染，
 * 不再从 content 字符串猜测执行事实。
 *
 * staleTime 30s：投影基于持久化数据生成，不需要高频刷新。
 * 若消息正在流式（isStreaming），调用方应禁用此 hook。
 */
import { useQuery, keepPreviousData } from "@tanstack/react-query"
import type { ConversationProjection } from "@hermesclaw/event-contracts"

export const conversationProjectionKeys = {
  all: ["conversation-projection"] as const,
  byMessage: (conversationId: string, messageId: string) =>
    ["conversation-projection", conversationId, messageId] as const,
}

async function fetchProjection(
  conversationId: string,
  messageId: string,
): Promise<ConversationProjection> {
  const res = await fetch(
    `/api/conversations/${conversationId}/messages/${messageId}/projection`,
  )
  if (!res.ok) {
    throw new Error(`projection fetch failed: ${res.status}`)
  }
  const json = await res.json()
  if (!json.success || !json.data?.projection) {
    throw new Error("projection response invalid")
  }
  return json.data.projection as ConversationProjection
}

export function useConversationProjection(
  conversationId: string | null,
  messageId: string | null,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey:
      conversationId && messageId
        ? conversationProjectionKeys.byMessage(conversationId, messageId)
        : conversationProjectionKeys.all,
    queryFn: () => fetchProjection(conversationId!, messageId!),
    enabled:
      !!conversationId && !!messageId && (options?.enabled ?? true),
    staleTime: 30_000, // 30s 内不重复请求
    placeholderData: keepPreviousData,
    retry: 1, // 投影查询失败不重试太多次
  })
}
