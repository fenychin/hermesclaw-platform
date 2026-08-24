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
import type { ConversationProjection } from "@orrix/agent-os/event-contracts"

export const conversationProjectionKeys = {
  all: ["conversation-projection"] as const,
  byMessage: (conversationId: string, messageId: string) =>
    ["conversation-projection", conversationId, messageId] as const,
}

/**
 * 投影查询 404 专用错误。
 *
 * 区分"消息/投影在服务端不存在"（静默降级，不提示用户）
 * 与"服务端真正异常"（显示降级提示）。
 */
export class ProjectionNotFoundError extends Error {
  status = 404
  constructor() {
    super("projection not found")
    this.name = "ProjectionNotFoundError"
  }
}

async function fetchProjection(
  conversationId: string,
  messageId: string,
): Promise<ConversationProjection> {
  const res = await fetch(
    `/api/conversations/${conversationId}/messages/${messageId}/projection`,
  )
  if (!res.ok) {
    // UX-3 修复：404 不抛通用错误，让调用方静默降级
    if (res.status === 404) {
      throw new ProjectionNotFoundError()
    }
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
  const query = useQuery({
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

  return {
    ...query,
    isNotFound: query.error instanceof ProjectionNotFoundError,
  }
}
