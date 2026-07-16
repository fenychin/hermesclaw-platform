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
 *
 * v3.44.x-dev 行为契约：
 *   - 404 (该 messageId 在服务端无投影记录) → 视为"无数据",不是 error
 *     典型场景: 流式消息的 messageId 是 client-side Date.now() 时间戳,
 *               服务端根本没有这条 message,自然也没有 projection
 *   - 5xx / 网络异常 → 视为 error
 *   - 200 但 success=false → 视为 error (响应格式错误)
 *
 * 调用方拿到 isError=true 时,应只对"真正的故障"展示降级提示,
 * 而不是把 404 当成系统错误。
 */
import { useQuery, keepPreviousData } from "@tanstack/react-query"
import type { ConversationProjection } from "@hermesclaw/event-contracts"

export const conversationProjectionKeys = {
  all: ["conversation-projection"] as const,
  byMessage: (conversationId: string, messageId: string) =>
    ["conversation-projection", conversationId, messageId] as const,
}

/** v3.44.x-dev 投影查询错误类 —— 区分"无数据"和"加载失败" */
export class ProjectionNotFoundError extends Error {
  readonly kind = "not_found" as const
  constructor(messageId: string) {
    super(`projection not found for message ${messageId}`)
    this.name = "ProjectionNotFoundError"
  }
}

export class ProjectionLoadError extends Error {
  readonly kind = "load_error" as const
  constructor(message: string) {
    super(message)
    this.name = "ProjectionLoadError"
  }
}

async function fetchProjection(
  conversationId: string,
  messageId: string,
): Promise<ConversationProjection> {
  let res: Response
  try {
    res = await fetch(
      `/api/conversations/${conversationId}/messages/${messageId}/projection`,
    )
  } catch (err) {
    // 网络异常 / fetch reject → 视为真错误 (ProjectionLoadError)
    // 不要把网络层异常原样抛出,否则 renderer 无法判断 isNotFound / isError
    const message = err instanceof Error ? err.message : String(err)
    throw new ProjectionLoadError(`projection fetch network error: ${message}`)
  }
  if (res.status === 404) {
    // 服务端没这条 message 的投影记录 → 正常数据状态,非错误
    throw new ProjectionNotFoundError(messageId)
  }
  if (!res.ok) {
    throw new ProjectionLoadError(`projection fetch failed: ${res.status}`)
  }
  const json = await res.json()
  if (!json.success || !json.data?.projection) {
    throw new ProjectionLoadError("projection response invalid")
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

  // v3.44.x-dev：把"无数据"(404 → ProjectionNotFoundError) 和 "加载失败" 区分开
  // 调用方通过 isNotFound 字段判断是否需要显示降级提示
  const error = query.error
  const isNotFound = error instanceof ProjectionNotFoundError

  return {
    ...query,
    isError: query.isError && !isNotFound,
    isNotFound,
    /** 真实加载错误（非 404） */
    loadError: isNotFound ? null : error,
  }
}
